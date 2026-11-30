//
//  ViewController.swift
//  LogGPT
//
//  Created by Michael Sullivan on 11/4/24.
//

import Cocoa
import SafariServices
import WebKit

class ViewController: NSViewController, WKNavigationDelegate, WKScriptMessageHandler {

    @IBOutlet var webView: WKWebView!

    private var extensionBundleIdentifier: String {
        if let configured = Bundle.main.object(forInfoDictionaryKey: "LogGPTExtensionBundleIdentifier") as? String,
           !configured.isEmpty {
            return configured
        }
        return "ai.unixwzrd.LogGPT.Extension"
    }

    override func viewDidLoad() {
        super.viewDidLoad()

        self.webView.navigationDelegate = self

        self.webView.configuration.userContentController.add(self, name: "controller")

        installInterfaceLocalization()

        StoreKitManager.shared.onChange = { [weak self] snapshot in
            self?.showPlusPurchase(snapshot)
        }
        StoreKitManager.shared.onPurchaseCompleted = { [weak self] in
            self?.showPurchaseConfirmationAndQuit()
        }
        StoreKitManager.shared.start()

        self.webView.loadFileURL(Bundle.main.url(forResource: "Main", withExtension: "html")!, allowingReadAccessTo: Bundle.main.resourceURL!)
    }

    private func installInterfaceLocalization() {
        let keys = [
            "icon_alt",
            "extension_hint",
            "preferences_active",
            "preferences_hint",
            "open_preferences",
            "settings_active",
            "settings_inactive",
            "settings_hint",
            "open_settings",
            "one_time",
            "get_plus",
            "archive_benefit",
            "checking_plus",
            "upgrade",
            "upgrade_price",
            "restore",
            "debug_button",
            "debug_help",
            "privacy",
            "help_privacy",
            "mobile_guide",
            "privacy_policy",
            "plus_active",
            "plus_unlocked",
            "entitlement_status"
        ]
        let messages = Dictionary(uniqueKeysWithValues: keys.map { key in
            (key, Bundle.main.localizedString(forKey: key, value: nil, table: "MacInterface"))
        })
        let payload: [String: Any] = [
            "language": Bundle.main.preferredLocalizations.first ?? "en",
            "messages": messages,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.configuration.userContentController.addUserScript(WKUserScript(
            source: "window.LogGPTMacText = \(json)",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
    }

    override func viewDidAppear() {
        super.viewDidAppear()
        view.window?.title = PlusEntitlement.cachedValue ? "LogGPT Plus" : "LogGPT"
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard navigationAction.navigationType == .linkActivated else {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        if let url = navigationAction.request.url,
           url.scheme == "https", url.host == "unixwzrd.ai" {
            NSWorkspace.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let useSettingsInsteadOfPreferences: Bool
        if #available(macOS 13, *) {
            useSettingsInsteadOfPreferences = true
        } else {
            useSettingsInsteadOfPreferences = false
        }
        webView.evaluateJavaScript("show(null, \(useSettingsInsteadOfPreferences))")

        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionBundleIdentifier) { (state, error) in
            guard let state = state, error == nil else {
                // Insert code to inform the user that something went wrong.
                return
            }

            DispatchQueue.main.async {
                webView.evaluateJavaScript("show(\(state.isEnabled), \(useSettingsInsteadOfPreferences))")
            }
        }
        showPlusPurchase(StoreKitManager.shared.currentSnapshot)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let action: String?
        if let string = message.body as? String {
            action = string
        } else if let dictionary = message.body as? [String: Any] {
            action = dictionary["action"] as? String
        } else {
            action = nil
        }

        switch action {
        case "open-preferences":
            SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionBundleIdentifier) { _ in
                DispatchQueue.main.async {
                    NSApplication.shared.terminate(nil)
                }
            }
        case "purchase-plus":
            Task { await StoreKitManager.shared.purchase() }
        case "restore-purchases":
            Task { await StoreKitManager.shared.restore() }
        case "refresh-purchases":
            Task { await StoreKitManager.shared.reload() }
        #if DEBUG
        case "reset-plus-development-cache":
            StoreKitManager.shared.clearDevelopmentEntitlementCache()
        #endif
        default:
            break
        }
    }

    private func showPlusPurchase(_ snapshot: StoreKitManager.Snapshot) {
        (NSApplication.shared.delegate as? AppDelegate)?.updateBranding(hasPlus: snapshot.hasPlus)
        view.window?.title = snapshot.hasPlus ? "LogGPT Plus" : "LogGPT"
        let payload: [String: Any] = [
            "hasPlus": snapshot.hasPlus,
            "isLoading": snapshot.isLoading,
            "displayPrice": snapshot.displayPrice ?? NSNull(),
            "message": snapshot.message,
            "entitlementSource": snapshot.entitlementSource,
            "showDebugControls": _isDebugAssertConfiguration(),
        ]
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("updatePlusPurchase(\(json))")
    }

    private func showPurchaseConfirmationAndQuit() {
        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = String(localized: "LogGPT Plus is ready")
        alert.informativeText = String(localized: "Generated and uploaded artifact downloads are enabled. No additional Safari configuration is required.")
        alert.addButton(withTitle: String(localized: "Done"))
        if let window = view.window {
            alert.beginSheetModal(for: window) { _ in
                NSApplication.shared.terminate(nil)
            }
        } else {
            alert.runModal()
            NSApplication.shared.terminate(nil)
        }
    }

}
