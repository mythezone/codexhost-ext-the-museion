import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import MuseionCore
import ScreenCaptureKit

final class CaptureSession: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let meetingDir: URL
    private let windowId: UInt32?
    private let bundleId: String?
    private let detector = SlideDetector()
    private let detectorQueue = DispatchQueue(label: "com.mythezone.museion.detector")
    private let ocrQueue = DispatchQueue(label: "com.mythezone.museion.ocr")
    private let sampleQueue = DispatchQueue(label: "com.mythezone.museion.scstream")

    private var stream: SCStream?
    private var micCapture: MicCapture?
    private var appRecorder: SegmentedAudioRecorder
    private var micRecorder: SegmentedAudioRecorder
    private var appSpeech: TrackSpeechAnalyzerEngine?
    private var micSpeech: TrackSpeechAnalyzerEngine?

    private var meetingStartUptimeNs: UInt64 = DispatchTime.now().uptimeNanoseconds
    private var lastLumaFrame: LumaFrame?
    private var lastPixelBuffer: CVPixelBuffer?
    private var lastLevelEmitMs: Int64 = 0
    private var latestAppRms: Double = 0
    private var latestMicRms: Double = 0
    private var pageFilesByPageId: [String: (slideRel: String, thumbRel: String)] = [:]
    private var sourceInterrupted = false
    private var stopped = false
    private let localeId: String

    init(
        meetingDir: URL,
        windowId: UInt32?,
        bundleId: String? = nil,
        micEnabled: Bool,
        keepAudio: Bool,
        localeId: String,
        roi: CaptureRoiConfig = CaptureRoiConfig()
    ) {
        self.meetingDir = meetingDir
        self.windowId = windowId
        self.bundleId = bundleId
        self.localeId = localeId
        self.appRecorder = SegmentedAudioRecorder(track: "meeting_output", meetingDir: meetingDir, enabled: keepAudio)
        self.micRecorder = SegmentedAudioRecorder(track: "local_mic", meetingDir: meetingDir, enabled: keepAudio)
        super.init()
        self.detector.updateRoi(roi)
        if micEnabled {
            try? startMicIfNeeded()
        }
    }

    func relativeMs() -> Int64 {
        let nowNs = DispatchTime.now().uptimeNanoseconds
        return Int64((nowNs >= meetingStartUptimeNs ? nowNs - meetingStartUptimeNs : 0) / 1_000_000)
    }

    func start(micEnabled: Bool, hotkeyConflicts: [String]) async {
        meetingStartUptimeNs = DispatchTime.now().uptimeNanoseconds

        var appEngineName = "none"
        var micEngineName = "none"
        var resolvedLocale = localeId

        if #available(macOS 26.0, *) {
            let appStt = TrackSpeechAnalyzerEngine(
                track: "meeting_output",
                localeId: localeId,
                meetingStartUptimeNs: meetingStartUptimeNs
            )
            let res = await appStt.start()
            appEngineName = res.engine
            resolvedLocale = res.locale
            appSpeech = appStt

            if micEnabled {
                let micStt = TrackSpeechAnalyzerEngine(
                    track: "local_mic",
                    localeId: localeId,
                    meetingStartUptimeNs: meetingStartUptimeNs
                )
                let micRes = await micStt.start()
                micEngineName = micRes.engine
                micSpeech = micStt
            }
        }

        if micEnabled {
            try? startMicIfNeeded()
        }

        var windowFound = false
        var windowTitle = ""
        var windowOwner = ""
        let normalizedBundleId = bundleId?.trimmingCharacters(in: .whitespacesAndNewlines)
        let wantsWindowCapture = windowId != nil || (normalizedBundleId != nil && !normalizedBundleId!.isEmpty)
        if wantsWindowCapture {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                let matchedById = windowId.flatMap { wid in
                    content.windows.first(where: { $0.windowID == wid })
                }
                let matchedByBundle = normalizedBundleId.flatMap { bid -> SCWindow? in
                    guard !bid.isEmpty else { return nil }
                    return content.windows
                        .filter {
                            $0.owningApplication?.bundleIdentifier == bid
                                && Int($0.frame.width) >= 160
                                && Int($0.frame.height) >= 120
                        }
                        .max(by: { ($0.frame.width * $0.frame.height) < ($1.frame.width * $1.frame.height) })
                }
                if let win = matchedById ?? matchedByBundle {
                    windowFound = true
                    windowTitle = win.title ?? ""
                    windowOwner = win.owningApplication?.applicationName ?? ""
                    let filter = SCContentFilter(desktopIndependentWindow: win)
                    let cfg = SCStreamConfiguration()
                    cfg.minimumFrameInterval = CMTime(value: 1, timescale: 4) // 4 Hz
                    cfg.queueDepth = 4
                    cfg.pixelFormat = kCVPixelFormatType_32BGRA
                    cfg.showsCursor = false
                    cfg.capturesAudio = true
                    cfg.excludesCurrentProcessAudio = true
                    cfg.sampleRate = 48000
                    cfg.channelCount = 1
                    cfg.width = Int(max(640, win.frame.width * 2))
                    cfg.height = Int(max(360, win.frame.height * 2))

                    let scStream = SCStream(filter: filter, configuration: cfg, delegate: self)
                    try scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: sampleQueue)
                    try scStream.addStreamOutput(self, type: .audio, sampleHandlerQueue: sampleQueue)
                    try await scStream.startCapture()
                    self.stream = scStream
                } else {
                    let msg = CGPreflightScreenCaptureAccess()
                        ? "Selected window not found"
                        : "Screen Recording permission required — enable MuseionHelper in System Settings → Privacy & Security → Screen Recording"
                    emitSourceStatus("interrupted", reason: msg)
                }
            } catch {
                let msg = CGPreflightScreenCaptureAccess()
                    ? error.localizedDescription
                    : "Screen Recording permission required — enable MuseionHelper in System Settings → Privacy & Security → Screen Recording"
                emitSourceStatus("interrupted", reason: msg)
            }
        }

        struct ReadyPayload: Encodable {
            let helperVersion: String
            let windowAttached: Bool
            let windowTitle: String
            let windowOwner: String
            let appSttEngine: String
            let micSttEngine: String
            let locale: String
            let hotkeyConflicts: [String]
        }
        JsonIO.shared.emit(
            "helper_ready",
            ReadyPayload(
                helperVersion: Prober.helperVersion,
                windowAttached: windowFound,
                windowTitle: windowTitle,
                windowOwner: windowOwner,
                appSttEngine: appEngineName,
                micSttEngine: micEngineName,
                locale: resolvedLocale,
                hotkeyConflicts: hotkeyConflicts
            )
        )
    }

    func handleCommand(_ cmd: HelperCommandEnvelope) async {
        switch cmd.op {
        case "capture_now":
            let forceNew = cmd.forceNewPage ?? false
            detectorQueue.async { [weak self] in
                guard let self, let luma = self.lastLumaFrame, let pb = self.lastPixelBuffer else {
                    JsonIO.shared.emitError("NO_FRAME", "No video frame available yet")
                    return
                }
                let t = self.relativeMs()
                let fresh = LumaFrame(width: luma.width, height: luma.height, bytes: luma.bytes, timestampMs: t)
                let decision = self.detector.captureNow(frame: fresh, forceNewPage: forceNew)
                self.dispatchDecision(decision, pixelBuffer: pb)
            }
        case "set_frozen":
            let frozen = cmd.frozen ?? true
            detectorQueue.async { [weak self] in
                guard let self else { return }
                let t = self.relativeMs()
                let baseFrame = self.lastLumaFrame.map {
                    LumaFrame(width: $0.width, height: $0.height, bytes: $0.bytes, timestampMs: t)
                }
                self.detector.setFrozen(frozen, currentFrame: baseFrame)
                struct FreezePayload: Encodable { let frozen: Bool; let timestampMs: Int64 }
                JsonIO.shared.emit("freeze_changed", FreezePayload(frozen: frozen, timestampMs: t))
            }
        case "set_roi":
            if let r = cmd.roi {
                let next = CaptureRoiConfig(
                    crop: NormalizedRect(x: r.crop.x, y: r.crop.y, width: r.crop.width, height: r.crop.height),
                    masks: (r.masks ?? []).map { NormalizedRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height) }
                )
                detectorQueue.async { [weak self] in
                    self?.detector.updateRoi(next)
                }
            }
        case "set_keep_audio":
            let keep = cmd.keepAudio ?? false
            let t = relativeMs()
            appRecorder.setEnabled(keep, timestampMs: t)
            micRecorder.setEnabled(keep, timestampMs: t)
        case "set_mic":
            let enable = cmd.micEnabled ?? false
            if enable {
                try? startMicIfNeeded()
                if #available(macOS 26.0, *), micSpeech == nil {
                    let micStt = TrackSpeechAnalyzerEngine(
                        track: "local_mic",
                        localeId: localeId,
                        meetingStartUptimeNs: meetingStartUptimeNs
                    )
                    _ = await micStt.start()
                    micSpeech = micStt
                }
            } else {
                micCapture?.stop()
                micCapture = nil
            }
        case "ping":
            struct PongPayload: Encodable { let tsMs: Int64 }
            JsonIO.shared.emit("pong", PongPayload(tsMs: relativeMs()))
        case "stop":
            await stop()
        default:
            break
        }
    }

    func stop() async {
        guard !stopped else { return }
        stopped = true
        micCapture?.stop()
        micCapture = nil
        if let sc = stream {
            try? await sc.stopCapture()
            stream = nil
        }
        let endMs = relativeMs()
        appRecorder.finalizeCurrentSegment(endMs: endMs)
        micRecorder.finalizeCurrentSegment(endMs: endMs)
        if #available(macOS 26.0, *) {
            await appSpeech?.stop()
            await micSpeech?.stop()
        }
        struct StoppedPayload: Encodable { let timestampMs: Int64 }
        JsonIO.shared.emit("helper_stopped", StoppedPayload(timestampMs: endMs))
    }

    private func startMicIfNeeded() throws {
        if micCapture != nil { return }
        let mic = MicCapture()
        mic.onAudioBuffer = { [weak self] pcm in
            guard let self else { return }
            let t = self.relativeMs()
            self.latestMicRms = AudioBufferHelper.computeRms(pcm)
            self.maybeEmitAudioLevels(t)
            self.micRecorder.append(buffer: pcm, timestampMs: t)
            if #available(macOS 26.0, *) {
                self.micSpeech?.push(pcm: pcm, relativeMs: t)
            }
        }
        try mic.start()
        micCapture = mic
    }

    private func maybeEmitAudioLevels(_ t: Int64) {
        if t - lastLevelEmitMs < 150 { return }
        lastLevelEmitMs = t
        struct LevelsPayload: Encodable {
            let meetingOutput: Double
            let localMic: Double
            let timestampMs: Int64
        }
        JsonIO.shared.emit("audio_levels", LevelsPayload(
            meetingOutput: latestAppRms,
            localMic: latestMicRms,
            timestampMs: t
        ))
    }

    private func emitSourceStatus(_ status: String, reason: String?) {
        struct StatusPayload: Encodable {
            let status: String
            let reason: String?
            let timestampMs: Int64
        }
        JsonIO.shared.emit("source_status", StatusPayload(status: status, reason: reason, timestampMs: relativeMs()))
    }

    // MARK: - SCStreamOutput & SCStreamDelegate

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard !stopped, CMSampleBufferIsValid(sampleBuffer) else { return }
        let t = relativeMs()
        switch type {
        case .screen:
            guard let pb = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
            if sourceInterrupted {
                sourceInterrupted = false
                emitSourceStatus("active", reason: nil)
            }
            guard let luma = VisionOcr.lumaFrame(from: pb, timestampMs: t) else { return }
            detectorQueue.async { [weak self] in
                guard let self else { return }
                self.lastLumaFrame = luma
                self.lastPixelBuffer = pb
                let decision = self.detector.processFrame(luma)
                self.dispatchDecision(decision, pixelBuffer: pb)
            }
        case .audio:
            guard let pcm = AudioBufferHelper.pcmBuffer(from: sampleBuffer) else { return }
            latestAppRms = AudioBufferHelper.computeRms(pcm)
            maybeEmitAudioLevels(t)
            appRecorder.append(buffer: pcm, timestampMs: t)
            if #available(macOS 26.0, *) {
                appSpeech?.push(pcm: pcm, relativeMs: t)
            }
        case .microphone:
            break
        @unknown default:
            break
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        sourceInterrupted = true
        emitSourceStatus("interrupted", reason: error.localizedDescription)
    }

    private func dispatchDecision(_ decision: SlideDecision, pixelBuffer: CVPixelBuffer) {
        switch decision {
        case .none, .ignoredDetour:
            return
        case .enteredDemoMode(let ts):
            struct DemoPayload: Encodable { let timestampMs: Int64 }
            JsonIO.shared.emit("demo_mode", DemoPayload(timestampMs: ts))
        case .revisitPage(let pageId, let visitStartMs, let capturedAtMs, let pHashHex, let sceneKind, let manual):
            struct RevisitPayload: Encodable {
                let pageId: String
                let visitStartMs: Int64
                let capturedAtMs: Int64
                let pHashHex: String
                let sceneKind: String
                let manual: Bool
            }
            JsonIO.shared.emit("slide_revisit", RevisitPayload(
                pageId: pageId,
                visitStartMs: visitStartMs,
                capturedAtMs: capturedAtMs,
                pHashHex: pHashHex,
                sceneKind: sceneKind.rawValue,
                manual: manual
            ))
        case .newPage(let pageId, let parentPageId, let visitStartMs, let capturedAtMs, let pHashHex, let sceneKind, let manual):
            let roiSnapshot = detector.roi
            guard let image = VisionOcr.cgImage(from: pixelBuffer, roi: roiSnapshot) else { return }
            let slideRel = "slides/\(pageId).png"
            let thumbRel = "thumbs/\(pageId).jpg"
            let slideURL = meetingDir.appendingPathComponent(slideRel)
            let thumbURL = meetingDir.appendingPathComponent(thumbRel)
            pageFilesByPageId[pageId] = (slideRel, thumbRel)

            ocrQueue.async { [weak self] in
                guard let self else { return }
                do {
                    let meta = try VisionOcr.writeAtomicImagePair(image: image, slideURL: slideURL, thumbURL: thumbURL)
                    let ocr = VisionOcr.recognizeText(in: image)
                    if #available(macOS 26.0, *), !ocr.terms.isEmpty {
                        self.appSpeech?.updateContextualTerms(ocr.terms)
                        self.micSpeech?.updateContextualTerms(ocr.terms)
                    }
                    struct NewSlidePayload: Encodable {
                        let pageId: String
                        let parentPageId: String?
                        let visitStartMs: Int64
                        let capturedAtMs: Int64
                        let pHashHex: String
                        let sceneKind: String
                        let manual: Bool
                        let slidePath: String
                        let thumbPath: String
                        let width: Int
                        let height: Int
                        let ocrTitle: String
                        let ocrText: String
                        let ocrTerms: [String]
                        let hasFormulaHint: Bool
                    }
                    JsonIO.shared.emit("slide_page", NewSlidePayload(
                        pageId: pageId,
                        parentPageId: parentPageId,
                        visitStartMs: visitStartMs,
                        capturedAtMs: capturedAtMs,
                        pHashHex: pHashHex,
                        sceneKind: sceneKind.rawValue,
                        manual: manual,
                        slidePath: slideURL.path,
                        thumbPath: thumbURL.path,
                        width: meta.width,
                        height: meta.height,
                        ocrTitle: ocr.titleCandidate,
                        ocrText: ocr.text,
                        ocrTerms: ocr.terms,
                        hasFormulaHint: ocr.hasFormulaHint
                    ))
                } catch {
                    JsonIO.shared.emitError("SLIDE_SAVE_FAILED", error.localizedDescription)
                }
            }
        }
    }
}
