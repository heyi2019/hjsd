// Only operate on the WeChat main window. Never request general recording permission.
import AppKit
import ScreenCaptureKit
import Vision

@main
struct WechatTitle {
    @MainActor static func main() {
        guard CommandLine.arguments.dropFirst() == ["--auto"] else { return }
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task { @MainActor in
            await serve()
            exit(0)
        }
        app.run()
    }

    static func respond(_ line: String) {
        FileHandle.standardOutput.write(Data((line + "\n").utf8))
    }

    private static let wechatID = "com.tencent.xinWeChat"
    private static let mainTitles = ["Weixin", "WeChat", "微信"]

    static func isMain(_ window: SCWindow) -> Bool {
        window.owningApplication?.bundleIdentifier == wechatID &&
        mainTitles.contains(window.title ?? "") &&
        window.frame.width >= 600 && window.frame.height >= 400 && window.windowLayer == 0
    }

    @MainActor static func serve() async {
        var chosen: (SCWindow, SCContentFilter)?
        var cache = HeaderCache()
        var failures = 0
        while await Task.detached(operation: { readLine() }).value == "scan" {
            do {
                guard CGPreflightScreenCaptureAccess() else { return respond("permission") }
                if chosen == nil {
                    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
                    let windows = content.windows.filter(isMain)
                    guard windows.count == 1, let window = windows.first else {
                        respond("not_main")
                        continue
                    }
                    chosen = (window, SCContentFilter(desktopIndependentWindow: window))
                }
                guard let (window, filter) = chosen else { return }
                let rows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, 0) as? [[String: Any]]
                let windows = rows?.filter {
                    $0[kCGWindowOwnerPID as String] as? pid_t == window.owningApplication?.processID &&
                    $0[kCGWindowLayer as String] as? Int == 0 && ($0[kCGWindowAlpha as String] as? Double ?? 1) > 0
                } ?? []
                guard let info = windows.first, info[kCGWindowNumber as String] as? CGWindowID == window.windowID,
                      let bounds = info[kCGWindowBounds as String] as? [String: CGFloat],
                      let width = bounds["Width"], width >= 600, (bounds["Height"] ?? 0) >= 400 else {
                    chosen = nil
                    respond("not_main")
                    continue
                }
                guard info[kCGWindowSharingState as String] as? Int == 1 else { return respond("hidden") }
                let x = min(220, width * 0.32)
                let rect = CGRect(x: x, y: 0, width: width - x - 120, height: 48)
                let config = SCStreamConfiguration()
                config.sourceRect = rect
                config.width = Int(rect.width * 2)
                config.height = 96
                config.showsCursor = false
                config.capturesAudio = false
                config.ignoreShadowsSingleWindow = true
                let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                let result = try cache.read(image, rect, width)
                failures = result == "blank" ? failures + 1 : 0
                if failures >= 3 { return respond("unavailable") }
                respond(result)
            } catch {
                failures += 1
                if failures >= 3 { return respond("unavailable") }
                respond("blank")
            }
        }
    }

    struct HeaderCache {
        private var previous: Data?
        private var previousWidth: CGFloat = 0
        private var result = "blank"

        mutating func read(_ image: CGImage, _ rect: CGRect, _ width: CGFloat) throws -> String {
            guard let bytes = image.dataProvider?.data else { return "blank" }
            let pixels = bytes as Data
            if width == previousWidth && previous == pixels { return result }
            if isSolid(image) {
                result = "solid"
            } else {
                let blocks = try WechatTitle.recognizeTitle(image, rect)
                let data = try JSONSerialization.data(withJSONObject: ["width": width, "blocks": blocks])
                result = blocks.isEmpty ? "no_text" : String(decoding: data, as: UTF8.self)
            }
            previous = pixels
            previousWidth = width
            return result
        }

        // Compare rendered pixels, ignoring row padding and differences in the source bitmap format.
        private func isSolid(_ image: CGImage) -> Bool {
            let w = image.width, h = image.height
            guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                                          bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
                  let data = context.data else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            let pixels = UnsafeBufferPointer(start: data.assumingMemoryBound(to: UInt32.self), count: w * h)
            guard let first = pixels.first else { return false }
            return pixels.allSatisfy { $0 == first }
        }
    }

    static func recognizeTitle(_ image: CGImage, _ rect: CGRect) throws -> [[String: Any]] {
        let request = VNRecognizeTextRequest()
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        request.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { observation -> [String: Any]? in
            let box = observation.boundingBox
            guard let candidate = observation.topCandidates(1).first else { return nil }
            return ["text": candidate.string, "confidence": candidate.confidence,
                    "x": rect.minX + box.minX * rect.width, "y": (1 - box.maxY) * rect.height,
                    "width": box.width * rect.width, "height": box.height * rect.height,
                    "clipped": box.minX <= 0.01 || box.maxX >= 0.99]
        }
    }
}
