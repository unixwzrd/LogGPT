//
//  SafariWebExtensionHandler.swift
//  LogGPT Extension
//

import SafariServices
import ImageIO
#if os(macOS)
import AppKit
#endif
import os.log

class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {

    func beginRequest(with context: NSExtensionContext) {
        let request = context.inputItems.first as? NSExtensionItem

        let profile: UUID?
        if #available(iOS 17.0, macOS 14.0, *) {
            profile = request?.userInfo?[SFExtensionProfileKey] as? UUID
        } else {
            profile = request?.userInfo?["profile"] as? UUID
        }

        let message: Any?
        if #available(iOS 15.0, macOS 11.0, *) {
            message = request?.userInfo?[SFExtensionMessageKey]
        } else {
            message = request?.userInfo?["message"]
        }

        os_log(.default, "Received native extension message (profile: %@)", profile?.uuidString ?? "none")

        let responseMessage: [String: Any]
        if let dictionary = message as? [String: Any],
           let command = dictionary["command"] as? String {
            switch command {
            case "getPlusEntitlement":
                responseMessage = [
                    "hasPlus": PlusEntitlement.cachedValue,
                    "displayPrice": PlusEntitlement.cachedDisplayPrice ?? "",
                    "source": PlusEntitlement.buildIncludesPlus
                        ? "plus-build"
                        : entitlementSource,
                ]
            case "openContainingApp":
                #if os(macOS)
                responseMessage = ["opened": openContainingApp()]
                #else
                responseMessage = ["opened": false, "message": String(localized: "Open the LogGPT app to manage your purchase.")]
                #endif
            case "fetchThumbnail", "cancelThumbnail":
                guard PlusEntitlement.cachedValue,
                      let requestID = dictionary["id"] as? String,
                      let id = UUID(uuidString: requestID) else {
                    complete(context, with: ["ok": false, "reason": "unavailable"])
                    return
                }
                let url = dictionary["url"] as? String
                Task {
                    let response: [String: Any]
                    if command == "cancelThumbnail" {
                        await ThumbnailRequests.shared.cancel(id)
                        response = ["ok": true]
                    } else {
                        response = await ThumbnailRequests.shared.fetch(id, url: url)
                    }
                    complete(context, with: response)
                }
                return
            #if os(iOS)
            case "mobileExport":
                if (dictionary["operation"] as? String) == "save" {
                    Task.detached {
                        self.complete(context, with: self.handleMobileExport(dictionary))
                    }
                    return
                }
                responseMessage = handleMobileExport(dictionary)
            #endif
            default:
                responseMessage = ["error": "Unknown native message command"]
            }
        } else {
            responseMessage = ["error": "Invalid native message"]
        }

        complete(context, with: responseMessage)
    }

    private func complete(_ context: NSExtensionContext, with responseMessage: [String: Any]) {
        let response = NSExtensionItem()
        if #available(iOS 15.0, macOS 11.0, *) {
            response.userInfo = [SFExtensionMessageKey: responseMessage]
        } else {
            response.userInfo = ["message": responseMessage]
        }

        context.completeRequest(returningItems: [ response ], completionHandler: nil)
    }

    private var entitlementSource: String {
        #if DEBUG
        if PlusEntitlement.forceBasicForDevelopment {
            return "development-basic-override"
        }
        #endif
        if PlusEntitlement.cachedValue { return "verified-cache" }
        return "basic"
    }

    #if os(iOS)
    private func handleMobileExport(_ message: [String: Any]) -> [String: Any] {
        do {
            let store = try ExportStore()
            guard let operation = message["operation"] as? String else { throw ExportStore.Failure.invalid }
            if operation == "status" {
                guard let job = try store.pending() else {
                    if let id = try store.unfinishedCaptureID() {
                        return ["ok": true, "capturing": true, "id": id.uuidString]
                    }
                    return ["ok": true]
                }
                var response: [String: Any] = ["ok": true, "id": job.id.uuidString,
                                               "filename": job.outputURL.lastPathComponent]
                if let destination = MobileExportDestination.load(from: store) {
                    response["folder"] = destination.displayLocation
                    response["folderID"] = destination.id.uuidString
                }
                return response
            }
            if operation == "begin" {
                guard let stem = message["stem"] as? String,
                      let archive = message["archive"] as? Bool else { throw ExportStore.Failure.invalid }
                guard !archive || PlusEntitlement.cachedValue else { throw ExportStore.Failure.plusRequired }
                let id = try store.begin(stem: stem, archive: archive)
                return ["ok": true, "id": id.uuidString]
            }

            guard let jobID = message["id"] as? String,
                  let id = UUID(uuidString: jobID) else { throw ExportStore.Failure.invalid }
            switch operation {
            case "save":
                guard let job = try store.pending(), job.id == id else { throw ExportStore.Failure.interrupted }
                guard let destination = MobileExportDestination.load(from: store),
                      (message["folderID"] as? String) == destination.id.uuidString else {
                    throw ExportStore.Failure.destination
                }
                let saved = try destination.save(job, in: store)
                var response: [String: Any] = ["ok": true, "filename": saved.name, "folder": saved.location]
                response["warning"] = saved.warning
                return response
            case "append":
                guard let entry = message["entry"] as? String,
                      let offset = message["offset"] as? Int64,
                      let encoded = message["data"] as? String,
                      encoded.utf8.count <= ((ExportStore.chunkSize + 2) / 3) * 4,
                      let data = Data(base64Encoded: encoded) else { throw ExportStore.Failure.invalid }
                let length = try store.append(id, entry: entry, offset: offset, data: data)
                return ["ok": true, "offset": length]
            case "resetArtifact":
                guard let index = message["index"] as? Int else { throw ExportStore.Failure.invalid }
                try store.resetArtifact(id, index: index)
            case "finish":
                try store.finish(id)
            case "cancel":
                try store.cancel(id)
            case "discard":
                if let job = try store.pending(), job.id == id {
                    try store.discard(job)
                } else {
                    try store.cancel(id)
                }
            default:
                throw ExportStore.Failure.invalid
            }
            return ["ok": true]
        } catch let failure as ExportStore.Failure {
            return ["ok": false, "code": failure.rawValue, "message": failure.localizedDescription]
        } catch {
            let error = error as NSError
            let capacity = (error.domain == NSCocoaErrorDomain && error.code == NSFileWriteOutOfSpaceError)
                || (error.domain == NSPOSIXErrorDomain && error.code == Int(ENOSPC))
            let failure: ExportStore.Failure = capacity ? .capacity
                : (message["operation"] as? String) == "save" ? .destination : .interrupted
            return ["ok": false, "code": failure.rawValue, "message": failure.localizedDescription]
        }
    }
    #endif

    #if os(macOS)
    private func openContainingApp() -> Bool {
        var appURL = Bundle.main.bundleURL
        while appURL.pathExtension.lowercased() != "app" && appURL.pathComponents.count > 1 {
            appURL.deleteLastPathComponent()
        }
        guard appURL.pathExtension == "app" else { return false }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        NSWorkspace.shared.openApplication(at: appURL, configuration: configuration) { _, error in
            if let error {
                os_log(.error, "Unable to open containing LogGPT app: %@", error.localizedDescription)
            }
        }
        return true
    }

    func handleExtensionDeactivation() {
        os_log("Extension is being deactivated. reloading supported conversation tabs.")
        reloadConversationTabs()
    }

    func reloadConversationTabs() {
        SFSafariApplication.getAllWindows { windows in
            for window in windows {
                window.getAllTabs { tabs in
                    for tab in tabs {
                        tab.getActivePage { page in
                            page?.getPropertiesWithCompletionHandler { properties in
                                if let url = properties?.url, url.scheme == "https", let host = url.host, ["chatgpt.com", "claude.ai"].contains(host) {
                                    page?.reload()
                                    os_log("Reloaded tab with URL: %@", url.absoluteString)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    #endif
}

private actor ThumbnailRequests {
    static let shared = ThumbnailRequests()
    private static let byteLimit = 2 * 1024 * 1024
    private var active: [UUID: Task<[String: Any], Never>] = [:]

    func cancel(_ id: UUID) {
        active[id]?.cancel()
    }

    func fetch(_ id: UUID, url: String?) async -> [String: Any] {
        guard active[id] == nil, active.count < 2, let url, let validated = Self.thumbnailURL(url) else {
            return ["ok": false, "reason": "unavailable"]
        }
        let task = Task { await Self.download(validated) }
        active[id] = task
        defer { active[id] = nil }
        return await task.value
    }

    private static func thumbnailURL(_ raw: String) -> URL? {
        guard let parts = URLComponents(string: raw),
              parts.scheme?.lowercased() == "https", parts.host?.lowercased() == "images.openai.com",
              parts.user == nil, parts.password == nil, parts.port == nil || parts.port == 443,
              parts.queryItems?.contains(where: { $0.name == "purpose" && $0.value == "fullsize" }) != true else {
            return nil
        }
        return parts.url
    }

    private static func download(_ url: URL) async -> [String: Any] {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 10
        config.timeoutIntervalForResource = 10
        let session = URLSession(configuration: config, delegate: NoThumbnailRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            var request = URLRequest(url: url)
            request.httpShouldHandleCookies = false
            let (stream, response) = try await session.bytes(for: request)
            guard let status = (response as? HTTPURLResponse)?.statusCode else {
                return ["ok": false, "reason": "request_failed"]
            }
            if (300..<400).contains(status) { return ["ok": false, "reason": "redirect_blocked"] }
            guard (200..<300).contains(status) else { return ["ok": false, "reason": "http_error"] }
            guard response.expectedContentLength <= Int64(byteLimit) else {
                return ["ok": false, "reason": "size_limit"]
            }
            if let mime = response.mimeType?.lowercased(), mime == "image/svg+xml" || mime.hasPrefix("text/") {
                return ["ok": false, "reason": "invalid_image"]
            }
            var data = Data()
            if response.expectedContentLength > 0 { data.reserveCapacity(Int(response.expectedContentLength)) }
            for try await byte in stream {
                guard data.count < byteLimit else { return ["ok": false, "reason": "size_limit"] }
                data.append(byte)
            }
            try Task.checkCancellation()
            guard let mime = rasterMimeType(data) else { return ["ok": false, "reason": "invalid_image"] }
            return ["ok": true, "mimeType": mime, "data": data.base64EncodedString()]
        } catch let error as URLError where error.code == .timedOut {
            return ["ok": false, "reason": "timeout"]
        } catch {
            return ["ok": false, "reason": "request_failed"]
        }
    }

    private static func rasterMimeType(_ data: Data) -> String? {
        let types = [
            "public.png": "image/png", "public.jpeg": "image/jpeg", "com.compuserve.gif": "image/gif",
            "org.webmproject.webp": "image/webp", "public.avif": "image/avif",
        ]
        guard let image = CGImageSourceCreateWithData(data as CFData, nil),
              let type = CGImageSourceGetType(image) as String?, let mime = types[type],
              CGImageSourceGetStatus(image) == .statusComplete,
              let properties = CGImageSourceCopyPropertiesAtIndex(image, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              (1...4096).contains(width), (1...4096).contains(height),
              CGImageSourceCreateThumbnailAtIndex(image, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceThumbnailMaxPixelSize: 64,
              ] as CFDictionary) != nil else { return nil }
        return mime
    }
}

private final class NoThumbnailRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let trust = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
        completionHandler(trust ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
    }
}
