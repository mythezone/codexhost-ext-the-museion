import AppKit
import CoreGraphics
import CoreVideo
import Foundation
import MuseionCore
import Vision

enum VisionOcr {
    static func lumaFrame(from pixelBuffer: CVPixelBuffer, targetWidth: Int = 320, targetHeight: Int = 180, timestampMs: Int64) -> LumaFrame? {
        CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

        let srcWidth = CVPixelBufferGetWidth(pixelBuffer)
        let srcHeight = CVPixelBufferGetHeight(pixelBuffer)
        guard srcWidth > 0, srcHeight > 0, let baseAddress = CVPixelBufferGetBaseAddress(pixelBuffer) else {
            return nil
        }

        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let srcCtx = CGContext(
            data: baseAddress,
            width: srcWidth,
            height: srcHeight,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        ), let cgImage = srcCtx.makeImage() else {
            return nil
        }

        return lumaFrame(from: cgImage, targetWidth: targetWidth, targetHeight: targetHeight, timestampMs: timestampMs)
    }

    static func lumaFrame(from cgImage: CGImage, targetWidth: Int = 320, targetHeight: Int = 180, timestampMs: Int64) -> LumaFrame? {
        var bytes = [UInt8](repeating: 0, count: targetWidth * targetHeight)
        let graySpace = CGColorSpaceCreateDeviceGray()
        let ok = bytes.withUnsafeMutableBytes { ptr -> Bool in
            guard let ctx = CGContext(
                data: ptr.baseAddress,
                width: targetWidth,
                height: targetHeight,
                bitsPerComponent: 8,
                bytesPerRow: targetWidth,
                space: graySpace,
                bitmapInfo: CGImageAlphaInfo.none.rawValue
            ) else {
                return false
            }
            ctx.interpolationQuality = .low
            ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: targetWidth, height: targetHeight))
            return true
        }
        guard ok else { return nil }
        return LumaFrame(width: targetWidth, height: targetHeight, bytes: bytes, timestampMs: timestampMs)
    }

    static func cgImage(from pixelBuffer: CVPixelBuffer, roi: CaptureRoiConfig) -> CGImage? {
        CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
        guard width > 0, height > 0, let baseAddress = CVPixelBufferGetBaseAddress(pixelBuffer) else {
            return nil
        }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: baseAddress,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        ), let full = ctx.makeImage() else {
            return nil
        }

        // Apply ROI crop + solid privacy masks if configured
        let cropRect = CGRect(
            x: max(0, min(Double(width - 1), floor(roi.crop.x * Double(width)))),
            y: max(0, min(Double(height - 1), floor(roi.crop.y * Double(height)))),
            width: max(1, floor(roi.crop.width * Double(width))),
            height: max(1, floor(roi.crop.height * Double(height)))
        ).intersection(CGRect(x: 0, y: 0, width: width, height: height))

        let cropped = full.cropping(to: cropRect) ?? full
        if roi.masks.isEmpty {
            return cropped
        }

        let cw = cropped.width
        let ch = cropped.height
        guard let maskCtx = CGContext(
            data: nil,
            width: cw,
            height: ch,
            bitsPerComponent: 8,
            bytesPerRow: cw * 4,
            space: colorSpace,
            bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        ) else {
            return cropped
        }
        maskCtx.draw(cropped, in: CGRect(x: 0, y: 0, width: cw, height: ch))
        maskCtx.setFillColor(red: 0.08, green: 0.11, blue: 0.16, alpha: 1.0)
        for m in roi.masks {
            // CoreGraphics Y origin is bottom-left; normalized ROI origin is top-left
            let mx = m.x * Double(cw)
            let mw = m.width * Double(cw)
            let mh = m.height * Double(ch)
            let my = Double(ch) - (m.y * Double(ch) + mh)
            maskCtx.fill(CGRect(x: mx, y: my, width: mw, height: mh))
        }
        return maskCtx.makeImage() ?? cropped
    }

    static func writeAtomicImagePair(
        image: CGImage,
        slideURL: URL,
        thumbURL: URL
    ) throws -> (width: Int, height: Int, thumbBytes: Int) {
        let rep = NSBitmapImageRep(cgImage: image)
        guard let pngData = rep.representation(using: .png, properties: [:]) else {
            throw NSError(domain: "Museion", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to encode PNG"])
        }
        try writeAtomic(data: pngData, to: slideURL)

        let maxThumbW: CGFloat = 480
        let scale = image.width > Int(maxThumbW) ? maxThumbW / CGFloat(image.width) : 1.0
        let tw = max(1, Int(round(CGFloat(image.width) * scale)))
        let th = max(1, Int(round(CGFloat(image.height) * scale)))

        var thumbImg = image
        if scale < 1.0, let ctx = CGContext(
            data: nil,
            width: tw,
            height: th,
            bitsPerComponent: 8,
            bytesPerRow: tw * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        ) {
            ctx.interpolationQuality = .high
            ctx.draw(image, in: CGRect(x: 0, y: 0, width: tw, height: th))
            if let scaled = ctx.makeImage() {
                thumbImg = scaled
            }
        }
        let thumbRep = NSBitmapImageRep(cgImage: thumbImg)
        let jpgData = thumbRep.representation(using: .jpeg, properties: [.compressionFactor: 0.72]) ?? pngData
        try writeAtomic(data: jpgData, to: thumbURL)
        return (image.width, image.height, jpgData.count)
    }

    static func writeAtomic(data: Data, to destination: URL) throws {
        let dir = destination.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let tmp = dir.appendingPathComponent(".\(destination.lastPathComponent).tmp-\(UUID().uuidString)")
        try data.write(to: tmp, options: [.atomic])
        _ = try? FileManager.default.replaceItemAt(destination, withItemAt: tmp)
        if FileManager.default.fileExists(atPath: tmp.path) {
            try? FileManager.default.removeItem(at: tmp)
        }
    }

    struct OcrResult: Codable {
        let titleCandidate: String
        let text: String
        let terms: [String]
        let hasFormulaHint: Bool
    }

    static func recognizeText(in image: CGImage) -> OcrResult {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.recognitionLanguages = ["zh-Hans", "en-US"]

        let handler = VNImageRequestHandler(cgImage: image, options: [:])
        do {
            try handler.perform([request])
        } catch {
            return OcrResult(titleCandidate: "", text: "", terms: [], hasFormulaHint: false)
        }

        let observations = request.results ?? []
        // Sort top-to-bottom (Vision Y=1 is top)
        let sorted = observations.sorted { a, b in
            if abs(a.boundingBox.midY - b.boundingBox.midY) > 0.03 {
                return a.boundingBox.midY > b.boundingBox.midY
            }
            return a.boundingBox.minX < b.boundingBox.minX
        }

        var lines: [String] = []
        var titleCandidate = ""
        var titleScore = 0.0
        for obs in sorted {
            guard let top = obs.topCandidates(1).first else { continue }
            let str = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if str.isEmpty { continue }
            lines.append(str)
            // Prefer large lines in upper 38% of slide as title candidate
            if obs.boundingBox.midY >= 0.62 && str.count >= 2 && str.count <= 96 {
                let score = Double(obs.boundingBox.height) * (1.0 + obs.boundingBox.midY)
                if score > titleScore {
                    titleScore = score
                    titleCandidate = str
                }
            }
        }
        if titleCandidate.isEmpty, let first = lines.first, first.count <= 96 {
            titleCandidate = first
        }

        let fullText = lines.joined(separator: "\n")
        let terms = extractTechnicalTerms(from: fullText)
        let hasFormula = fullText.contains("=") || fullText.contains("∑") || fullText.contains("∫") ||
            fullText.contains("Theorem") || fullText.contains("Lemma") || fullText.contains("定理") || fullText.contains("引理")

        return OcrResult(
            titleCandidate: titleCandidate,
            text: fullText,
            terms: terms,
            hasFormulaHint: hasFormula
        )
    }

    private static func extractTechnicalTerms(from text: String) -> [String] {
        var found: [String] = []
        var seen = Set<String>()
        // Match acronyms (2-10 uppercase/digit), CamelCase/hyphenated English technical words, or subscripted symbols
        let pattern = #"\b(?:[A-Z][A-Z0-9-]{1,11}|[A-Z][a-z]+(?:[A-Z][a-z0-9]+)+|[A-Za-z]+-[A-Za-z0-9-]+)\b"#
        if let regex = try? NSRegularExpression(pattern: pattern) {
            let range = NSRange(text.startIndex..., in: text)
            for match in regex.matches(in: text, range: range) {
                if let r = Range(match.range, in: text) {
                    let word = String(text[r])
                    if word.count >= 2 && !seen.contains(word) {
                        seen.insert(word)
                        found.append(word)
                    }
                }
            }
        }
        return Array(found.prefix(40))
    }
}
