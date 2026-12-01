import Foundation

public struct LumaFrame: Sendable {
    public let width: Int
    public let height: Int
    public let bytes: [UInt8] // row-major grayscale luma [0..255]
    public let timestampMs: Int64

    public init(width: Int, height: Int, bytes: [UInt8], timestampMs: Int64) {
        self.width = width
        self.height = height
        self.bytes = bytes
        self.timestampMs = timestampMs
    }
}

public final class SlideDetector {
    public let config: SlideDetectionConfig
    public private(set) var roi: CaptureRoiConfig
    public private(set) var isFrozen: Bool = false
    public private(set) var inDemoMode: Bool = false

    private var history: [RegisteredSlideSnapshot] = []
    private var currentActivePageId: String?
    private var currentActiveSignature: BlockSignature?
    private var currentActiveSinceMs: Int64 = 0

    // Candidate tracking
    private var candidateStartMs: Int64?
    private var candidateFirstSignature: BlockSignature?
    private var candidateLastSignature: BlockSignature?
    private var candidateStableCount: Int = 0
    private var unstableStartMs: Int64?
    private var nextPageCounter: Int = 1

    public init(
        config: SlideDetectionConfig = SlideDetectionConfig(),
        roi: CaptureRoiConfig = CaptureRoiConfig()
    ) {
        self.config = config
        self.roi = roi
    }

    public func updateRoi(_ next: CaptureRoiConfig) {
        self.roi = next
    }

    public func setFrozen(_ frozen: Bool, currentFrame: LumaFrame? = nil) {
        self.isFrozen = frozen
        clearCandidate()
        self.unstableStartMs = nil
        if !frozen, let frame = currentFrame {
            // Re-establish current screen baseline without replaying frozen flips
            let sig = computeSignature(frame: frame)
            if let match = findMatch(for: sig), match.isExact {
                self.currentActivePageId = match.snapshot.pageId
                self.currentActiveSignature = match.snapshot.signature
                self.currentActiveSinceMs = frame.timestampMs
            } else {
                self.currentActiveSignature = sig
                self.currentActiveSinceMs = frame.timestampMs
            }
        }
    }

    public func clearCandidate() {
        candidateStartMs = nil
        candidateFirstSignature = nil
        candidateLastSignature = nil
        candidateStableCount = 0
    }

    public func reset() {
        history.removeAll()
        currentActivePageId = nil
        currentActiveSignature = nil
        currentActiveSinceMs = 0
        unstableStartMs = nil
        inDemoMode = false
        isFrozen = false
        nextPageCounter = 1
        clearCandidate()
    }

    public func processFrame(_ frame: LumaFrame) -> SlideDecision {
        guard !isFrozen else {
            return .none
        }

        let sig = computeSignature(frame: frame)

        // Initial page bootstrapping: wait for brief stability on first frame(s)
        guard let activeSig = currentActiveSignature else {
            return trackCandidate(sig: sig, timestampMs: frame.timestampMs, allowEmptyActive: true)
        }

        let diffFromActive = compare(activeSig, sig)
        if !diffFromActive.isChanged(config: config) {
            // Frame matches active slide again -> clear transient candidate & demo state
            clearCandidate()
            unstableStartMs = nil
            inDemoMode = false
            return .none
        }

        return trackCandidate(sig: sig, timestampMs: frame.timestampMs, allowEmptyActive: false)
    }

    public func captureNow(frame: LumaFrame, forceNewPage: Bool = false) -> SlideDecision {
        let sig = computeSignature(frame: frame)
        clearCandidate()
        unstableStartMs = nil
        inDemoMode = false

        if !forceNewPage, let match = findMatch(for: sig), match.isExact {
            currentActivePageId = match.snapshot.pageId
            currentActiveSignature = match.snapshot.signature
            currentActiveSinceMs = frame.timestampMs
            return .revisitPage(
                pageId: match.snapshot.pageId,
                visitStartMs: frame.timestampMs,
                capturedAtMs: frame.timestampMs,
                pHashHex: formatPHash(match.snapshot.signature.pHash),
                sceneKind: sig.sceneHint,
                manual: true
            )
        }

        let parentId = (!forceNewPage ? findProgressiveParent(for: sig) : nil) ?? (forceNewPage ? currentActivePageId : nil)
        let pageId = allocatePageId()
        let snap = RegisteredSlideSnapshot(pageId: pageId, signature: sig, createdAtMs: frame.timestampMs)
        history.append(snap)
        currentActivePageId = pageId
        currentActiveSignature = sig
        currentActiveSinceMs = frame.timestampMs
        return .newPage(
            pageId: pageId,
            parentPageId: parentId,
            visitStartMs: frame.timestampMs,
            capturedAtMs: frame.timestampMs,
            pHashHex: formatPHash(sig.pHash),
            sceneKind: sig.sceneHint,
            manual: true
        )
    }

    private func trackCandidate(
        sig: BlockSignature,
        timestampMs: Int64,
        allowEmptyActive: Bool
    ) -> SlideDecision {
        guard let lastSig = candidateLastSignature, let startMs = candidateStartMs else {
            candidateStartMs = timestampMs
            candidateFirstSignature = sig
            candidateLastSignature = sig
            candidateStableCount = 1
            if unstableStartMs == nil { unstableStartMs = timestampMs }
            return .none
        }

        let interFrame = compare(lastSig, sig)
        let interHamming = (lastSig.pHash ^ sig.pHash).nonzeroBitCount
        if interFrame.isStable(config: config) && interHamming <= 3 {
            candidateLastSignature = sig
            candidateStableCount += 1
            let elapsed = timestampMs - startMs
            if candidateStableCount >= config.minStableFrames && elapsed >= config.debounceMs {
                let committedSig = sig
                let visitStart = startMs
                clearCandidate()
                unstableStartMs = nil
                inDemoMode = false

                if !allowEmptyActive,
                   let match = findMatch(for: committedSig),
                   match.isExact
                {
                    // Short detour back to same active page is ignored
                    if match.snapshot.pageId == currentActivePageId {
                        return .ignoredDetour(pageId: match.snapshot.pageId, timestampMs: timestampMs)
                    }
                    // If we switched away briefly (< transientDetourMs) and came straight back to previous page,
                    // wait — A -> B -> C -> A -> C are confirmed stable slides, so revisit applies cleanly!
                    currentActivePageId = match.snapshot.pageId
                    currentActiveSignature = match.snapshot.signature
                    currentActiveSinceMs = visitStart
                    return .revisitPage(
                        pageId: match.snapshot.pageId,
                        visitStartMs: visitStart,
                        capturedAtMs: timestampMs,
                        pHashHex: formatPHash(match.snapshot.signature.pHash),
                        sceneKind: committedSig.sceneHint,
                        manual: false
                    )
                }

                let parentId = allowEmptyActive ? nil : findProgressiveParent(for: committedSig)
                let pageId = allocatePageId()
                let snap = RegisteredSlideSnapshot(pageId: pageId, signature: committedSig, createdAtMs: timestampMs)
                history.append(snap)
                currentActivePageId = pageId
                currentActiveSignature = committedSig
                currentActiveSinceMs = visitStart
                return .newPage(
                    pageId: pageId,
                    parentPageId: parentId,
                    visitStartMs: visitStart,
                    capturedAtMs: timestampMs,
                    pHashHex: formatPHash(committedSig.pHash),
                    sceneKind: committedSig.sceneHint,
                    manual: false
                )
            }
            return .none
        } else {
            // Frame moved again; restart stability window, track total unstable time for demo mode
            candidateStartMs = timestampMs
            candidateFirstSignature = sig
            candidateLastSignature = sig
            candidateStableCount = 1
            if let uStart = unstableStartMs {
                if !inDemoMode && (timestampMs - uStart >= config.demoEnterMs) {
                    inDemoMode = true
                    return .enteredDemoMode(timestampMs: timestampMs)
                }
            } else {
                unstableStartMs = timestampMs
            }
            return .none
        }
    }

    private func allocatePageId() -> String {
        let id = String(format: "slide-%03d", nextPageCounter)
        nextPageCounter += 1
        return id
    }

    // MARK: - Block Signature & 64-bit DCT pHash

    public func computeSignature(frame: LumaFrame) -> BlockSignature {
        let w = frame.width
        let h = frame.height
        let cropX0 = Int(floor(roi.crop.x * Double(w)))
        let cropY0 = Int(floor(roi.crop.y * Double(h)))
        let cropW = max(1, Int(floor(roi.crop.width * Double(w))))
        let cropH = max(1, Int(floor(roi.crop.height * Double(h))))

        let cols = config.gridCols
        let rows = config.gridRows
        var meanLuma = [Double](repeating: 0, count: cols * rows)
        var edgeEnergy = [Double](repeating: 0, count: cols * rows)
        var activeMask = [Bool](repeating: true, count: cols * rows)

        func isMasked(nx: Double, ny: Double) -> Bool {
            for m in roi.masks {
                if nx >= m.x && nx <= m.x + m.width && ny >= m.y && ny <= m.y + m.height {
                    return true
                }
            }
            return false
        }

        // Compute per-block mean luma & horizontal/vertical gradient edge energy
        for row in 0..<rows {
            for col in 0..<cols {
                let idx = row * cols + col
                let blockCenterNX = roi.crop.x + (Double(col) + 0.5) / Double(cols) * roi.crop.width
                let blockCenterNY = roi.crop.y + (Double(row) + 0.5) / Double(rows) * roi.crop.height
                if isMasked(nx: blockCenterNX, ny: blockCenterNY) {
                    activeMask[idx] = false
                    continue
                }

                let xStart = cropX0 + (col * cropW) / cols
                let xEnd = min(w - 1, cropX0 + ((col + 1) * cropW) / cols)
                let yStart = cropY0 + (row * cropH) / rows
                let yEnd = min(h - 1, cropY0 + ((row + 1) * cropH) / rows)

                var sum = 0.0
                var edgeSum = 0.0
                var count = 0
                if yEnd > yStart && xEnd > xStart {
                    for y in yStart..<yEnd {
                        let rowBase = y * w
                        let nextRowBase = min(h - 1, y + 1) * w
                        for x in xStart..<xEnd {
                            let v = Double(frame.bytes[rowBase + x])
                            let vx = Double(frame.bytes[rowBase + min(w - 1, x + 1)])
                            let vy = Double(frame.bytes[nextRowBase + x])
                            sum += v
                            edgeSum += abs(v - vx) + abs(v - vy)
                            count += 1
                        }
                    }
                }
                if count > 0 {
                    meanLuma[idx] = sum / Double(count)
                    edgeEnergy[idx] = edgeSum / Double(count)
                }
            }
        }

        // Compute 32x32 grayscale sample over active crop (zeroing masked cells) for 64-bit DCT pHash
        let n = 32
        var grid32 = [Double](repeating: 0, count: n * n)
        for py in 0..<n {
            let ny = roi.crop.y + (Double(py) + 0.5) / Double(n) * roi.crop.height
            let sy = min(h - 1, max(0, Int(ny * Double(h))))
            for px in 0..<n {
                let nx = roi.crop.x + (Double(px) + 0.5) / Double(n) * roi.crop.width
                if isMasked(nx: nx, ny: ny) {
                    grid32[py * n + px] = 128.0
                } else {
                    let sx = min(w - 1, max(0, Int(nx * Double(w))))
                    grid32[py * n + px] = Double(frame.bytes[sy * w + sx])
                }
            }
        }
        let hash = computeDCTPHash(grid32, size: n)
        let scene = inferSceneKind(meanLuma: meanLuma, edgeEnergy: edgeEnergy, activeMask: activeMask)

        return BlockSignature(
            meanLuma: meanLuma,
            edgeEnergy: edgeEnergy,
            activeMask: activeMask,
            pHash: hash,
            sceneHint: scene
        )
    }

    private func computeDCTPHash(_ pixels: [Double], size n: Int) -> UInt64 {
        // Compute top-left 8x8 low-frequency 2D DCT coefficients
        var dct8 = [Double](repeating: 0, count: 64)
        var temp = [Double](repeating: 0, count: 8 * n)
        let piOver2N = Double.pi / (2.0 * Double(n))

        // Row transform for u = 0..<8
        for y in 0..<n {
            let rowOff = y * n
            for u in 0..<8 {
                var sum = 0.0
                let factor = Double(u) * piOver2N
                for x in 0..<n {
                    sum += pixels[rowOff + x] * cos(Double(2 * x + 1) * factor)
                }
                temp[y * 8 + u] = sum
            }
        }
        // Column transform for v = 0..<8
        for v in 0..<8 {
            let factor = Double(v) * piOver2N
            for u in 0..<8 {
                var sum = 0.0
                for y in 0..<n {
                    sum += temp[y * 8 + u] * cos(Double(2 * y + 1) * factor)
                }
                dct8[v * 8 + u] = sum
            }
        }

        // Exclude DC coefficient [0] when computing median
        let ac = Array(dct8.dropFirst()).sorted()
        let median = ac[ac.count / 2]
        var bits: UInt64 = 0
        for i in 0..<64 {
            if i == 0 {
                // Keep bit 0 deterministic relative to mean energy threshold
                if dct8[0] > 0 { bits |= 1 }
            } else if dct8[i] > median {
                bits |= (1 << UInt64(i))
            }
        }
        return bits
    }

    private func inferSceneKind(
        meanLuma: [Double],
        edgeEnergy: [Double],
        activeMask: [Bool]
    ) -> SlideSceneKind {
        var activeCount = 0
        var darkBlocks = 0
        var highEdgeBlocks = 0
        var topBarEdge = 0
        for i in 0..<meanLuma.count where activeMask[i] {
            activeCount += 1
            if meanLuma[i] < 65 { darkBlocks += 1 }
            if edgeEnergy[i] > 18 { highEdgeBlocks += 1 }
            if i < config.gridCols && edgeEnergy[i] > 12 { topBarEdge += 1 }
        }
        guard activeCount > 0 else { return .unknown }
        let darkRatio = Double(darkBlocks) / Double(activeCount)
        let highEdgeRatio = Double(highEdgeBlocks) / Double(activeCount)
        if darkRatio > 0.55 && highEdgeRatio > 0.25 {
            return .code
        }
        if topBarEdge >= config.gridCols / 2 && highEdgeRatio > 0.2 {
            return .browser
        }
        return .slide
    }

    private struct DiffMetrics {
        let changedBlocks: Int
        let activeBlocks: Int
        let maxBlockDelta: Double
        let meanBlockDelta: Double
        let edgeDeltaBlocks: Int

        var changedRatio: Double {
            activeBlocks > 0 ? Double(changedBlocks) / Double(activeBlocks) : 0
        }

        func isChanged(config: SlideDetectionConfig) -> Bool {
            if changedRatio >= config.changeBlockRatioThreshold { return true }
            if edgeDeltaBlocks >= max(2, config.revisitMaxChangedBlocks) { return true }
            return false
        }

        func isStable(config: SlideDetectionConfig) -> Bool {
            return meanBlockDelta <= config.stabilityBlockDeltaThreshold && changedBlocks <= 1 && edgeDeltaBlocks <= 1
        }
    }

    private func compare(_ a: BlockSignature, _ b: BlockSignature) -> DiffMetrics {
        var changed = 0
        var edgeChanged = 0
        var active = 0
        var maxDelta = 0.0
        var sumDelta = 0.0

        for i in 0..<min(a.meanLuma.count, b.meanLuma.count) {
            guard a.activeMask[i] && b.activeMask[i] else { continue }
            active += 1
            let dl = abs(a.meanLuma[i] - b.meanLuma[i])
            let de = abs(a.edgeEnergy[i] - b.edgeEnergy[i])
            sumDelta += dl
            if dl > maxDelta { maxDelta = dl }
            if dl >= config.blockMeanDeltaThreshold {
                changed += 1
            }
            if de >= config.blockMeanDeltaThreshold * 0.75 {
                edgeChanged += 1
            }
        }
        let meanDelta = active > 0 ? sumDelta / Double(active) : 0
        return DiffMetrics(
            changedBlocks: changed,
            activeBlocks: active,
            maxBlockDelta: maxDelta,
            meanBlockDelta: meanDelta,
            edgeDeltaBlocks: edgeChanged
        )
    }

    private func findMatch(for sig: BlockSignature) -> (snapshot: RegisteredSlideSnapshot, isExact: Bool)? {
        var best: (snapshot: RegisteredSlideSnapshot, hamming: Int, diff: DiffMetrics)?
        for snap in history {
            let hamming = (snap.signature.pHash ^ sig.pHash).nonzeroBitCount
            if hamming <= config.maxRevisitHamming {
                let diff = compare(snap.signature, sig)
                if diff.changedBlocks <= config.revisitMaxChangedBlocks && diff.edgeDeltaBlocks <= config.revisitMaxChangedBlocks {
                    if best == nil || hamming < best!.hamming || (hamming == best!.hamming && diff.meanBlockDelta < best!.diff.meanBlockDelta) {
                        best = (snap, hamming, diff)
                    }
                }
            }
        }
        if let best {
            return (best.snapshot, true)
        }
        return nil
    }

    private func findProgressiveParent(for sig: BlockSignature) -> String? {
        guard let activeId = currentActivePageId, let activeSig = currentActiveSignature else { return nil }
        let diff = compare(activeSig, sig)
        // Same slide template / progressive build: more than half of active spatial blocks remain unchanged
        // (and header row stays largely intact), while a subset of body blocks changed.
        var headerActive = 0
        var headerSame = 0
        for col in 0..<min(config.gridCols, activeSig.meanLuma.count, sig.meanLuma.count) {
            guard activeSig.activeMask[col] && sig.activeMask[col] else { continue }
            headerActive += 1
            if abs(activeSig.meanLuma[col] - sig.meanLuma[col]) < config.blockMeanDeltaThreshold {
                headerSame += 1
            }
        }
        let headerPreserved = headerActive == 0 || Double(headerSame) / Double(headerActive) >= 0.65
        if diff.changedRatio > 0 && diff.changedRatio <= 0.48 && headerPreserved {
            return activeId
        }
        return nil
    }

    public func formatPHash(_ hash: UInt64) -> String {
        String(format: "%016llx", hash)
    }
}
