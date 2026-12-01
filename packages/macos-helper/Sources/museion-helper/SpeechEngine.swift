import AVFoundation
import CoreMedia
import Foundation
import Speech

struct TranscriptEventPayload: Encodable {
    let segmentId: String
    let track: String
    let revision: Int
    let isFinal: Bool
    let t0Ms: Int64
    let t1Ms: Int64
    let timePrecision: String
    let text: String
    let provider: String
    let model: String
    let confidence: Double?
}

@available(macOS 26.0, *)
final class TrackSpeechAnalyzerEngine: @unchecked Sendable {
    private let track: String
    private let requestedLocaleId: String
    private let meetingStartUptimeNs: UInt64
    private var streamStartRelativeMs: Int64 = 0
    private var hasStreamStart = false

    private var analyzer: SpeechAnalyzer?
    private var transcriber: SpeechTranscriber?
    private var analyzerFormat: AVAudioFormat?
    private var converter: AVAudioConverter?
    private var lastSourceFormat: AVAudioFormat?
    private var continuation: AsyncStream<AnalyzerInput>.Continuation?
    private var analyzerTask: Task<Void, Never>?
    private var resultsTask: Task<Void, Never>?
    private var contextTerms: [String] = []
    private var activeSegmentIndex: Int = 1
    private var activeSegmentId: String
    private var activeRevision: Int = 0
    private let stateLock = NSLock()
    private var started = false

    init(track: String, localeId: String, meetingStartUptimeNs: UInt64) {
        self.track = track
        self.requestedLocaleId = localeId
        self.meetingStartUptimeNs = meetingStartUptimeNs
        self.activeSegmentId = "\(track)-seg-0001"
    }

    func start() async -> (engine: String, locale: String) {
        let desired = Locale(identifier: requestedLocaleId)
        let equivalent = await SpeechTranscriber.supportedLocale(equivalentTo: desired)
        let installed = await SpeechTranscriber.installedLocales
        let resolved: Locale
        if let eq = equivalent, installed.contains(where: { $0.identifier == eq.identifier }) {
            resolved = eq
        } else if let fallback = installed.first(where: { $0.identifier.hasPrefix("zh") }) ?? installed.first {
            resolved = fallback
        } else {
            JsonIO.shared.emitError("STT_LOCALE_UNAVAILABLE", "No installed SpeechTranscriber locale available for \(requestedLocaleId)")
            return ("unavailable", requestedLocaleId)
        }

        let transcriber = SpeechTranscriber(
            locale: resolved,
            preset: .timeIndexedProgressiveTranscription
        )
        let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
        let options = SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .whileInUse)
        let analyzer = SpeechAnalyzer(modules: [transcriber], options: options)

        do {
            try await analyzer.prepareToAnalyze(in: format)
        } catch {
            JsonIO.shared.emitError("STT_PREPARE_FAILED", "SpeechAnalyzer prepare failed (\(track)): \(error.localizedDescription)")
            return ("unavailable", resolved.identifier)
        }

        let (stream, cont) = AsyncStream<AnalyzerInput>.makeStream()
        self.transcriber = transcriber
        self.analyzer = analyzer
        self.analyzerFormat = format
        self.continuation = cont
        self.started = true

        self.resultsTask = Task { [weak self] in
            guard let self else { return }
            do {
                for try await result in transcriber.results {
                    self.handleResult(result)
                }
            } catch {
                if self.started {
                    JsonIO.shared.emitLog("SpeechTranscriber stream ended (\(self.track)): \(error.localizedDescription)")
                }
            }
        }

        self.analyzerTask = Task { [weak self] in
            guard let self else { return }
            do {
                try await analyzer.start(inputSequence: stream)
            } catch {
                if self.started {
                    JsonIO.shared.emitLog("SpeechAnalyzer exited (\(self.track)): \(error.localizedDescription)")
                }
            }
        }

        return ("apple-speechanalyzer", resolved.identifier)
    }

    func updateContextualTerms(_ terms: [String]) {
        guard started, let analyzer else { return }
        let merged = Array(Set(contextTerms + terms)).prefix(80)
        let next = Array(merged)
        guard next != contextTerms else { return }
        contextTerms = next
        Task {
            let ctx = AnalysisContext()
            ctx.contextualStrings[.general] = next
            try? await analyzer.setContext(ctx)
        }
    }

    func push(pcm: AVAudioPCMBuffer, relativeMs: Int64) {
        stateLock.lock()
        let isRunning = started
        let cont = continuation
        let targetFormat = analyzerFormat
        if !hasStreamStart {
            hasStreamStart = true
            streamStartRelativeMs = relativeMs
        }
        stateLock.unlock()

        guard isRunning, let cont else { return }
        guard let targetFormat else {
            cont.yield(AnalyzerInput(buffer: pcm))
            return
        }

        if pcm.format.sampleRate == targetFormat.sampleRate &&
            pcm.format.channelCount == targetFormat.channelCount &&
            pcm.format.commonFormat == targetFormat.commonFormat &&
            pcm.format.isInterleaved == targetFormat.isInterleaved
        {
            cont.yield(AnalyzerInput(buffer: pcm))
            return
        }

        // Convert to analyzerFormat
        if converter == nil || lastSourceFormat != pcm.format {
            converter = AVAudioConverter(from: pcm.format, to: targetFormat)
            lastSourceFormat = pcm.format
        }
        guard let converter else { return }
        let ratio = targetFormat.sampleRate / max(1.0, pcm.format.sampleRate)
        let capacity = max(64, AVAudioFrameCount(ceil(Double(pcm.frameLength) * ratio)) + 16)
        guard let outBuf = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }

        var consumed = false
        var err: NSError?
        let status = converter.convert(to: outBuf, error: &err) { _, outStatus in
            if consumed {
                outStatus.pointee = .noDataNow
                return nil
            }
            consumed = true
            outStatus.pointee = .haveData
            return pcm
        }
        if status != .error && outBuf.frameLength > 0 {
            cont.yield(AnalyzerInput(buffer: outBuf))
        }
    }

    func stop() async {
        let (wasStarted, cont): (Bool, AsyncStream<AnalyzerInput>.Continuation?) = stateLock.withLock {
            let s = started
            started = false
            let c = continuation
            continuation = nil
            return (s, c)
        }
        guard wasStarted else { return }
        cont?.finish()
        if let analyzer {
            try? await analyzer.finalizeAndFinishThroughEndOfInput()
        }
        analyzerTask?.cancel()
        resultsTask?.cancel()
    }

    private func handleResult(_ result: SpeechTranscriber.Result) {
        let plain = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !plain.isEmpty else { return }

        let startSec = result.range.start.seconds
        let durSec = result.range.duration.seconds
        let baseOffset = hasStreamStart ? streamStartRelativeMs : 0
        let t0 = baseOffset + Int64(max(0, startSec.isFinite ? startSec : 0) * 1000.0)
        let t1 = t0 + Int64(max(0, durSec.isFinite ? durSec : 0) * 1000.0)

        stateLock.lock()
        activeRevision += 1
        let segId = activeSegmentId
        let rev = activeRevision
        let isFinal = result.isFinal
        if isFinal {
            activeSegmentIndex += 1
            activeSegmentId = String(format: "%@-seg-%04d", track, activeSegmentIndex)
            activeRevision = 0
        }
        stateLock.unlock()

        JsonIO.shared.emit(
            "transcript",
            TranscriptEventPayload(
                segmentId: segId,
                track: track,
                revision: rev,
                isFinal: isFinal,
                t0Ms: t0,
                t1Ms: max(t0, t1),
                timePrecision: "sample",
                text: plain,
                provider: "apple-speechanalyzer",
                model: requestedLocaleId,
                confidence: nil
            )
        )
    }
}
