import CoreVideo
import Foundation
import Vision

enum TitleReading: Equatable {
    case noFrame, malformed, blank, unreadable, failed, name(String)
}

enum TitleRecognition {
    // A single-window stream can contain the entire window. Copy only the top
    // strip to independent storage; never pass the stream buffer to Vision.
    static func header(_ buffer: CVPixelBuffer, points: CGSize) -> CGImage? {
        let width = CVPixelBufferGetWidth(buffer)
        let height = CVPixelBufferGetHeight(buffer)
        guard points.width >= 600, points.height >= 400,
              CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA else { return nil }
        let scale = CGFloat(width) / points.width
        guard scale >= 0.9, abs(CGFloat(height) - scale * points.height) <= 3 else { return nil }
        let x = Int(min(260, points.width * 0.38) * scale)
        let w = width - x - Int(110 * scale)
        let h = Int(48 * scale)
        guard w > 0, h <= height, CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        let flags = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                                      bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: flags), let dest = context.data else { return nil }
        for row in 0..<h {
            memcpy(dest + row * w * 4, base + row * stride + x * 4, w * 4)
        }
        return context.makeImage()
    }

    static func read(_ image: CGImage) -> TitleReading {
        // A flat frame is different from a visible header with no legible text.
        guard let bytes = image.dataProvider?.data, let p = CFDataGetBytePtr(bytes) else { return .failed }
        var lo = 255, hi = 0
        for i in stride(from: 1, to: CFDataGetLength(bytes), by: 4) {
            lo = min(lo, Int(p[i]))
            hi = max(hi, Int(p[i]))
        }
        guard hi - lo >= 14 else { return .blank }
        // Non-Retina titles can be below Vision's reliable glyph size.
        var input = image
        if image.height < 80, let scaled = CGContext(data: nil, width: image.width * 2,
            height: image.height * 2, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
            scaled.interpolationQuality = .high
            scaled.draw(image, in: CGRect(x: 0, y: 0, width: scaled.width, height: scaled.height))
            input = scaled.makeImage() ?? image
        }
        let request = VNRecognizeTextRequest()
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        request.usesLanguageCorrection = false
        request.recognitionLevel = .accurate
        do {
            try VNImageRequestHandler(cgImage: input).perform([request])
        } catch { return .failed }
        let blocks = (request.results ?? []).sorted { $0.boundingBox.minX < $1.boundingBox.minX }
        var parts = [String]()
        var previous: CGRect?
        for observation in blocks {
            let box = observation.boundingBox
            guard box.midY > 0.16, box.height > 0.14,
                  let candidate = observation.topCandidates(1).first else { continue }
            let word = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if ["Search", "搜索", "折叠的群聊", ""].contains(word) { continue }
            if let prev = previous {
                if abs(box.midY - prev.midY) > 0.18 { continue }
                if (box.minX - prev.maxX) * CGFloat(image.width) > CGFloat(image.height) * 0.65 { break }
            } else if box.minX > 0.60 { return .unreadable }
            guard candidate.confidence >= 0.5, box.minX > 0.005, box.maxX < 0.995,
                  !word.contains("…"), !word.contains("...") else { return .unreadable }
            parts.append(word)
            previous = box
        }
        let title = parts.joined(separator: " ")
        return title.isEmpty || title.count > 80 ? .unreadable : .name(title)
    }
}

struct TitleProgress {
    private(set) var names: [String] = []
    private var keys = Set<String>()

    mutating func record(_ title: String) {
        let key = title.precomposedStringWithCompatibilityMapping.filter { !$0.isWhitespace }
        guard !key.isEmpty, names.count < 3, keys.insert(key).inserted else { return }
        names.append(title)
    }
}
