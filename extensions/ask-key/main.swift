// Codoptic Ask: a small floating box, opened by one shortcut over any app on the Mac.
// It shows only Codoptic's own page on 127.0.0.1 and sends nothing itself: the page sends the words, with the
// same cookies the Codoptic page in a browser has. It has no token, reads no other keys and sees no screen content.
// Built by lib/ask-key/build.ts. Kept apart from the mac-control helper (extensions/mac-helper), which it does not change.

import AppKit
import Carbon
import Darwin
import Foundation
import WebKit

let appVersion = "1.0"

// MARK: - Arguments

struct Options {
    var socketPath = ""
    var url = "http://127.0.0.1:3230/ask"
    var keyCode: UInt32 = 49
    var modifiers: UInt32 = 2048
}

func parseOptions(_ args: [String]) -> Options {
    var options = Options()
    var index = 1
    while index < args.count {
        let value = index + 1 < args.count ? args[index + 1] : ""
        switch args[index] {
        case "--socket": options.socketPath = value; index += 2
        case "--url": options.url = value; index += 2
        case "--key": options.keyCode = UInt32(value) ?? options.keyCode; index += 2
        case "--mods": options.modifiers = UInt32(value) ?? options.modifiers; index += 2
        default: index += 1
        }
    }
    return options
}

// MARK: - Address rule (the same rule as lib/ask-key/address.ts)

/// Only Codoptic itself: plain http, the host 127.0.0.1 and the port the app runs on, with no user name or password.
func isCodopticAddress(_ url: URL, port: Int) -> Bool {
    return url.scheme == "http"
        && url.host == "127.0.0.1"
        && url.port == port
        && url.user == nil
        && url.password == nil
}

func portOf(_ address: String) -> Int {
    return URL(string: address)?.port ?? -1
}

// MARK: - Socket to Codoptic (one JSON object to a line, the same as lib/browser-bridge/rpc.ts)

final class Link {
    private var fd: Int32 = -1
    private let path: String
    private let onMessage: ([String: Any]) -> Void
    private let onConnect: () -> Void
    private let writes = DispatchQueue(label: "askkey.write")
    var connected: Bool { fd >= 0 }

    init(path: String, onConnect: @escaping () -> Void, onMessage: @escaping ([String: Any]) -> Void) {
        self.path = path
        self.onConnect = onConnect
        self.onMessage = onMessage
    }

    /// Connects now and again every two seconds, so Codoptic can be started after the box.
    func keepConnecting() {
        if path.isEmpty { return }
        DispatchQueue.global().async {
            while true {
                if self.fd < 0 { self.tryConnect() }
                Thread.sleep(forTimeInterval: 2)
            }
        }
    }

    private func tryConnect() {
        let sock = socket(AF_UNIX, SOCK_STREAM, 0)
        if sock < 0 { return }
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8CString)
        if bytes.count > MemoryLayout.size(ofValue: addr.sun_path) { close(sock); return }
        withUnsafeMutablePointer(to: &addr.sun_path) { pointer in
            pointer.withMemoryRebound(to: CChar.self, capacity: bytes.count) { target in
                for (i, byte) in bytes.enumerated() { target[i] = byte }
            }
        }
        let ok = withUnsafePointer(to: &addr) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(sock, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        if ok != 0 { close(sock); return }
        fd = sock
        send(["event": "hello", "version": appVersion])
        DispatchQueue.main.async { self.onConnect() }
        readLoop(sock)
    }

    private func readLoop(_ sock: Int32) {
        var pending = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = read(sock, &buffer, buffer.count)
            if count <= 0 { break }
            pending.append(buffer, count: count)
            while let newline = pending.firstIndex(of: 0x0A) {
                let line = Data(pending[..<newline])
                pending = Data(pending[(newline + 1)...])
                if let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] {
                    DispatchQueue.main.async { self.onMessage(object) }
                }
            }
            if pending.count > 1_000_000 { break }
        }
        close(sock)
        fd = -1
        DispatchQueue.main.async { self.onMessage(["event": "gone"]) }
    }

    func send(_ object: [String: Any]) {
        writes.async {
            guard self.fd >= 0, var data = try? JSONSerialization.data(withJSONObject: object) else { return }
            data.append(0x0A)
            data.withUnsafeBytes { raw in
                _ = Darwin.write(self.fd, raw.baseAddress, raw.count)
            }
        }
    }
}

// MARK: - The floating box

final class AskPanel: NSPanel {
    override var canBecomeKey: Bool { return true }
    override var canBecomeMain: Bool { return false }
}

final class AppController: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    let options: Options
    var link: Link!
    var panel: AskPanel!
    var web: WKWebView!
    var statusItem: NSStatusItem!
    var previousApp: NSRunningApplication?
    var hotKeyRef: EventHotKeyRef?
    var hotKeyRegistered = false
    var hotKeyStatus = 0
    var lastLoadFailed = false
    var escMonitor: Any?
    var quitting = false

    init(options: Options) {
        self.options = options
    }

    var origin: String {
        return "http://127.0.0.1:\(portOf(options.url))"
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildPanel()
        buildMenu()
        registerHotKey()
        link = Link(path: options.socketPath, onConnect: { [weak self] in self?.reportHotKey() }) { [weak self] message in self?.receive(message) }
        link.keepConnecting()
        load()
        escMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            // Escape hides the box while it is the key window, whatever has focus inside the page.
            if event.keyCode == 53, let self = self, self.panel.isKeyWindow {
                self.hide()
                return nil
            }
            return event
        }
    }

    // The box: a borderless floating panel, on the current screen and every space, above full-screen apps.
    func buildPanel() {
        let size = NSSize(width: 560, height: 230)
        panel = AskPanel(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .fullSizeContentView, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.isFloatingPanel = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]

        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore.default()
        web = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        web.wantsLayer = true
        web.layer?.cornerRadius = 14
        web.layer?.masksToBounds = true
        panel.contentView = web
    }

    func buildMenu() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem.button?.title = "Ask"
        let menu = NSMenu()
        menu.addItem(NSMenuItem(title: "Open", action: #selector(toggle), keyEquivalent: ""))
        menu.addItem(NSMenuItem(title: "Settings…", action: #selector(openSettings), keyEquivalent: ""))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "Quit", action: #selector(quit), keyEquivalent: "q"))
        for item in menu.items { item.target = self }
        statusItem.menu = menu
    }

    // Carbon's hot-key call needs no Accessibility permission and reads no other key.
    func registerHotKey() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
            DispatchQueue.main.async { (NSApp.delegate as? AppController)?.toggle() }
            return noErr
        }, 1, &spec, nil, nil)
        let id = EventHotKeyID(signature: OSType(0x4B414E58), id: 1)
        let status = RegisterEventHotKey(options.keyCode, options.modifiers, id, GetApplicationEventTarget(), 0, &hotKeyRef)
        hotKeyRegistered = status == noErr
        hotKeyStatus = Int(status)
    }

    /// Sent to Codoptic each time it connects, so it can tell the person when another app already has the shortcut.
    func reportHotKey() {
        link?.send(["event": "hotkey", "ok": hotKeyRegistered, "status": hotKeyStatus])
    }

    @objc func toggle() {
        if panel.isVisible { hide() } else { show() }
    }

    func show() {
        if let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier != getpid() {
            previousApp = front
        }
        if lastLoadFailed || web.url == nil { load() }
        if let screen = NSScreen.screens.first(where: { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) }) ?? NSScreen.main {
            let visible = screen.visibleFrame
            let size = panel.frame.size
            panel.setFrameOrigin(NSPoint(x: visible.midX - size.width / 2, y: visible.midY + visible.height * 0.1))
        }
        NSApp.activate(ignoringOtherApps: true)
        panel.makeKeyAndOrderFront(nil)
        web.evaluateJavaScript("var t=document.querySelector('textarea'); if (t) t.focus();", completionHandler: nil)
    }

    func hide() {
        panel.orderOut(nil)
        // Focus goes back to the app the person was in.
        previousApp?.activate(options: [])
        previousApp = nil
    }

    func load() {
        lastLoadFailed = false
        guard let url = URL(string: options.url) else { return }
        web.load(URLRequest(url: url))
    }

    @objc func openSettings() {
        if let url = URL(string: origin + "/settings") { NSWorkspace.shared.open(url) }
    }

    @objc func quit() {
        quitting = true
        NSApp.terminate(nil)
    }

    // Codoptic's own commands: show, hide, status and quit.
    func receive(_ message: [String: Any]) {
        // Events from Codoptic need no answer; only commands do.
        if message["event"] != nil { return }
        guard let method = message["method"] as? String else { return }
        let id = message["id"]
        var result: [String: Any] = [:]
        switch method {
        case "show":
            show()
        case "hide":
            hide()
        case "status":
            result = ["visible": panel.isVisible, "registered": hotKeyRegistered, "url": options.url, "allowed": isCodopticAddress(URL(string: options.url) ?? URL(fileURLWithPath: "/"), port: portOf(options.url))]
        case "quit":
            link.send(["id": id ?? 0, "result": [:]])
            quitting = true
            NSApp.terminate(nil)
            return
        default:
            link.send(["id": id ?? 0, "error": ["code": "unknown", "message": "Unknown command."]])
            return
        }
        link.send(["id": id ?? 0, "result": result])
    }

    // MARK: web navigation: only Codoptic's own address stays in the box

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if url.absoluteString == "about:blank" { decisionHandler(.allow); return }
        if isCodopticAddress(url, port: portOf(options.url)) { decisionHandler(.allow); return }
        // Every other address opens in the default browser, and the box stays as it is.
        if url.scheme == "http" || url.scheme == "https" || url.scheme == "mailto" { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, url.scheme == "http" || url.scheme == "https" { NSWorkspace.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        lastLoadFailed = true
        showNotRunning()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        lastLoadFailed = true
        showNotRunning()
    }

    func showNotRunning() {
        let words = "<html><body style='font:15px -apple-system,sans-serif;background:#1d1f24;color:#e8eaf0;margin:0;display:flex;align-items:center;justify-content:center;height:100vh;padding:24px;box-sizing:border-box;text-align:center'><p>Codoptic is not running. Open Codoptic, then press the shortcut again.</p></body></html>"
        web.loadHTMLString(words, baseURL: nil)
    }
}

// MARK: - Self-test (run with --selftest; checks the address rule above on sample addresses)

func selfTest() -> Int32 {
    let cases: [(String, Bool)] = [
        ("http://127.0.0.1:3230/ask", true),
        ("http://127.0.0.1:3230/tic?conversation=x", true),
        ("http://localhost:3230/ask", false),
        ("http://127.0.0.1:3231/ask", false),
        ("https://127.0.0.1:3230/ask", false),
        ("http://127.0.0.1.evil.example:3230/ask", false),
        ("http://user@127.0.0.1:3230/ask", false),
        ("https://example.com/", false),
        ("file:///etc/passwd", false),
        ("about:blank", false),
    ]
    var failed = 0
    for (text, expected) in cases {
        let got = URL(string: text).map { isCodopticAddress($0, port: 3230) } ?? false
        if got != expected { failed += 1; print("FAIL \(text) expected \(expected)") }
    }
    print(failed == 0 ? "selftest ok \(cases.count)" : "selftest failed \(failed)")
    return failed == 0 ? 0 : 1
}

// MARK: - Start

if CommandLine.arguments.contains("--selftest") {
    exit(selfTest())
}

let options = parseOptions(CommandLine.arguments)
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let controller = AppController(options: options)
app.delegate = controller
app.run()
