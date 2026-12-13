import AppKit
@preconcurrency import ScreenCaptureKit

// Only classification codes and counts go to stdout. Names stay in this window.
func report(_ event: String) {
    FileHandle.standardOutput.write(Data((event + "\n").utf8))
}

@main
@MainActor
final class TitleProbe: NSObject, NSApplicationDelegate, SCContentSharingPickerObserver {
    private let picker = SCContentSharingPicker.shared
    private let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 364, height: 356),
                                 styleMask: [.titled, .closable], backing: .buffered, defer: false)
    private let current = NSTextField(labelWithString: "等待选择微信主窗口")
    private let hint = NSTextField(wrappingLabelWithString: "")
    private let names = NSTextField(wrappingLabelWithString: "")
    private let progress = NSProgressIndicator()
    private let select = NSButton()
    private let verify = NSButton()
    private let end = NSButton()
    private var result = TitleProgress()
    private var capture: WindowCapture?
    private var generation = 0
    private var pending: Task<Void, Never>?
    private var timer: Task<Void, Never>?
    private var picking = false

    static func main() {
        let app = NSApplication.shared
        let delegate = TitleProbe()
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        panel.title = "微信标题识别 · 画面检测"
        panel.level = .floating
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.sharingType = .none
        if let screen = NSScreen.main?.visibleFrame {
            panel.setFrameTopLeftPoint(NSPoint(x: screen.maxX - 380, y: screen.maxY - 36))
        }
        func add(_ view: NSView, _ y: CGFloat, _ h: CGFloat, _ x: CGFloat = 20, _ w: CGFloat = 324) {
            view.frame = NSRect(x: x, y: y, width: w, height: h)
            panel.contentView?.addSubview(view)
        }
        let heading = NSTextField(labelWithString: "连续切换 3 个不同的聊天")
        heading.font = .systemFont(ofSize: 14, weight: .semibold)
        add(heading, 316, 20)
        current.font = .systemFont(ofSize: 19, weight: .medium)
        current.lineBreakMode = .byTruncatingMiddle
        add(current, 275, 29)
        progress.isIndeterminate = false
        progress.maxValue = 3
        add(progress, 252, 14)
        hint.textColor = .secondaryLabelColor
        add(hint, 186, 58)
        names.maximumNumberOfLines = 3
        names.font = .systemFont(ofSize: 14)
        add(names, 108, 72)
        let privacy = NSTextField(wrappingLabelWithString: "仅在本机识别标题，不保存画面，不连接 ERP。\n采集最长 2 分钟，关闭即可退出。")
        privacy.font = .systemFont(ofSize: 12)
        privacy.textColor = .secondaryLabelColor
        add(privacy, 58, 40)
        for (i, item) in [(select, "选择微信", #selector(choose)), (verify, "三项一致", #selector(confirm)),
                          (end, "停止", #selector(stop))].enumerated() {
            item.0.title = item.1
            item.0.target = self
            item.0.action = item.2
            item.0.bezelStyle = .rounded
            add(item.0, 14, 32, 14 + CGFloat(i) * 114, 108)
        }
        var options = SCContentSharingPickerConfiguration()
        options.allowedPickerModes = [.singleWindow]
        options.allowsChangingSelectedContent = false
        options.excludedBundleIDs = [Bundle.main.bundleIdentifier ?? ""]
        picker.defaultConfiguration = options
        picker.maximumStreamCount = 1
        picker.add(self)
        panel.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        choose()
    }

    @objc private func choose() {
        guard !picking, capture == nil else { return }
        result = TitleProgress()
        progress.doubleValue = 0
        names.stringValue = ""
        names.toolTip = nil
        current.stringValue = "请选择微信主窗口"
        hint.stringValue = "请点选微信聊天主窗口。选择其他窗口时，测试程序将停止。"
        verify.isEnabled = false
        select.isEnabled = false
        end.title = "退出"
        picking = true
        picker.isActive = true
        report("picker")
        picker.present(using: .window)
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter,
                                         for stream: SCStream?) {
        DispatchQueue.main.async { self.begin(filter) }
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        DispatchQueue.main.async {
            if self.picking { self.finish("cancel", "已取消选择", "点击「选择微信」可重新测试。") }
        }
    }

    nonisolated func contentSharingPickerStartDidFailWithError(_ error: Error) {
        let code = (error as NSError).code
        DispatchQueue.main.async {
            if self.picking { self.finish("picker_error_\(code)", "选择器未打开", "系统错误码 \(code)") }
        }
    }

    private func begin(_ filter: SCContentFilter) {
        guard picking else { return }
        picking = false
        let token = generation
        guard let source = WindowCapture(filter: filter, reading: { [weak self] value in
            DispatchQueue.main.async {
                guard let self, self.generation == token else { return }
                self.display(value)
            }
        }, stopped: { [weak self] code in
            DispatchQueue.main.async {
                guard let self, self.generation == token else { return }
                self.finish("ended_\(code)", "共享已停止", code == 0 ? "所选窗口已不活跃。" : "系统错误码 \(code)")
            }
        }) else {
            finish("rejected", "没有读取画面", "无法确认所选窗口是微信主窗口。请先打开微信聊天页，再重新选择。")
            return
        }
        capture = source
        current.stringValue = "等待读取标题"
        hint.stringValue = "请依次切换 3 个不同聊天，每个停留 2 秒。保持微信窗口大小不变。"
        end.title = "停止"
        do { try source.start() } catch {
            finish("start_error", "启动识别失败", "请停止其他共享后重试。")
            return
        }
        report("selected")
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(120))
            guard !Task.isCancelled, let self, self.generation == token else { return }
            self.finish("timeout", "测试已到时", "已停止共享，未收集到 3 个不同的标题。")
        }
    }

    private func display(_ reading: TitleReading) {
        pending?.cancel()
        switch reading {
        case .noFrame:
            report("no_frame")
            current.stringValue = "系统尚未提供画面"
            hint.stringValue = "请把微信主窗口切到前台，保持可见。"
        case .malformed:
            finish("format_error", "窗口尺寸或画面格式异常", "请保持窗口大小不变，重新选择微信。")
        case .blank:
            report("blank")
            current.stringValue = "标题区域空白"
            hint.stringValue = "请确认微信聊天页可见。若切换后仍为空白，请停止测试。"
        case .unreadable:
            report("no_title")
            current.stringValue = "未读到完整标题"
            hint.stringValue = "请切换到名称较短的聊天并停留 2 秒。"
        case .failed:
            finish("vision_error", "标题识别失败", "请重新选择微信主窗口。")
        case .name(let name):
            current.stringValue = name
            hint.stringValue = "请核对上方名称，再切换到下一位好友。每个聊天停留 2 秒。"
            pending = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(750))
                guard !Task.isCancelled, let self, self.capture != nil else { return }
                self.result.record(name)
                let count = self.result.names.count
                self.progress.doubleValue = Double(count)
                self.names.stringValue = self.result.names.enumerated().map {
                    "\($0.offset + 1)    \($0.element.prefix(19))"
                }.joined(separator: "\n")
                self.names.toolTip = self.result.names.joined(separator: "\n")
                report("distinct_\(count)")
                if count == 3 {
                    self.finish("review", "已停止共享，请核对", "三个名称和顺序都正确，请点「三项一致」。若有误，请重新选择微信。")
                    self.verify.isEnabled = true
                }
            }
        }
    }

    private func finish(_ code: String, _ title: String, _ detail: String) {
        generation += 1
        pending?.cancel()
        timer?.cancel()
        picking = false
        capture?.stop()
        capture = nil
        picker.isActive = false
        current.stringValue = title
        hint.stringValue = detail
        select.isEnabled = true
        end.title = "退出"
        report(code)
    }

    @objc private func confirm() {
        guard result.names.count == 3, capture == nil else { return }
        verify.isEnabled = false
        current.stringValue = "三个名称已核对"
        hint.stringValue = "测试结束。关闭此窗口即可清除本次结果。"
        report("confirmed")
    }

    @objc private func stop() {
        if capture == nil { NSApp.terminate(nil) }
        else { finish("stopped", "已停止共享", "可重新选择微信或退出。") }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        generation += 1
        pending?.cancel()
        timer?.cancel()
        capture?.stop()
        picker.remove(self)
        picker.isActive = false
        report("closed")
    }
}
