import AppKit
import Foundation
import ScreenSaver
@preconcurrency import WebKit

// MARK: - Preferences

private struct SaverPreferences: Equatable, Sendable {
    static let moduleName = "com.shawnkyzer.molecularuniverse.saver"
    static let storageKey = "molecular-universe.settings.v1"
    static let didChangeNotification = Notification.Name("MolecularUniverseSaverPreferencesDidChange")

    static let qualityChoices: [(id: String, title: String)] = [
        ("auto", "Auto"),
        ("low", "Low"),
        ("medium", "Medium"),
        ("high", "High"),
        ("ultra", "Ultra"),
    ]

    static let paletteChoices: [(id: String, title: String)] = [
        ("signature", "Signature"),
        ("arctic", "Arctic"),
        ("ember", "Ember"),
    ]

    private enum Keys {
        static let showInfo = "showInfo"
        static let sound = "sound"
        static let quality = "quality"
        static let palette = "palette"
    }

    var showInfo: Bool
    var sound: Bool
    var quality: String
    var palette: String

    static let defaultsValue = SaverPreferences(
        showInfo: true,
        sound: false,
        quality: "auto",
        palette: "signature"
    )

    private static func userDefaults() -> UserDefaults {
        let store = ScreenSaverDefaults(forModuleWithName: moduleName) ?? UserDefaults.standard
        store.register(defaults: [
            Keys.showInfo: defaultsValue.showInfo,
            Keys.sound: defaultsValue.sound,
            Keys.quality: defaultsValue.quality,
            Keys.palette: defaultsValue.palette,
        ])
        return store
    }

    static func load() -> SaverPreferences {
        let store = userDefaults()
        let rawQuality = store.string(forKey: Keys.quality) ?? defaultsValue.quality
        let quality = qualityChoices.contains(where: { $0.id == rawQuality })
            ? rawQuality
            : defaultsValue.quality

        let rawPalette = store.string(forKey: Keys.palette) ?? defaultsValue.palette
        let palette = paletteChoices.contains(where: { $0.id == rawPalette })
            ? rawPalette
            : defaultsValue.palette

        let showInfo = (store.object(forKey: Keys.showInfo) as? Bool) ?? defaultsValue.showInfo
        let sound = (store.object(forKey: Keys.sound) as? Bool) ?? defaultsValue.sound

        return SaverPreferences(
            showInfo: showInfo,
            sound: sound,
            quality: quality,
            palette: palette
        )
    }

    func save() {
        let store = Self.userDefaults()
        store.set(showInfo, forKey: Keys.showInfo)
        store.set(sound, forKey: Keys.sound)
        store.set(quality, forKey: Keys.quality)
        store.set(palette, forKey: Keys.palette)
        store.synchronize()
        NotificationCenter.default.post(name: Self.didChangeNotification, object: nil)
    }

    func localStorageSyncScript() -> String {
        let patchObject: [String: Any] = [
            "showInfo": showInfo,
            "sound": sound,
            "quality": quality,
            "palette": palette,
        ]
        let jsonData = (try? JSONSerialization.data(withJSONObject: patchObject)) ?? Data("{}".utf8)
        let patchJSON = String(data: jsonData, encoding: .utf8) ?? "{}"
        return """
        (function() {
          var key = '\(Self.storageKey)';
          var patch = \(patchJSON);
          var storage;
          try {
            storage = window.localStorage;
            storage.getItem(key);
          } catch (err) {
            var mem = Object.create(null);
            storage = {
              get length() { return Object.keys(mem).length; },
              clear: function() { mem = Object.create(null); },
              getItem: function(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
              key: function(i) { return Object.keys(mem)[i] || null; },
              removeItem: function(k) { delete mem[k]; },
              setItem: function(k, v) { mem[String(k)] = String(v); }
            };
            try {
              Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
            } catch (_) {}
          }
          try {
            var current = {};
            var raw = storage.getItem(key);
            if (raw) {
              var parsed = JSON.parse(raw);
              if (parsed && typeof parsed === 'object') current = parsed;
            }
            Object.assign(current, patch);
            storage.setItem(key, JSON.stringify(current));
          } catch (_) {}
        })();
        """
    }
}

// MARK: - Custom URL Scheme Handler (app://bundle/...)

private final class BundleSchemeHandler: NSObject, WKURLSchemeHandler {
    private let distRoot: URL
    private var activeTasks = Set<ObjectIdentifier>()

    init(distRoot: URL) {
        self.distRoot = distRoot.standardizedFileURL.resolvingSymlinksInPath()
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let taskID = ObjectIdentifier(urlSchemeTask as AnyObject)
        activeTasks.insert(taskID)
        defer { activeTasks.remove(taskID) }

        guard let url = urlSchemeTask.request.url,
              url.scheme?.lowercased() == "app"
        else {
            let fallback = URL(string: "app://bundle/")!
            respondError(task: urlSchemeTask, taskID: taskID, url: fallback, statusCode: 400, message: "Bad Request")
            return
        }

        guard url.host?.lowercased() == "bundle" else {
            respondError(task: urlSchemeTask, taskID: taskID, url: url, statusCode: 403, message: "Forbidden")
            return
        }

        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let decodedPath = components.percentEncodedPath.removingPercentEncoding,
              !decodedPath.contains("\0")
        else {
            respondError(task: urlSchemeTask, taskID: taskID, url: url, statusCode: 400, message: "Bad Request")
            return
        }

        let segments = decodedPath.split(whereSeparator: { $0 == "/" || $0 == "\\" })
        if segments.contains("..") {
            respondError(task: urlSchemeTask, taskID: taskID, url: url, statusCode: 403, message: "Forbidden")
            return
        }

        let relativePath = segments.isEmpty ? "index.html" : segments.joined(separator: "/")
        let candidate = distRoot
            .appendingPathComponent(relativePath, isDirectory: false)
            .standardizedFileURL
            .resolvingSymlinksInPath()

        let rootPrefix = distRoot.path.hasSuffix("/") ? distRoot.path : distRoot.path + "/"
        guard candidate.path.hasPrefix(rootPrefix) else {
            respondError(task: urlSchemeTask, taskID: taskID, url: url, statusCode: 403, message: "Forbidden")
            return
        }

        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDirectory),
              !isDirectory.boolValue,
              let data = try? Data(contentsOf: candidate)
        else {
            respondError(task: urlSchemeTask, taskID: taskID, url: url, statusCode: 404, message: "Not Found")
            return
        }

        let mime = Self.mimeType(forExtension: candidate.pathExtension)
        respond(task: urlSchemeTask, taskID: taskID, url: url, statusCode: 200, mimeType: mime, body: data)
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let taskID = ObjectIdentifier(urlSchemeTask as AnyObject)
        activeTasks.remove(taskID)
    }

    private func respondError(
        task: WKURLSchemeTask,
        taskID: ObjectIdentifier,
        url: URL,
        statusCode: Int,
        message: String
    ) {
        respond(
            task: task,
            taskID: taskID,
            url: url,
            statusCode: statusCode,
            mimeType: "text/plain; charset=utf-8",
            body: Data(message.utf8)
        )
    }

    private func respond(
        task: WKURLSchemeTask,
        taskID: ObjectIdentifier,
        url: URL,
        statusCode: Int,
        mimeType: String,
        body: Data
    ) {
        guard activeTasks.contains(taskID) else { return }
        let headers: [String: String] = [
            "Content-Type": mimeType,
            "Content-Length": "\(body.count)",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
        ]
        guard let response = HTTPURLResponse(
            url: url,
            statusCode: statusCode,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        ) else {
            task.didFailWithError(URLError(.cannotParseResponse))
            return
        }
        task.didReceive(response)
        task.didReceive(body)
        task.didFinish()
    }

    static func mimeType(forExtension ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm":
            return "text/html; charset=utf-8"
        case "js", "mjs", "cjs":
            return "text/javascript; charset=utf-8"
        case "css":
            return "text/css; charset=utf-8"
        case "json", "map":
            return "application/json; charset=utf-8"
        case "mub", "bin":
            return "application/octet-stream"
        case "png":
            return "image/png"
        case "svg":
            return "image/svg+xml"
        case "webp":
            return "image/webp"
        case "jpg", "jpeg":
            return "image/jpeg"
        case "ico":
            return "image/x-icon"
        case "woff2":
            return "font/woff2"
        case "woff":
            return "font/woff"
        case "ttf":
            return "font/ttf"
        case "wasm":
            return "application/wasm"
        default:
            return "application/octet-stream"
        }
    }
}

// MARK: - Configure Sheet Controller

private final class ConfigureSheetController: NSObject {
    let window: NSWindow

    private let palettePopup = NSPopUpButton(frame: .zero, pullsDown: false)
    private let qualityPopup = NSPopUpButton(frame: .zero, pullsDown: false)
    private let captionsCheckbox = NSButton(checkboxWithTitle: "Show scientific information", target: nil, action: nil)
    private let soundCheckbox = NSButton(checkboxWithTitle: "Play ambient sound", target: nil, action: nil)

    override init() {
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 390, height: 260),
            styleMask: [.titled],
            backing: .buffered,
            defer: false
        )
        window.title = "Molecular Universe Options"
        window.isReleasedWhenClosed = false
        super.init()
        buildUI()
        reloadFromDefaults()
    }

    func reloadFromDefaults() {
        applyToControls(SaverPreferences.load())
    }

    private func applyToControls(_ prefs: SaverPreferences) {
        if let paletteIndex = SaverPreferences.paletteChoices.firstIndex(where: { $0.id == prefs.palette }) {
            palettePopup.selectItem(at: paletteIndex)
        }
        if let qualityIndex = SaverPreferences.qualityChoices.firstIndex(where: { $0.id == prefs.quality }) {
            qualityPopup.selectItem(at: qualityIndex)
        }
        captionsCheckbox.state = prefs.showInfo ? .on : .off
        soundCheckbox.state = prefs.sound ? .on : .off
    }

    private func buildUI() {
        for choice in SaverPreferences.paletteChoices {
            palettePopup.addItem(withTitle: choice.title)
        }
        for choice in SaverPreferences.qualityChoices {
            qualityPopup.addItem(withTitle: choice.title)
        }
        palettePopup.translatesAutoresizingMaskIntoConstraints = false
        qualityPopup.translatesAutoresizingMaskIntoConstraints = false
        palettePopup.widthAnchor.constraint(greaterThanOrEqualToConstant: 170).isActive = true
        qualityPopup.widthAnchor.constraint(greaterThanOrEqualToConstant: 170).isActive = true

        let heading = NSTextField(labelWithString: "Molecular Universe")
        heading.font = NSFont.systemFont(ofSize: 15, weight: .semibold)

        let subtitle = NSTextField(labelWithString: "Real-time 3D life-science screensaver")
        subtitle.font = NSFont.systemFont(ofSize: 12)
        subtitle.textColor = NSColor.secondaryLabelColor

        let headerStack = NSStackView(views: [heading, subtitle])
        headerStack.orientation = .vertical
        headerStack.alignment = .leading
        headerStack.spacing = 2

        let grid = NSGridView(views: [
            [makeFieldLabel("Palette:"), palettePopup],
            [makeFieldLabel("Graphics Quality:"), qualityPopup],
            [makeFieldLabel("Captions:"), captionsCheckbox],
            [makeFieldLabel("Audio:"), soundCheckbox],
        ])
        grid.rowAlignment = .firstBaseline
        grid.rowSpacing = 12
        grid.columnSpacing = 12
        grid.column(at: 0).xPlacement = .trailing
        grid.column(at: 1).xPlacement = .leading

        let resetButton = NSButton(title: "Reset Defaults", target: self, action: #selector(resetDefaultsPressed))
        let cancelButton = NSButton(title: "Cancel", target: self, action: #selector(cancelPressed))
        cancelButton.keyEquivalent = "\u{1b}"
        let okButton = NSButton(title: "OK", target: self, action: #selector(okPressed))
        okButton.keyEquivalent = "\r"

        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)

        let footerStack = NSStackView(views: [resetButton, spacer, cancelButton, okButton])
        footerStack.orientation = .horizontal
        footerStack.alignment = .centerY
        footerStack.spacing = 8

        let rootStack = NSStackView(views: [headerStack, grid, footerStack])
        rootStack.orientation = .vertical
        rootStack.alignment = .leading
        rootStack.spacing = 18
        rootStack.edgeInsets = NSEdgeInsets(top: 20, left: 22, bottom: 20, right: 22)
        rootStack.translatesAutoresizingMaskIntoConstraints = false

        let contentView = NSView(frame: window.contentRect(forFrameRect: window.frame))
        contentView.addSubview(rootStack)
        window.contentView = contentView

        NSLayoutConstraint.activate([
            contentView.widthAnchor.constraint(greaterThanOrEqualToConstant: 390),
            rootStack.topAnchor.constraint(equalTo: contentView.topAnchor),
            rootStack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
            rootStack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
            rootStack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),
            footerStack.widthAnchor.constraint(equalTo: rootStack.widthAnchor, constant: -44),
        ])
    }

    private func makeFieldLabel(_ text: String) -> NSTextField {
        let label = NSTextField(labelWithString: text)
        label.alignment = .right
        return label
    }

    @objc private func resetDefaultsPressed() {
        applyToControls(SaverPreferences.defaultsValue)
    }

    @objc private func cancelPressed() {
        reloadFromDefaults()
        closeSheet(response: .cancel)
    }

    @objc private func okPressed() {
        let paletteIndex = max(0, palettePopup.indexOfSelectedItem)
        let qualityIndex = max(0, qualityPopup.indexOfSelectedItem)
        let prefs = SaverPreferences(
            showInfo: captionsCheckbox.state == .on,
            sound: soundCheckbox.state == .on,
            quality: SaverPreferences.qualityChoices[qualityIndex].id,
            palette: SaverPreferences.paletteChoices[paletteIndex].id
        )
        prefs.save()
        closeSheet(response: .OK)
    }

    private func closeSheet(response: NSApplication.ModalResponse) {
        if let parent = window.sheetParent {
            parent.endSheet(window, returnCode: response)
        } else {
            window.orderOut(nil)
        }
    }
}

// MARK: - Principal ScreenSaverView

@objc(MolecularUniverseView)
public final class MolecularUniverseView: ScreenSaverView, WKNavigationDelegate, WKUIDelegate {
    private static let backgroundColor = NSColor(
        srgbRed: 0x03 / 255.0,
        green: 0x08 / 255.0,
        blue: 0x12 / 255.0,
        alpha: 1.0
    )

    private static let lockdownScriptSource = """
    (function() {
      var style = document.createElement('style');
      style.textContent = [
        '::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }',
        'html, body { overflow: hidden !important; background: #030812 !important; cursor: none !important; user-select: none !important; -webkit-user-select: none !important; }'
      ].join('\\n');
      (document.head || document.documentElement).appendChild(style);
      document.addEventListener('contextmenu', function(event) { event.preventDefault(); }, true);
    })();
    """

    private var webView: WKWebView?
    private var contentController: WKUserContentController?
    private var sheetController: ConfigureSheetController?

    public override init?(frame: NSRect, isPreview: Bool) {
        super.init(frame: frame, isPreview: isPreview)
        commonInit()
    }

    public required init?(coder: NSCoder) {
        super.init(coder: coder)
        commonInit()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    private func commonInit() {
        animationTimeInterval = 0.5
        wantsLayer = true
        layer?.backgroundColor = Self.backgroundColor.cgColor

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handlePreferencesDidChange(_:)),
            name: SaverPreferences.didChangeNotification,
            object: nil
        )
    }

    @objc private func handlePreferencesDidChange(_ notification: Notification) {
        applyUpdatedPreferences()
    }

    public override func draw(_ rect: NSRect) {
        Self.backgroundColor.setFill()
        rect.fill()
    }

    /// Pass all pointer activity straight to ScreenSaverEngine so mouse motion/clicks dismiss immediately.
    public override func hitTest(_ point: NSPoint) -> NSView? {
        nil
    }

    public override func startAnimation() {
        super.startAnimation()
        let view = ensureWebView()
        refreshUserScripts()
        view.load(URLRequest(url: entryURL()))
    }

    /// Navigate to about:blank and release WKWebView so resident legacyScreenSaver processes on Sonoma/Sequoia
    /// release WebGL2/GPU resources completely after unlock.
    public override func stopAnimation() {
        tearDownWebView()
        super.stopAnimation()
    }

    public override func animateOneFrame() {
        // Rendering is driven natively by WKWebView's Metal/WebGL2 display-link loop.
    }

    public override var hasConfigureSheet: Bool {
        true
    }

    public override var configureSheet: NSWindow? {
        let controller = sheetController ?? ConfigureSheetController()
        sheetController = controller
        controller.reloadFromDefaults()
        return controller.window
    }

    // MARK: - WKWebView Setup & Teardown

    private func distDirectoryURL() -> URL {
        let bundle = Bundle(for: MolecularUniverseView.self)
        if let resourceURL = bundle.resourceURL {
            return resourceURL.appendingPathComponent("dist", isDirectory: true)
        }
        return bundle.bundleURL.appendingPathComponent("Contents/Resources/dist", isDirectory: true)
    }

    private func entryURL() -> URL {
        let urlString = isPreview ? "app://bundle/index.html?clean" : "app://bundle/index.html"
        return URL(string: urlString)!
    }

    private func ensureWebView() -> WKWebView {
        if let existing = webView {
            existing.frame = bounds
            return existing
        }

        let controller = WKUserContentController()
        contentController = controller

        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.websiteDataStore = .nonPersistent()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.setURLSchemeHandler(BundleSchemeHandler(distRoot: distDirectoryURL()), forURLScheme: "app")

        let created = WKWebView(frame: bounds, configuration: config)
        created.autoresizingMask = [.width, .height]
        created.navigationDelegate = self
        created.uiDelegate = self
        if created.responds(to: NSSelectorFromString("setDrawsBackground:"))
            || created.responds(to: NSSelectorFromString("_setDrawsBackground:"))
        {
            created.setValue(false, forKey: "drawsBackground")
        }

        addSubview(created)
        webView = created
        return created
    }

    private func tearDownWebView() {
        guard let existing = webView else { return }
        existing.navigationDelegate = nil
        existing.uiDelegate = nil
        existing.stopLoading()
        if let blank = URL(string: "about:blank") {
            existing.load(URLRequest(url: blank))
        }
        existing.removeFromSuperview()
        webView = nil
        contentController = nil
    }

    private func refreshUserScripts() {
        guard let controller = contentController else { return }
        controller.removeAllUserScripts()
        let prefs = SaverPreferences.load()
        controller.addUserScript(
            WKUserScript(
                source: prefs.localStorageSyncScript(),
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
        )
        controller.addUserScript(
            WKUserScript(
                source: Self.lockdownScriptSource,
                injectionTime: .atDocumentEnd,
                forMainFrameOnly: true
            )
        )
    }

    private func applyUpdatedPreferences() {
        refreshUserScripts()
        guard let activeWebView = webView, isAnimating else { return }
        let syncScript = SaverPreferences.load().localStorageSyncScript()
        let targetURL = entryURL()
        activeWebView.evaluateJavaScript(syncScript) { [weak activeWebView] _, _ in
            activeWebView?.load(URLRequest(url: targetURL))
        }
    }

    // MARK: - WKNavigationDelegate & WKUIDelegate

    public func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        if url.absoluteString == "about:blank" {
            decisionHandler(.allow)
            return
        }
        if url.scheme?.lowercased() == "app", url.host?.lowercased() == "bundle" {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
    }

    public func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        nil
    }

    public func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        completionHandler()
    }

    public func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        completionHandler(false)
    }

    public func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        completionHandler(nil)
    }
}
