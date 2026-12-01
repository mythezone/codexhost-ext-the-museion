import XCTest
@testable import MuseionCore

final class SlideDetectorTests: XCTestCase {
    private func makeSlideFrame(
        seed: Int,
        timestampMs: Int64,
        width: Int = 320,
        height: Int = 180,
        extraOverlaySeed: Int? = nil,
        extraOverlayRect: NormalizedRect? = nil,
        bodyInsertRect: NormalizedRect? = nil,
        bodyInsertLuma: UInt8 = 25
    ) -> LumaFrame {
        var bytes = [UInt8](repeating: 245, count: width * height)
        for y in 0..<height {
            for x in 0..<width {
                let ny = Double(y) / Double(height)
                let nx = Double(x) / Double(width)
                var val: UInt8 = 242
                if seed == 1 {
                    // Header band + left column chart
                    if ny < 0.16 { val = 35 }
                    else if nx > 0.08 && nx < 0.45 && ny > 0.25 && ny < 0.78 {
                        val = ((x + y) % 12 < 5) ? 40 : 210
                    } else if nx > 0.52 && nx < 0.90 && ny > 0.30 && ny < 0.40 {
                        val = 60
                    }
                } else if seed == 2 {
                    // Dark gradient header + big diagonal/horizontal structure
                    if ny > 0.12 && ny < 0.28 { val = 25 }
                    else if nx > 0.12 && nx < 0.88 && ny > 0.42 && ny < 0.86 {
                        val = (x % 24 < 12) ? 75 : 230
                    }
                } else if seed == 3 {
                    // Two-column blocks + right diagram
                    if nx < 0.18 { val = 45 }
                    else if nx > 0.55 && nx < 0.92 && ny > 0.18 && ny < 0.82 {
                        val = ((x * y) % 19 < 7) ? 55 : 225
                    }
                } else {
                    // Realistic moving / scrolling content across regions
                    let bandX = Double((seed * 23) % 100) / 100.0
                    let bandY = Double((seed * 19) % 100) / 100.0
                    let inBox = abs(nx - bandX) < 0.22 && abs(ny - bandY) < 0.22
                    val = inBox ? 20 : 235
                }

                if let ov = extraOverlayRect,
                   let ovSeed = extraOverlaySeed,
                   nx >= ov.x && nx <= ov.x + ov.width && ny >= ov.y && ny <= ov.y + ov.height {
                    val = UInt8(((x + ovSeed * 17) ^ (y + ovSeed * 29)) % 220)
                }
                if let br = bodyInsertRect,
                   nx >= br.x && nx <= br.x + br.width && ny >= br.y && ny <= br.y + br.height {
                    val = ((x + y) % 6 < 3) ? bodyInsertLuma : 220
                }
                bytes[y * width + x] = val
            }
        }
        return LumaFrame(width: width, height: height, bytes: bytes, timestampMs: timestampMs)
    }

    func testRevisitProducesThreePagesAndFiveVisits() {
        let detector = SlideDetector(
            config: SlideDetectionConfig(debounceMs: 750, minStableFrames: 3)
        )

        var pages: [String] = []
        var visits: [String] = []

        func feed(_ seed: Int, startMs: Int64) {
            for step in 0..<5 {
                let frame = makeSlideFrame(seed: seed, timestampMs: startMs + Int64(step) * 250)
                switch detector.processFrame(frame) {
                case .newPage(let pageId, _, _, _, _, _, _):
                    pages.append(pageId)
                    visits.append(pageId)
                case .revisitPage(let pageId, _, _, _, _, _):
                    visits.append(pageId)
                default:
                    break
                }
            }
        }

        // A -> B -> C -> A -> C
        feed(1, startMs: 0)
        feed(2, startMs: 3000)
        feed(3, startMs: 6000)
        feed(1, startMs: 9000)
        feed(3, startMs: 12000)

        XCTAssertEqual(pages.count, 3)
        XCTAssertEqual(visits.count, 5)
        XCTAssertEqual(visits[0], visits[3]) // A == A
        XCTAssertEqual(visits[2], visits[4]) // C == C
    }

    func testFrozenModeProducesZeroAutomaticPagesButAllowsManualCapture() {
        let detector = SlideDetector(
            config: SlideDetectionConfig(debounceMs: 750, minStableFrames: 3)
        )

        // Commit page A
        for step in 0..<4 {
            _ = detector.processFrame(makeSlideFrame(seed: 1, timestampMs: Int64(step) * 250))
        }

        // Freeze during Q&A rapid flipping
        detector.setFrozen(true)
        var autoCount = 0
        for step in 0..<5 {
            if case .newPage = detector.processFrame(makeSlideFrame(seed: 2, timestampMs: 2000 + Int64(step) * 250)) {
                autoCount += 1
            }
        }
        for step in 0..<5 {
            if case .newPage = detector.processFrame(makeSlideFrame(seed: 3, timestampMs: 4000 + Int64(step) * 250)) {
                autoCount += 1
            }
        }
        XCTAssertEqual(autoCount, 0)

        // Manual capture still works while frozen
        let manualDecision = detector.captureNow(frame: makeSlideFrame(seed: 2, timestampMs: 5500), forceNewPage: false)
        if case .newPage(_, _, _, _, _, _, let manual) = manualDecision {
            XCTAssertTrue(manual)
        } else {
            XCTFail("Expected manual newPage while frozen")
        }

        // Resuming sets baseline on current frame without replaying old flips
        let current = makeSlideFrame(seed: 3, timestampMs: 6000)
        detector.setFrozen(false, currentFrame: current)
        let afterResume = detector.processFrame(makeSlideFrame(seed: 3, timestampMs: 6500))
        XCTAssertEqual(afterResume, .none)
    }

    func testRoiMaskIgnoresPictureInPictureMovement() {
        let pipMask = NormalizedRect(x: 0.72, y: 0.0, width: 0.28, height: 0.30)
        let detector = SlideDetector(
            config: SlideDetectionConfig(debounceMs: 750, minStableFrames: 3),
            roi: CaptureRoiConfig(crop: .full, masks: [pipMask])
        )

        // Commit slide 1
        var committed = 0
        for step in 0..<4 {
            if case .newPage = detector.processFrame(
                makeSlideFrame(seed: 1, timestampMs: Int64(step) * 250, extraOverlaySeed: 1, extraOverlayRect: pipMask)
            ) {
                committed += 1
            }
        }
        XCTAssertEqual(committed, 1)

        // Simulate speaker webcam moving inside masked region across many frames
        var extraCommits = 0
        for step in 0..<8 {
            let decision = detector.processFrame(
                makeSlideFrame(seed: 1, timestampMs: 2000 + Int64(step) * 250, extraOverlaySeed: step + 10, extraOverlayRect: pipMask)
            )
            switch decision {
            case .newPage, .revisitPage:
                extraCommits += 1
            default:
                break
            }
        }
        XCTAssertEqual(extraCommits, 0)
    }

    func testProgressiveFormulaAdditionTriggersChildPage() {
        let detector = SlideDetector(
            config: SlideDetectionConfig(debounceMs: 750, minStableFrames: 3)
        )

        var pageIds: [String] = []
        var parents: [String?] = []

        for step in 0..<4 {
            if case .newPage(let pid, let parent, _, _, _, _, _) = detector.processFrame(
                makeSlideFrame(seed: 1, timestampMs: Int64(step) * 250)
            ) {
                pageIds.append(pid)
                parents.append(parent)
            }
        }

        // Same template, add a new formula / bullet block in lower-right body (~18% area)
        let formulaRect = NormalizedRect(x: 0.50, y: 0.45, width: 0.42, height: 0.35)
        for step in 0..<5 {
            if case .newPage(let pid, let parent, _, _, _, _, _) = detector.processFrame(
                makeSlideFrame(seed: 1, timestampMs: 2000 + Int64(step) * 250, bodyInsertRect: formulaRect, bodyInsertLuma: 20)
            ) {
                pageIds.append(pid)
                parents.append(parent)
            }
        }

        XCTAssertEqual(pageIds.count, 2)
        XCTAssertEqual(parents.last ?? nil, pageIds.first)
    }

    func testContinuousMotionEntersDemoMode() {
        let detector = SlideDetector(
            config: SlideDetectionConfig(debounceMs: 750, minStableFrames: 3, demoEnterMs: 1200)
        )

        for step in 0..<4 {
            _ = detector.processFrame(makeSlideFrame(seed: 1, timestampMs: Int64(step) * 250))
        }

        var enteredDemo = false
        for step in 0..<8 {
            let d = detector.processFrame(makeSlideFrame(seed: 10 + step * 7, timestampMs: 2000 + Int64(step) * 300))
            if case .enteredDemoMode = d {
                enteredDemo = true
            }
        }
        XCTAssertTrue(enteredDemo)
        XCTAssertTrue(detector.inDemoMode)
    }
}
