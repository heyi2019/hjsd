import AppKit
import ScreenCaptureKit

final class WindowCapture: NSObject, SCStreamOutput, SCStreamDelegate {
    private let size: CGSize
    private let queue = DispatchQueue(label: "wechat.title.probe", qos: .userInitiated)
    private let reading: (TitleReading) -> Void
    private let stopped: (Int) -> Void
    private var stream: SCStream?
    private var last: TitleReading?
    private var frameCount = 0
    private var lastStatus: SCFrameStatus?

    init?(filter: SCContentFilter, reading: @escaping (TitleReading) -> Void, stopped: @escaping (Int) -> Void) {
        // Only use the exact filter supplied by the user through the system picker.
        guard filter.style == .window, filter.includedWindows.count == 1,
              let window = filter.includedWindows.first,
              window.owningApplication?.bundleIdentifier == "com.tencent.xinWeChat",
              ["Weixin", "WeChat", "微信"].contains(window.title ?? ""),
              window.windowLayer == 0, window.frame.width >= 600, window.frame.height >= 400 else { return nil }
        self.size = window.frame.size
        self.reading = reading
        self.stopped = stopped
        super.init()
        let config = SCStreamConfiguration()
        let scale = min(2, max(1, CGFloat(filter.pointPixelScale)))
        config.width = Int(size.width * scale)
        config.height = Int(size.height * scale)
        config.minimumFrameInterval = CMTime(value: 1, timescale: 3)
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.queueDepth = 3
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        config.includeChildWindows = false
        config.capturesAudio = false
        config.captureMicrophone = false
        stream = SCStream(filter: filter, configuration: config, delegate: self)
    }

    func start() throws {
        guard let stream else { return }
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        stream.startCapture { [weak self] error in
            if let error { self?.stopped((error as NSError).code) }
        }
    }

    func stop() {
        stream?.stopCapture(completionHandler: nil)
        stream = nil
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) { stopped((error as NSError).code) }
    func streamDidBecomeInactive(_ stream: SCStream) { stopped(0) }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]],
              let raw = attachments.first?[.status] as? Int, let status = SCFrameStatus(rawValue: raw)
        else { return }
        guard status != .idle else { return }
        if status != lastStatus {
            lastStatus = status
            report("stream_status_\(raw)")
        }
        let value: TitleReading = autoreleasepool {
            guard status == .complete || status == .started, let buffer = sample.imageBuffer else { return .noFrame }
            guard let header = TitleRecognition.header(buffer, points: size) else { return .malformed }
            frameCount += 1
            if [1, 3, 10, 30, 100].contains(frameCount) { report("frames_\(frameCount)") }
            return TitleRecognition.read(header)
        }
        if value != last {
            last = value
            reading(value)
        }
    }
}
