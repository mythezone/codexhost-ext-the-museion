import AVFoundation
import CoreAudio
import CoreMedia
import CryptoKit
import Foundation

enum AudioBufferHelper {
    static func pcmBuffer(from sampleBuffer: CMSampleBuffer) -> AVAudioPCMBuffer? {
        guard let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc)
        else { return nil }

        guard let format = AVAudioFormat(streamDescription: asbdPtr) else { return nil }
        let numFrames = AVAudioFrameCount(CMSampleBufferGetNumSamples(sampleBuffer))
        guard numFrames > 0, let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: numFrames) else {
            return nil
        }
        pcm.frameLength = numFrames

        var blockBuffer: CMBlockBuffer?
        let ablSize = MemoryLayout<AudioBufferList>.size + max(0, Int(format.channelCount) - 1) * MemoryLayout<AudioBuffer>.size
        let rawPtr = UnsafeMutableRawPointer.allocate(byteCount: ablSize, alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { rawPtr.deallocate() }
        let ablPtr = rawPtr.assumingMemoryBound(to: AudioBufferList.self)

        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: nil,
            bufferListOut: ablPtr,
            bufferListSize: ablSize,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
            blockBufferOut: &blockBuffer
        )
        guard status == noErr else { return nil }

        let srcBuffers = UnsafeMutableAudioBufferListPointer(ablPtr)
        let dstBuffers = UnsafeMutableAudioBufferListPointer(pcm.mutableAudioBufferList)
        for i in 0..<min(srcBuffers.count, dstBuffers.count) {
            if let srcData = srcBuffers[i].mData, let dstData = dstBuffers[i].mData {
                let bytesToCopy = min(Int(srcBuffers[i].mDataByteSize), Int(dstBuffers[i].mDataByteSize))
                memcpy(dstData, srcData, bytesToCopy)
                dstBuffers[i].mDataByteSize = UInt32(bytesToCopy)
            }
        }
        return pcm
    }

    static func computeRms(_ buffer: AVAudioPCMBuffer) -> Double {
        let count = Int(buffer.frameLength)
        guard count > 0 else { return 0 }
        if let ch = buffer.floatChannelData?[0] {
            var sumSq = 0.0
            for i in 0..<count {
                let s = Double(ch[i])
                sumSq += s * s
            }
            return min(1.0, sqrt(sumSq / Double(count)))
        }
        if let ch = buffer.int16ChannelData?[0] {
            var sumSq = 0.0
            let scale = 1.0 / 32768.0
            for i in 0..<count {
                let s = Double(ch[i]) * scale
                sumSq += s * s
            }
            return min(1.0, sqrt(sumSq / Double(count)))
        }
        return 0
    }
}

final class SegmentedAudioRecorder: @unchecked Sendable {
    private let track: String
    private let audioDir: URL
    private let lock = NSLock()
    private var enabled: Bool
    private var segmentIndex: Int = 1
    private var currentFile: AVAudioFile?
    private var currentTmpURL: URL?
    private var currentFinalURL: URL?
    private var currentStartMs: Int64 = 0
    private var currentFrames: AVAudioFrameCount = 0
    private var currentFormat: AVAudioFormat?
    private let segmentDurationSec: Double = 30.0

    struct SegmentEvent: Encodable {
        let track: String
        let segmentIndex: Int
        let fileName: String
        let relativePath: String
        let t0Ms: Int64
        let t1Ms: Int64
        let durationMs: Int64
        let sha256: String
        let bytes: Int
    }

    init(track: String, meetingDir: URL, enabled: Bool) {
        self.track = track
        self.audioDir = meetingDir.appendingPathComponent("audio", isDirectory: true)
        self.enabled = enabled
    }

    func setEnabled(_ flag: Bool, timestampMs: Int64) {
        lock.lock()
        let wasEnabled = enabled
        enabled = flag
        lock.unlock()
        if wasEnabled && !flag {
            finalizeCurrentSegment(endMs: timestampMs)
        }
    }

    func append(buffer: AVAudioPCMBuffer, timestampMs: Int64) {
        lock.lock()
        guard enabled else {
            lock.unlock()
            return
        }
        let format = buffer.format
        if let curFmt = currentFormat, (curFmt.sampleRate != format.sampleRate || curFmt.channelCount != format.channelCount) {
            lock.unlock()
            finalizeCurrentSegment(endMs: timestampMs)
            lock.lock()
        }

        if currentFile == nil {
            do {
                try FileManager.default.createDirectory(at: audioDir, withIntermediateDirectories: true)
                let fileName = String(format: "%@-%04d.flac", track, segmentIndex)
                let finalURL = audioDir.appendingPathComponent(fileName)
                let tmpURL = audioDir.appendingPathComponent(".\(fileName).tmp-\(UUID().uuidString)")
                let flacSettings: [String: Any] = [
                    AVFormatIDKey: kAudioFormatFLAC,
                    AVSampleRateKey: format.sampleRate,
                    AVNumberOfChannelsKey: min(2, format.channelCount)
                ]
                currentFile = try AVAudioFile(forWriting: tmpURL, settings: flacSettings, commonFormat: format.commonFormat, interleaved: format.isInterleaved)
                currentTmpURL = tmpURL
                currentFinalURL = finalURL
                currentStartMs = timestampMs
                currentFrames = 0
                currentFormat = format
            } catch {
                lock.unlock()
                JsonIO.shared.emitLog("Audio recorder open failed (\(track)): \(error.localizedDescription)")
                return
            }
        }

        do {
            try currentFile?.write(from: buffer)
            currentFrames += buffer.frameLength
        } catch {
            JsonIO.shared.emitLog("Audio write failed (\(track)): \(error.localizedDescription)")
        }

        let elapsedSec = Double(currentFrames) / max(1.0, format.sampleRate)
        let shouldRotate = elapsedSec >= segmentDurationSec
        lock.unlock()

        if shouldRotate {
            finalizeCurrentSegment(endMs: timestampMs)
        }
    }

    func finalizeCurrentSegment(endMs: Int64) {
        lock.lock()
        guard let tmpURL = currentTmpURL,
              let finalURL = currentFinalURL,
              currentFile != nil
        else {
            lock.unlock()
            return
        }
        let idx = segmentIndex
        let t0 = currentStartMs
        let frames = currentFrames
        let sr = currentFormat?.sampleRate ?? 48000
        currentFile = nil
        currentTmpURL = nil
        currentFinalURL = nil
        currentFrames = 0
        currentFormat = nil
        segmentIndex += 1
        lock.unlock()

        guard frames > 0 else {
            try? FileManager.default.removeItem(at: tmpURL)
            return
        }

        do {
            _ = try FileManager.default.replaceItemAt(finalURL, withItemAt: tmpURL)
            let data = try Data(contentsOf: finalURL)
            let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            let durationMs = Int64(Double(frames) / max(1.0, sr) * 1000.0)
            let ev = SegmentEvent(
                track: track,
                segmentIndex: idx,
                fileName: finalURL.lastPathComponent,
                relativePath: "audio/\(finalURL.lastPathComponent)",
                t0Ms: t0,
                t1Ms: max(t0 + durationMs, endMs),
                durationMs: durationMs,
                sha256: hash,
                bytes: data.count
            )
            JsonIO.shared.emit("audio_segment", ev)
        } catch {
            try? FileManager.default.removeItem(at: tmpURL)
            JsonIO.shared.emitLog("Audio segment commit failed (\(track)): \(error.localizedDescription)")
        }
    }
}

final class MicCapture: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private let lock = NSLock()
    private var running = false
    var onAudioBuffer: ((AVAudioPCMBuffer) -> Void)?

    func start() throws {
        lock.lock()
        defer { lock.unlock() }
        guard !running else { return }

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0 && format.channelCount > 0 else {
            throw NSError(domain: "Museion", code: 2, userInfo: [NSLocalizedDescriptionKey: "No active microphone input format"])
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
            self?.onAudioBuffer?(buffer)
        }
        try engine.start()
        running = true
    }

    func stop() {
        lock.lock()
        defer { lock.unlock() }
        guard running else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        running = false
    }
}
