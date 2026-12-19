// ==UserScript==
// @name         LogGPT: Chat Log Export
// @version      1.3.5
// @author       unixwzrd
// @license      MIT
// ==/UserScript==

(function() {
    const { text: t, html: h, language } = globalThis.LogGPTText;
    const LOG_PREFIX = "[LogGPT]";
    const extensionState = { available: true, connected: true };
    const STORAGE_KEYS = {
        promptOnDownload: "loggpt.promptOnDownload",
        includeMediaByDefault: "loggpt.includeMediaByDefault",
        includeGenerated: "loggpt.includeGenerated",
        includeUploaded: "loggpt.includeUploaded",
        includeThumbnails: "loggpt.includeThumbnails",
        basicUpgradeNoticeDismissed: "loggpt.basicUpgradeNoticeDismissed",
    };
    const FILE_SERVICE_PREFIX = "file-service://";
    const SEDIMENT_PREFIX = "sediment://";
    const ESTUARY_FALLBACK_PREFIX = "https://chatgpt.com/backend-api/files/";
    const DESKTOP_REPLY_TIMEOUT = 15_000;
    const DESKTOP_DOWNLOAD_IDLE_TIMEOUT = 30_000;
    let activeExport = null;
    let managesPageButton = true;
    let extensionId;
    let connectionCheck;
    const MIME_EXTENSIONS = Object.freeze({
        "application/epub+zip": ".epub",
        "application/gzip": ".gz",
        "application/json": ".json",
        "application/msword": ".doc",
        "application/octet-stream": ".bin",
        "application/pdf": ".pdf",
        "application/rtf": ".rtf",
        "application/vnd.apple.keynote": ".key",
        "application/vnd.apple.numbers": ".numbers",
        "application/vnd.apple.pages": ".pages",
        "application/vnd.ms-excel": ".xls",
        "application/vnd.ms-powerpoint": ".ppt",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
        "application/x-7z-compressed": ".7z",
        "application/x-rar-compressed": ".rar",
        "application/zip": ".zip",
        "application/vnd.loggpt.archive": ".lgpt",
        "audio/aac": ".aac",
        "audio/flac": ".flac",
        "audio/m4a": ".m4a",
        "audio/mp4": ".m4a",
        "audio/mpeg": ".mp3",
        "audio/ogg": ".ogg",
        "audio/wav": ".wav",
        "audio/x-wav": ".wav",
        "image/avif": ".avif",
        "image/gif": ".gif",
        "image/heic": ".heic",
        "image/jpeg": ".jpg",
        "image/png": ".png",
        "image/svg+xml": ".svg",
        "image/tiff": ".tiff",
        "image/webp": ".webp",
        "text/csv": ".csv",
        "text/html": ".html",
        "text/markdown": ".md",
        "text/plain": ".txt",
        "text/tab-separated-values": ".tsv",
        "video/mp4": ".mp4",
        "video/quicktime": ".mov",
        "video/webm": ".webm",
    });

    function clog(...args) {
        console.log(LOG_PREFIX, ...args);
    }

    function createAbortError() {
        const error = new Error("Export cancelled.");
        error.name = "AbortError";
        return error;
    }

    function throwIfAborted(signal) {
        if (signal?.aborted) {
            throw createAbortError();
        }
    }

    function isAbortError(error) {
        return error?.name === "AbortError";
    }

    function yieldToMainThread() {
        if (typeof globalThis.setTimeout === "function") {
            return new Promise(resolve => globalThis.setTimeout(resolve, 0));
        }
        return Promise.resolve();
    }

    function getThreadId() {
        return globalThis.LogGPTSources.resolve(location)?.id || null;
    }

    function isConversationPage() {
        return Boolean(getThreadId());
    }

    function getManifest() {
        try {
            if (typeof browser !== "undefined" && browser.runtime?.getManifest) {
                return browser.runtime.getManifest();
            }
            if (typeof chrome !== "undefined" && chrome.runtime?.getManifest) {
                return chrome.runtime.getManifest();
            }
        } catch (error) {
            clog("Unable to inspect manifest", error);
        }
        return {};
    }

    function getProductConfig() {
        const manifest = getManifest();
        const name = String(manifest.name || "LogGPT");
        const isPlus = /\bplus\b/i.test(name);
        return {
            manifest,
            isPlus,
            productName: name,
            enableMediaExport: isPlus,
            settingsLabel: isPlus ? "LogGPT Plus" : "LogGPT",
        };
    }

    function getRuntime() {
        try {
            if (typeof browser !== "undefined" && browser.runtime) return browser.runtime;
            if (typeof chrome !== "undefined" && chrome.runtime) return chrome.runtime;
        } catch (error) {
            extensionState.available = false;
            clog("Extension context is no longer available", error);
        }
        return null;
    }

    async function getPlusEntitlement() {
        const config = getProductConfig();
        if (config.isPlus) return { hasPlus: true, source: "plus-build", displayPrice: null };
        const runtime = getRuntime();
        if (!runtime?.sendMessage) {
            extensionState.available = false;
            return { hasPlus: false, source: "unavailable", displayPrice: null };
        }
        try {
            const response = await runtime.sendMessage({ type: "loggpt.getPlusEntitlement" });
            return {
                hasPlus: response?.hasPlus === true,
                source: response?.source || "basic",
                displayPrice: response?.displayPrice || null,
            };
        } catch (error) {
            if (/context.*invalid|extension.*unload|message port.*closed/i.test(String(error))) {
                extensionState.available = false;
            }
            clog("Unable to verify Plus entitlement; using Basic export", error);
            return { hasPlus: false, source: "unavailable", displayPrice: null };
        }
    }

    async function hasPlusEntitlement() {
        return (await getPlusEntitlement()).hasPlus;
    }

    function getStorageArea() {
        try {
            if (typeof browser !== "undefined" && browser.storage?.local) {
                return browser.storage.local;
            }
            if (typeof chrome !== "undefined" && chrome.storage?.local) {
                return chrome.storage.local;
            }
        } catch (error) {
            clog("Extension storage unavailable, falling back to localStorage", error);
        }
        return null;
    }

    async function getStoredPreferences() {
        const defaults = {
            promptOnDownload: true,
            includeMediaByDefault: true,
            includeGenerated: true,
            includeUploaded: true,
        };
        const storage = getStorageArea();
        if (!storage) {
            return {
                promptOnDownload: window.localStorage.getItem(STORAGE_KEYS.promptOnDownload) !== "false",
                includeMediaByDefault: window.localStorage.getItem(STORAGE_KEYS.includeMediaByDefault) !== "false",
                includeGenerated: window.localStorage.getItem(STORAGE_KEYS.includeGenerated) !== "false",
                includeUploaded: window.localStorage.getItem(STORAGE_KEYS.includeUploaded) !== "false",
                includeThumbnails: true,
            };
        }

        const values = await storage.get(Object.values(STORAGE_KEYS));
        return {
            promptOnDownload: values[STORAGE_KEYS.promptOnDownload] !== false,
            includeMediaByDefault: values[STORAGE_KEYS.includeMediaByDefault] !== false,
            includeGenerated: values[STORAGE_KEYS.includeGenerated] !== false,
            includeUploaded: values[STORAGE_KEYS.includeUploaded] !== false,
            includeThumbnails: values[STORAGE_KEYS.includeThumbnails] !== false,
        };
    }

    async function setStoredPreferences(preferences) {
        const storage = getStorageArea();
        if (!storage) {
            window.localStorage.setItem(STORAGE_KEYS.promptOnDownload, String(preferences.promptOnDownload));
            window.localStorage.setItem(STORAGE_KEYS.includeMediaByDefault, String(preferences.includeMediaByDefault));
            window.localStorage.setItem(STORAGE_KEYS.includeGenerated, String(preferences.includeGenerated));
            window.localStorage.setItem(STORAGE_KEYS.includeUploaded, String(preferences.includeUploaded));
            return;
        }

        await storage.set({
            [STORAGE_KEYS.promptOnDownload]: preferences.promptOnDownload,
            [STORAGE_KEYS.includeMediaByDefault]: preferences.includeMediaByDefault,
            [STORAGE_KEYS.includeGenerated]: preferences.includeGenerated,
            [STORAGE_KEYS.includeUploaded]: preferences.includeUploaded,
            [STORAGE_KEYS.includeThumbnails]: preferences.includeThumbnails,
        });
    }

    async function getBasicUpgradeNoticeDismissed() {
        const storage = getStorageArea();
        if (!storage) {
            return window.localStorage.getItem(STORAGE_KEYS.basicUpgradeNoticeDismissed) === "true";
        }
        const values = await storage.get(STORAGE_KEYS.basicUpgradeNoticeDismissed);
        return values[STORAGE_KEYS.basicUpgradeNoticeDismissed] === true;
    }

    async function setBasicUpgradeNoticeDismissed(dismissed) {
        const storage = getStorageArea();
        if (!storage) {
            window.localStorage.setItem(STORAGE_KEYS.basicUpgradeNoticeDismissed, String(dismissed));
            return;
        }
        await storage.set({ [STORAGE_KEYS.basicUpgradeNoticeDismissed]: dismissed });
    }

    function sanitizeFilename(name) {
        return String(name || "")
            .replace(/[\/\\?%*:|"<>]/g, "-")
            .replace(/\s+/g, "_")
            .replace(/_+/g, "_")
            .replace(/^-+|-+$/g, "")
            .slice(0, 180);
    }

    function buildExportStem(threadId, conversation) {
        const origin = globalThis.LogGPTSources.origin(conversation);
        const startTimestamp = origin === "claude"
            ? Date.parse(conversation.created_at) / 1000 || 0 : Number(conversation?.create_time || 0);
        const endTimestamp = origin === "claude"
            ? Date.parse(conversation.updated_at) / 1000 || startTimestamp : Number(conversation?.update_time || startTimestamp);
        const start = startTimestamp ? new Date(startTimestamp * 1000).toISOString().slice(0, 10) : "unknown-date";
        const end = endTimestamp ? new Date(endTimestamp * 1000).toISOString().slice(0, 10) : start;
        const fallback = `${origin === "claude" ? "claude" : "chatgpt"}-convo-${threadId}`;
        const title = sanitizeFilename(conversation?.title || (origin === "claude" && conversation.name) || fallback).replace(/[-_]+/g, "-").toLowerCase();
        const stem = [start, end, title || fallback].filter(Boolean).join("-");
        return origin ? `${stem}-${origin}` : stem;
    }

    function triggerDownload(blob, downloadName) {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = downloadName;
        document.body.appendChild(anchor);
        anchor.click();
        window.setTimeout(() => {
            anchor.remove();
            URL.revokeObjectURL(url);
        }, 100);
    }

    function downloadJSON(stem, obj) {
        const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
        triggerDownload(blob, `${stem}.json`);
        clog("Downloaded conversation JSON", stem);
    }

    async function waitForExportTask(start, signal, timeout, message) {
        throwIfAborted(signal);
        let timer;
        let abort;
        try {
            const interrupted = new Promise((_, reject) => {
                timer = setTimeout(() => {
                    const error = new Error(message);
                    error.name = "TimeoutError";
                    reject(error);
                }, timeout);
                abort = () => reject(createAbortError());
                signal?.addEventListener("abort", abort, { once: true });
            });
            return await Promise.race([start(), interrupted]);
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
        }
    }

    function waitForExportReply(start, signal) {
        const mobile = globalThis.LogGPTMobileExport;
        return mobile ? mobile.waitForSafari(start, signal) : waitForExportTask(start, signal,
            DESKTOP_REPLY_TIMEOUT, t("desktop_timeout", "Safari stopped responding. Try the export again."));
    }

    async function fetchDesktopResponse(url, options) {
        const controller = new AbortController();
        try {
            const response = await waitForExportTask(() => fetch(url, { ...options, signal: controller.signal }),
                options.signal, DESKTOP_DOWNLOAD_IDLE_TIMEOUT, t("download_timeout", "The download stopped responding. Try the export again."));
            if (!response.ok) response.body?.cancel().catch(() => {});
            return response;
        } catch (error) {
            controller.abort();
            throw error;
        }
    }

    async function readDesktopResponse(response, signal, format = "blob") {
        const message = t("download_timeout", "The download stopped responding. Try the export again.");
        const read = start => waitForExportTask(start, signal, DESKTOP_DOWNLOAD_IDLE_TIMEOUT, message);
        if (!response.body) return read(() => response[format]());
        const reader = response.body.getReader();
        const chunks = [];
        try {
            while (true) {
                const { value, done } = await read(() => reader.read());
                if (done) break;
                chunks.push(value);
            }
        } finally {
            reader.cancel().catch(() => {});
            reader.releaseLock();
        }
        const blob = new Blob(chunks, { type: response.headers.get("content-type") || "" });
        return format === "json" ? JSON.parse(await blob.text()) : blob;
    }

    async function getAccessToken(signal) {
        const mobile = globalThis.LogGPTMobileExport;
        const url = "https://chatgpt.com/api/auth/session";
        const options = { credentials: "include", signal };
        const response = await (mobile ? mobile.fetchArtifact(fetch, url, options) : fetchDesktopResponse(url, options));
        if (!response.ok) {
            throw new Error("Failed to get access token");
        }
        const payload = await (mobile ? mobile.readConversationJSON(response, { bytes: 0 }, signal)
            : readDesktopResponse(response, signal, "json"));
        return payload.accessToken;
    }

    async function getConversation(source, signal, onProgress) {
        const token = await getAccessToken(signal);
        const mobile = globalThis.LogGPTMobileExport;
        const budget = { bytes: 0 };
        const conversation = await globalThis.LogGPTSources.load(source, {
            signal,
            onProgress,
            async requestJSON(path) {
                throwIfAborted(signal);
                const url = `https://chatgpt.com${path}`;
                const options = {
                    credentials: "include",
                    signal,
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                };
                const response = await (mobile ? mobile.fetchArtifact(fetch, url, options) : fetchDesktopResponse(url, options));
                if (!response.ok) throw new Error(`Failed to fetch conversation data: HTTP ${response.status}`);
                return mobile ? mobile.readConversationJSON(response, budget, signal) : readDesktopResponse(response, signal, "json");
            },
        });
        return { token, conversation };
    }

    function normalizeMediaIdentifier(value) {
        if (!value) {
            return null;
        }
        if (Array.isArray(value)) {
            for (const entry of value) {
                const normalized = normalizeMediaIdentifier(entry);
                if (normalized) {
                    return normalized;
                }
            }
            return null;
        }
        const text = String(value).trim();
        if (!text) {
            return null;
        }
        if (text.startsWith(FILE_SERVICE_PREFIX)) {
            return text.slice(FILE_SERVICE_PREFIX.length);
        }
        if (text.startsWith(SEDIMENT_PREFIX)) {
            return normalizeMediaIdentifier(text.slice(SEDIMENT_PREFIX.length));
        }
        if (text.startsWith("http://") || text.startsWith("https://")) {
            try {
                const parsed = new URL(text);
                const queryId = parsed.searchParams.get("id");
                if (queryId) {
                    return queryId;
                }
            } catch (_error) {
                return null;
            }
        }
        if (text.startsWith("file-") || text.startsWith("file_") || text.startsWith("CalpicoFile_")) {
            return text;
        }
        return null;
    }

    function inferExtension(entry) {
        const sourceValues = [
            entry.originalFilename,
            entry.detectedMimeType,
            entry.declaredMimeType,
            entry.mimeType,
            entry.sourceUrl,
        ].filter(Boolean);
        for (const value of sourceValues) {
            const text = String(value);
            const filenameMatch = text.match(/\.([a-z0-9]{1,10})(?:$|[?#])/i);
            if (filenameMatch) {
                return `.${filenameMatch[1].toLowerCase()}`;
            }
            const normalizedMime = text.toLowerCase().split(";", 1)[0].trim();
            if (MIME_EXTENSIONS[normalizedMime]) return MIME_EXTENSIONS[normalizedMime];
        }
        return "";
    }

    function contentDispositionFilename(value) {
        if (!value) return null;
        const encoded = String(value).match(/filename\*=UTF-8''([^;]+)/i);
        if (encoded) {
            try { return decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, "")); } catch (_error) {}
        }
        const plain = String(value).match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
        return plain ? String(plain[1] || plain[2]).trim() : null;
    }

    function isTrustedArtifactUrl(value) {
        try {
            const hostname = new URL(value, globalThis.location?.origin || "https://chatgpt.com").hostname.toLowerCase();
            return hostname === "chatgpt.com"
                || hostname.endsWith(".chatgpt.com")
                || hostname === "openai.com"
                || hostname.endsWith(".openai.com")
                || hostname === "oaiusercontent.com"
                || hostname.endsWith(".oaiusercontent.com");
        } catch (_error) {
            return false;
        }
    }

    function detectArtifactType(bytes, declaredMimeType) {
        const ascii = new TextDecoder("utf-8", { fatal: false }).decode(bytes).trimStart();
        const starts = (...values) => values.every((value, index) => bytes[index] === value);
        let signatureMimeType = null;
        if (starts(0x89, 0x50, 0x4e, 0x47)) signatureMimeType = "image/png";
        else if (starts(0xff, 0xd8, 0xff)) signatureMimeType = "image/jpeg";
        else if (ascii.startsWith("GIF87a") || ascii.startsWith("GIF89a")) signatureMimeType = "image/gif";
        else if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP") signatureMimeType = "image/webp";
        else if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WAVE") signatureMimeType = "audio/wav";
        else if (ascii.startsWith("%PDF-")) signatureMimeType = "application/pdf";
        else if (starts(0x50, 0x4b, 0x03, 0x04)) signatureMimeType = "application/zip";
        else if (ascii.startsWith("ID3") || starts(0xff, 0xfb) || starts(0xff, 0xf3) || starts(0xff, 0xf2)) signatureMimeType = "audio/mpeg";
        else if (ascii.startsWith("OggS")) signatureMimeType = "audio/ogg";
        else if (bytes.length >= 12 && ascii.slice(4, 8) === "ftyp") signatureMimeType = "video/mp4";
        else if (/^<\?xml[\s\S]*?<svg\b|^<svg\b/i.test(ascii)) signatureMimeType = "image/svg+xml";

        const declared = String(declaredMimeType || "").toLowerCase().split(";", 1)[0].trim() || null;
        const declaredIsSpecific = declared && declared !== "application/octet-stream";
        const detectedMimeType = declaredIsSpecific && signatureMimeType === "application/zip"
            ? declared
            : (signatureMimeType || (declaredIsSpecific ? declared : null));
        return {
            detectedMimeType: detectedMimeType || "application/octet-stream",
            extension: MIME_EXTENSIONS[detectedMimeType || "application/octet-stream"] || ".bin",
        };
    }

    function bestDeclaredMimeType(...values) {
        const normalized = values
            .filter(Boolean)
            .map(value => String(value).toLowerCase().split(";", 1)[0].trim())
            .filter(Boolean);
        return normalized.find(value => value !== "application/octet-stream") || normalized[0] || null;
    }

    function usableMediaUrl(value) {
        if (typeof value !== "string") return null;
        const text = value.trim();
        if (!text || text === "null") return null;
        if (text.startsWith(FILE_SERVICE_PREFIX)) return null;
        if (/^https?:\/\//i.test(text)) return isTrustedArtifactUrl(text) ? text : null;
        if (text.startsWith("/backend-api/")) return text;
        return null;
    }

    function iterMediaCandidates(value, callback) {
        if (!value) {
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value) {
                iterMediaCandidates(item, callback);
            }
            return;
        }
        if (typeof value !== "object") {
            return;
        }

        callback(value);
        for (const child of Object.values(value)) {
            iterMediaCandidates(child, callback);
        }
    }

    function sandboxArtifactLinks(value) {
        if (typeof value !== "string" || !value.includes("sandbox:")) return [];
        const links = [];
        const pattern = /\[([^\]]*)\]\(sandbox:([^)]+)\)/g;
        let match;
        while ((match = pattern.exec(value)) !== null) {
            let sandboxPath = match[2].trim();
            try { sandboxPath = decodeURIComponent(sandboxPath); } catch (_error) {}
            const supportedPath = sandboxPath.startsWith("/mnt/data/")
                || sandboxPath.startsWith("/workspace/scratch/");
            if (!supportedPath || sandboxPath.split("/").includes("..")) continue;
            links.push({
                sandboxPath,
                filename: sandboxPath.split("/").pop() || match[1] || "artifact",
            });
        }
        return links;
    }

    function scanConversationMedia(conversation) {
        if (globalThis.LogGPTSources?.origin(conversation) === "claude") {
            return globalThis.LogGPTSources.claudeArtifacts(conversation);
        }
        const mapping = conversation?.mapping || {};
        const byId = new Map();
        const byUrl = new Map();

        function getOrCreateEntry(seed) {
            const key = seed.canonicalId || seed.sourceUrl || `${seed.turnId || "unknown"}:${seed.messageId || "unknown"}:${seed.originalFilename || "asset"}`;
            const existing = byId.get(key) || byUrl.get(seed.sourceUrl || "");
            if (existing) {
                const previousOrigin = existing.origin;
                Object.assign(existing, Object.fromEntries(Object.entries(seed).filter(([, value]) => value !== undefined && value !== null && value !== "")));
                if (previousOrigin === "uploaded" || seed.origin === "uploaded") {
                    existing.origin = "uploaded";
                } else if (previousOrigin === "generated" || seed.origin === "generated") {
                    existing.origin = "generated";
                }
                return existing;
            }
            const next = {
                canonicalId: seed.canonicalId || null,
                assetPointer: seed.assetPointer || null,
                sourceUrl: seed.sourceUrl || null,
                originalFilename: seed.originalFilename || null,
                mimeType: seed.mimeType || null,
                declaredMimeType: seed.declaredMimeType || seed.mimeType || null,
                detectedMimeType: seed.detectedMimeType || null,
                width: seed.width || null,
                height: seed.height || null,
                size: seed.size || null,
                duration: seed.duration || null,
                inlineText: seed.inlineText || null,
                turnId: seed.turnId || null,
                messageId: seed.messageId || null,
                role: seed.role || null,
                contentType: seed.contentType || null,
                origin: seed.origin || "unclassified",
                downloadStatus: "pending",
            };
            byId.set(key, next);
            if (next.sourceUrl) {
                byUrl.set(next.sourceUrl, next);
            }
            return next;
        }

        for (const [turnId, turn] of Object.entries(mapping)) {
            const message = turn?.message;
            if (!message) {
                continue;
            }
            const role = message?.author?.role || null;
            const authorName = message?.author?.name || null;
            const contentType = message?.content?.content_type || null;
            const metadata = message?.metadata || {};
            const attachments = Array.isArray(metadata.attachments) ? metadata.attachments : [];

            for (const attachment of attachments) {
                if (!attachment || typeof attachment !== "object") {
                    continue;
                }
                if (role === "tool" && authorName === "container.open_image") {
                    continue;
                }
                getOrCreateEntry({
                    canonicalId: normalizeMediaIdentifier(attachment.id || attachment.file_id),
                    assetPointer: attachment.asset_pointer || null,
                    sourceUrl: usableMediaUrl(attachment.url || attachment.download_url || attachment.content_url),
                    originalFilename: attachment.name || attachment.filename || null,
                    mimeType: attachment.mime_type || attachment.mimeType || null,
                    width: attachment.width || null,
                    height: attachment.height || null,
                    size: attachment.size || null,
                    duration: attachment.duration || attachment.duration_seconds || null,
                    turnId,
                    messageId: message.id || null,
                    role,
                    contentType,
                    origin: role === "user" ? "uploaded" : "generated",
                });
            }

            for (const part of message.content?.parts || []) {
                if (!part || typeof part !== "object" || part.content_type !== "image_asset_pointer") {
                    continue;
                }
                const canonicalId = normalizeMediaIdentifier(part.asset_pointer || part.image_url || part.url);
                const sourceUrl = usableMediaUrl(part.image_url || part.url);
                if (!canonicalId && !sourceUrl) {
                    continue;
                }
                getOrCreateEntry({
                    canonicalId,
                    assetPointer: part.asset_pointer || null,
                    sourceUrl,
                    originalFilename: part.filename
                        || part.name
                        || (role === "user" ? null : metadata.image_gen_title || "generated-image"),
                    mimeType: part.mime_type || part.mimeType || null,
                    width: part.width || null,
                    height: part.height || null,
                    size: part.size_bytes || part.size || null,
                    turnId,
                    messageId: message.id || null,
                    role,
                    contentType: part.content_type,
                    origin: role === "user" ? "uploaded" : "generated",
                });
            }

            for (const reference of metadata.content_references || []) {
                if (reference?.type !== "file" || !reference.id) continue;
                getOrCreateEntry({
                    canonicalId: normalizeMediaIdentifier(reference.id),
                    originalFilename: reference.name || null,
                    turnId,
                    messageId: message.id || null,
                    role,
                    contentType,
                    origin: reference.source === "my_files" ? "uploaded" : "unclassified",
                });
            }

            const textValues = [];
            if (typeof message.content?.text === "string") textValues.push(message.content.text);
            for (const part of message.content?.parts || []) {
                if (typeof part === "string") textValues.push(part);
                else if (typeof part?.text === "string") textValues.push(part.text);
            }
            for (const textValue of textValues) {
                for (const link of sandboxArtifactLinks(textValue)) {
                    const conversationId = conversation?.conversation_id;
                    if (!conversationId) continue;
                    getOrCreateEntry({
                        sourceUrl: `/backend-api/conversation/${encodeURIComponent(conversationId)}/interpreter/download?message_id=${encodeURIComponent(message.id || "")}&sandbox_path=${encodeURIComponent(link.sandboxPath)}`,
                        originalFilename: link.filename,
                        turnId,
                        messageId: message.id || null,
                        role,
                        contentType,
                        origin: role === "user" ? "uploaded" : "generated",
                    });
                }
            }

            iterMediaCandidates(message, candidate => {
                const rawSourceUrl = candidate.url || candidate.content_url || candidate.download_url || candidate.image_url || candidate.thumbnail_url || null;
                const sourceUrl = usableMediaUrl(rawSourceUrl);
                const hasArtifactPointer = Boolean(
                    candidate.file_id
                    || candidate.asset_pointer
                    || candidate.audio_asset_pointer
                    || candidate.image_asset_pointer
                    || candidate.video_asset_pointer
                    || candidate.canvas_asset_pointer
                );
                const sourceLooksLikeArtifact = sourceUrl && /\/backend-api\/(?:estuary\/content|files\/file[-_])/i.test(sourceUrl);
                if (!hasArtifactPointer && !sourceLooksLikeArtifact) {
                    return;
                }
                const canonicalId = normalizeMediaIdentifier(
                    candidate.file_id ||
                    candidate.asset_pointer ||
                    candidate.audio_asset_pointer ||
                    rawSourceUrl
                );
                if (!canonicalId && !sourceUrl) {
                    return;
                }
                getOrCreateEntry({
                    canonicalId,
                    assetPointer: candidate.asset_pointer || candidate.audio_asset_pointer || null,
                    sourceUrl,
                    originalFilename: candidate.filename || candidate.name || candidate.title || null,
                    mimeType: candidate.mime_type || candidate.mimeType || null,
                    width: candidate.width || null,
                    height: candidate.height || null,
                    size: candidate.size || null,
                    duration: candidate.duration || candidate.duration_seconds || null,
                    turnId,
                    messageId: message.id || null,
                    role,
                    contentType,
                    origin: role === "user"
                        ? "uploaded"
                        : (/dalle|imagegen|ada|execution_output|tool/i.test(`${contentType} ${JSON.stringify(candidate)}`) ? "generated" : "unclassified"),
                });
            });

            if (contentType === "tether_quote" && message.content?.text) {
                const rawSourceUrl = message.content.url || null;
                getOrCreateEntry({
                    canonicalId: normalizeMediaIdentifier(rawSourceUrl),
                    sourceUrl: usableMediaUrl(rawSourceUrl),
                    originalFilename: message.content.title || message.content.domain || null,
                    mimeType: "text/markdown",
                    inlineText: message.content.text,
                    turnId,
                    messageId: message.id || null,
                    role,
                    contentType,
                    origin: "unclassified",
                });
            }
        }

        return Array.from(byId.values()).map(entry => {
            const extension = inferExtension(entry);
            const cleanName = sanitizeFilename(entry.originalFilename || entry.canonicalId || "attachment");
            return {
                ...entry,
                savedFilename: cleanName.toLowerCase().endsWith(extension) ? cleanName : `${cleanName}${extension}`,
            };
        });
    }

    function getArtifactCounts(mediaEntries) {
        const uploaded = mediaEntries.filter(entry => entry.origin === "uploaded").length;
        return {
            total: mediaEntries.length,
            generated: mediaEntries.length - uploaded,
            uploaded,
        };
    }

    async function fetchClaudeFile(entry, signal, writer) {
        // No ChatGPT file lookup, cross-origin redirects or bearer tokens for Claude.
        const failed = failureReason => ({ ...entry, downloadStatus: "failed", failureReason, blob: null });
        if (!entry.claudeURL) return failed("No Claude file content available");
        const mobile = writer ? globalThis.LogGPTMobileExport : null;
        let body;
        try {
            const options = {
                mode: "same-origin", credentials: "same-origin", redirect: "error", signal,
            };
            const response = mobile ? await mobile.fetchArtifact(fetch, entry.claudeURL, options)
                : await fetchDesktopResponse(entry.claudeURL, options);
            const type = response.headers.get("content-type") || "";
            if (!response.ok || (!response.headers.get("content-disposition") && /^(text\/html|application\/json)\b/i.test(type))) {
                response.body?.cancel().catch(() => {});
                if (!response.ok) return failed("HTTP " + response.status);
                return failed("Expected a Claude file, not a web page or status response");
            }
            const blob = mobile ? null : await readDesktopResponse(response, signal);
            if (mobile) {
                body = await mobile.openBody(response.body, false, signal);
                await body.copy(writer.write);
                if (!writer.size()) await writer.write(new Uint8Array());
            }
            const size = blob?.size ?? writer.size();
            if (Number.isSafeInteger(entry.expectedSize) && size !== entry.expectedSize) {
                await writer?.reset();
                return failed("Claude file size mismatch");
            }
            const declaredMimeType = bestDeclaredMimeType(entry.mimeType, blob?.type || type);
            const head = body?.head ?? new Uint8Array(await blob.slice(0, 4096).arrayBuffer());
            const { detectedMimeType } = detectArtifactType(head, declaredMimeType);
            return {
                ...entry, blob, size, declaredMimeType, detectedMimeType,
                downloadStatus: "downloaded", savedFilename: entry.originalFilename,
            };
        } catch (error) {
            if (isAbortError(error) || signal?.aborted) throw createAbortError();
            if (mobile && error instanceof mobile.ExportError) throw error;
            await writer?.reset();
            return failed("The Claude file download did not complete.");
        } finally {
            await body?.close();
        }
    }

    async function fetchMediaEntry(entry, token, signal, writer) {
        throwIfAborted(signal);
        if (typeof entry.inlineText === "string") {
            const blob = new Blob([entry.inlineText], { type: entry.mimeType || "text/plain" });
            if (writer) {
                const body = await globalThis.LogGPTMobileExport.openBody(blob.stream(), false, signal);
                await body.copy(writer.write);
                if (!blob.size) await writer.write(new Uint8Array());
            }
            const cleanName = sanitizeFilename(entry.originalFilename || entry.canonicalId || "referenced-content");
            const extension = inferExtension(entry) || ".txt";
            return {
                ...entry,
                savedFilename: cleanName.toLowerCase().endsWith(extension) ? cleanName : `${cleanName}${extension}`,
                size: blob.size,
                downloadStatus: "downloaded",
                blob: writer ? null : blob,
            };
        }

        if (entry.provider === "claude") return fetchClaudeFile(entry, signal, writer);

        const urls = [];
        if (entry.sourceUrl && isTrustedArtifactUrl(entry.sourceUrl)) {
            urls.push(entry.sourceUrl);
        }
        if (entry.canonicalId && !entry.canonicalId.startsWith("CalpicoFile_")) {
            urls.push(`${ESTUARY_FALLBACK_PREFIX}${entry.canonicalId}/download`);
        }

        let lastError = "No media URL available";
        const request = writer
            ? (url, options) => globalThis.LogGPTMobileExport.fetchArtifact(fetch, url, options)
            : fetchDesktopResponse;
        for (const url of urls) {
            let body;
            try {
                const resolvedUrl = new URL(url, globalThis.location?.origin || "https://chatgpt.com");
                const isChatGPTOrigin = resolvedUrl.hostname === "chatgpt.com"
                    || resolvedUrl.hostname.endsWith(".chatgpt.com");
                let response = await request(url, {
                    credentials: isChatGPTOrigin ? "include" : "omit",
                    headers: isChatGPTOrigin ? { Authorization: `Bearer ${token}` } : {},
                    signal,
                });
                if (!response.ok) {
                    lastError = `HTTP ${response.status} for ${sanitizedSourceUrl(url)}`;
                    continue;
                }
                let descriptor = null;
                let blob = null;
                const responseType = response.headers?.get?.("content-type") || "";
                if (writer) {
                    body = await globalThis.LogGPTMobileExport.openBody(
                        response.body, responseType.includes("application/json"), signal
                    );
                    descriptor = body.descriptor;
                } else if (responseType.includes("application/json")) {
                    blob = await readDesktopResponse(response, signal);
                    try {
                        descriptor = JSON.parse(await blob.text());
                    } catch (_error) {
                        descriptor = null;
                    }
                }
                if (descriptor?.download_url) {
                    await body?.close();
                    body = null;
                    blob = null;
                    const downloadUrl = descriptor.download_url;
                    const downloadHost = new URL(downloadUrl).hostname;
                    const downloadIsChatGPT = downloadHost === "chatgpt.com" || downloadHost.endsWith(".chatgpt.com");
                    response = await request(downloadUrl, {
                        credentials: downloadIsChatGPT ? "include" : "omit",
                        headers: downloadIsChatGPT ? { Authorization: `Bearer ${token}` } : {},
                        signal,
                    });
                    if (!response.ok) {
                        lastError = `HTTP ${response.status} for ${sanitizedSourceUrl(downloadUrl)}`;
                        continue;
                    }
                }
                const finalContentDisposition = response.headers?.get?.("content-disposition") || "";
                const finalContentType = response.headers?.get?.("content-type") || "";
                if (writer && !body) {
                    body = await globalThis.LogGPTMobileExport.openBody(response.body, false, signal);
                }
                if (!writer && !blob) blob = await readDesktopResponse(response, signal);
                const head = body?.head ?? new Uint8Array(await blob.slice(0, 4096).arrayBuffer());
                const declaredMimeType = bestDeclaredMimeType(
                    finalContentType,
                    blob?.type,
                    descriptor?.mime_type,
                    entry.declaredMimeType,
                    entry.mimeType
                );
                const typeInfo = detectArtifactType(head, declaredMimeType);
                const responseName = contentDispositionFilename(finalContentDisposition);
                const descriptorName = descriptor?.file_name ? String(descriptor.file_name).split("/").pop() : null;
                const preferredName = responseName || descriptorName || entry.originalFilename || entry.canonicalId || "attachment";
                const extension = inferExtension({
                    originalFilename: preferredName,
                    detectedMimeType: typeInfo.detectedMimeType,
                    declaredMimeType,
                    sourceUrl: descriptor?.download_url || url,
                }) || typeInfo.extension || ".bin";
                const cleanName = sanitizeFilename(preferredName);
                if (body) {
                    await body.copy(writer.write);
                    if (!writer.size()) await writer.write(new Uint8Array());
                }
                return {
                    ...entry,
                    sourceUrl: descriptor?.download_url || entry.sourceUrl || url,
                    originalFilename: entry.originalFilename || descriptorName || responseName,
                    savedFilename: cleanName.toLowerCase().endsWith(extension) ? cleanName : `${cleanName}${extension}`,
                    mimeType: typeInfo.detectedMimeType,
                    declaredMimeType,
                    detectedMimeType: typeInfo.detectedMimeType,
                    size: blob?.size ?? writer.size(),
                    width: entry.width || descriptor?.metadata?.ace?.image_width || descriptor?.width || null,
                    height: entry.height || descriptor?.metadata?.ace?.image_height || descriptor?.height || null,
                    duration: entry.duration || descriptor?.duration || descriptor?.metadata?.duration || null,
                    downloadStatus: "downloaded",
                    blob,
                };
            } catch (error) {
                if (isAbortError(error) || signal?.aborted) {
                    throw createAbortError();
                }
                if (writer) {
                    if (error instanceof globalThis.LogGPTMobileExport.ExportError) throw error;
                    await writer.reset();
                    lastError = error.name === "TimeoutError" ? "The attachment download stopped responding."
                        : "The artifact transfer did not complete.";
                } else {
                    lastError = String(error);
                }
            } finally {
                await body?.close();
            }
        }

        return {
            ...entry,
            downloadStatus: "failed",
            failureReason: lastError,
            blob: null,
        };
    }

    function sanitizedSourceUrl(value) {
        if (!value) return null;
        try {
            const parsed = new URL(value);
            return `${parsed.origin}${parsed.pathname}`;
        } catch (_error) {
            return String(value).split("?")[0];
        }
    }

    async function sha256Hex(data) {
        const digest = await crypto.subtle.digest("SHA-256", data);
        return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    }

    function textToUint8Array(text) {
        return new TextEncoder().encode(text);
    }

    async function crc32(data, signal) {
        const table = crc32.table || (crc32.table = (() => {
            const next = new Uint32Array(256);
            for (let index = 0; index < 256; index += 1) {
                let value = index;
                for (let shift = 0; shift < 8; shift += 1) {
                    value = (value & 1) ? (0xEDB88320 ^ (value >>> 1)) : (value >>> 1);
                }
                next[index] = value >>> 0;
            }
            return next;
        })());

        let crc = 0xFFFFFFFF;
        const chunkSize = 1024 * 1024;
        for (let index = 0; index < data.length; index += 1) {
            crc = table[(crc ^ data[index]) & 0xFF] ^ (crc >>> 8);
            if (index > 0 && index % chunkSize === 0) {
                throwIfAborted(signal);
                await yieldToMainThread();
            }
        }
        throwIfAborted(signal);
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    function dosDateParts(date) {
        const value = date instanceof Date ? date : new Date();
        const year = Math.max(1980, value.getFullYear());
        const month = value.getMonth() + 1;
        const day = value.getDate();
        const hours = value.getHours();
        const minutes = value.getMinutes();
        const seconds = Math.floor(value.getSeconds() / 2);
        return {
            time: (hours << 11) | (minutes << 5) | seconds,
            date: ((year - 1980) << 9) | (month << 5) | day,
        };
    }

    function createHeader(length) {
        return new Uint8Array(length);
    }

    function setUint16(view, offset, value) {
        view.setUint16(offset, value, true);
    }

    function setUint32(view, offset, value) {
        view.setUint32(offset, value >>> 0, true);
    }

    async function buildZipBlob(files, { signal, onProgress } = {}) {
        const locals = [];
        const centrals = [];
        let offset = 0;
        let centralSize = 0;

        for (let index = 0; index < files.length; index += 1) {
            throwIfAborted(signal);
            const file = files[index];
            const data = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);
            const nameBytes = textToUint8Array(file.path);
            const { time, date } = dosDateParts(file.modifiedAt);
            const checksum = await crc32(data, signal);

            const local = createHeader(30 + nameBytes.length);
            const localView = new DataView(local.buffer);
            setUint32(localView, 0, 0x04034B50);
            setUint16(localView, 4, 20);
            setUint16(localView, 6, 0);
            setUint16(localView, 8, 0);
            setUint16(localView, 10, time);
            setUint16(localView, 12, date);
            setUint32(localView, 14, checksum);
            setUint32(localView, 18, data.length);
            setUint32(localView, 22, data.length);
            setUint16(localView, 26, nameBytes.length);
            setUint16(localView, 28, 0);
            local.set(nameBytes, 30);
            locals.push(local, data);

            const central = createHeader(46 + nameBytes.length);
            const centralView = new DataView(central.buffer);
            setUint32(centralView, 0, 0x02014B50);
            setUint16(centralView, 4, 20);
            setUint16(centralView, 6, 20);
            setUint16(centralView, 8, 0);
            setUint16(centralView, 10, 0);
            setUint16(centralView, 12, time);
            setUint16(centralView, 14, date);
            setUint32(centralView, 16, checksum);
            setUint32(centralView, 20, data.length);
            setUint32(centralView, 24, data.length);
            setUint16(centralView, 28, nameBytes.length);
            setUint16(centralView, 30, 0);
            setUint16(centralView, 32, 0);
            setUint16(centralView, 34, 0);
            setUint16(centralView, 36, 0);
            setUint32(centralView, 38, 0);
            setUint32(centralView, 42, offset);
            central.set(nameBytes, 46);
            centrals.push(central);

            offset += local.length + data.length;
            centralSize += central.length;
            onProgress?.({ phase: "packaging", completed: index + 1, total: files.length, filename: file.path });
            await yieldToMainThread();
        }

        const end = createHeader(22);
        const endView = new DataView(end.buffer);
        setUint32(endView, 0, 0x06054B50);
        setUint16(endView, 4, 0);
        setUint16(endView, 6, 0);
        setUint16(endView, 8, files.length);
        setUint16(endView, 10, files.length);
        setUint32(endView, 12, centralSize);
        setUint32(endView, 16, offset);
        setUint16(endView, 20, 0);

        return new Blob([...locals, ...centrals, end], { type: "application/zip" });
    }

    function webURL(value) {
        if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\s\\]/u.test(value)) return null;
        try {
            const url = new URL(value);
            return url.username || url.password ? null : url;
        } catch (_error) {
            return null;
        }
    }

    function imageProxyPurpose(value) {
        const url = webURL(value);
        if (url?.origin !== "https://images.openai.com" || !url.pathname.startsWith("/static-rsc-")) return null;
        const purposes = url.searchParams.getAll("purpose").filter(Boolean);
        return purposes.length === 1 ? purposes[0] : null;
    }

    function thumbnailURL(value) {
        const url = webURL(value);
        return url?.origin === "https://images.openai.com" && !url.searchParams.getAll("purpose").includes("fullsize")
            ? url : null;
    }

    function hasOneAsyncImageMarker(content) {
        const parts = Array.isArray(content?.parts) ? content.parts : [];
        let marker;
        for (const text of [content?.text, ...parts]) {
            if (typeof text !== "string" || !text.includes("<AsyncImageGroup")) continue;
            let fence = null;
            let prose = [];
            const collect = () => {
                const outsideInlineCode = prose.join("\n").replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, "");
                prose = [];
                for (const match of outsideInlineCode.matchAll(/<AsyncImageGroup\b[^<>\n]{1,4096}\/>/g)) {
                    if (marker) return false;
                    marker = match[0];
                }
                return true;
            };
            for (const line of text.split(/\r?\n/)) {
                const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
                if (fence) {
                    if (delimiter?.[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) {
                        fence = null;
                    }
                } else if (delimiter || /^(?: {4}|\t)/.test(line)) {
                    if (!collect()) return false;
                    if (delimiter) fence = delimiter[1];
                } else {
                    prose.push(line);
                }
            }
            if (!collect()) return false;
        }
        if (!marker) return false;
        const query = /\bquery=\{(\[[^\n]{1,4096}?\])\}/.exec(marker);
        if (!query) return false;
        try {
            const values = JSON.parse(query[1]);
            return Array.isArray(values) && values.length > 0 && values.every(value => typeof value === "string");
        } catch (_error) {
            return false;
        }
    }

    function scanWebThumbnails(conversation) {
        const thumbnails = new Map();
        for (const [turnId, turn] of Object.entries(conversation?.mapping || {})) {
            const message = turn?.message;
            const references = message?.metadata?.content_references;
            if (!Array.isArray(references)) continue;
            let position = 0;
            const record = url => {
                const imagePosition = position++;
                if (typeof url !== "string" || !url) return;
                if (!thumbnails.has(url)) thumbnails.set(url, []);
                thumbnails.get(url).push({ turn_id: message.id || turnId, image_position: imagePosition });
            };
            for (const reference of references) {
                if (reference?.type !== "image_group" || reference.invalid || !Array.isArray(reference.images)) continue;
                for (const image of reference.images) record(image?.image_result?.thumbnail_url);
            }
            if (!hasOneAsyncImageMarker(message.content)) continue;
            const candidates = [];
            for (const reference of references) {
                if (reference?.type !== "hidden" || !Array.isArray(reference.safe_urls)) continue;
                const urls = reference.safe_urls;
                const triples = [];
                for (let index = 0; index + 2 < urls.length; index += 1) {
                    const source = webURL(urls[index]);
                    if (source && source.hostname !== "images.openai.com"
                        && imageProxyPurpose(urls[index + 1]) === "fullsize"
                        && imageProxyPurpose(urls[index + 2]) === "inline") {
                        triples.push(urls[index + 2]);
                    }
                }
                if (triples.length) candidates.push(triples);
            }
            if (candidates.length === 1) candidates[0].forEach(record);
        }
        return thumbnails;
    }

    const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;
    const THUMBNAIL_ARCHIVE_BYTES = 32 * 1024 * 1024;
    const THUMBNAIL_MAX_REQUESTS = 100;
    const THUMBNAIL_FORMATS = {
        "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif",
        "image/webp": "webp", "image/avif": "avif",
    };

    async function fetchWebThumbnail(url, signal) {
        throwIfAborted(signal);
        const runtime = getRuntime();
        if (!runtime?.sendMessage) return { failure: "unavailable" };
        const id = crypto.randomUUID();
        let abort;
        const interruption = new Promise((_, reject) => {
            abort = () => {
                runtime.sendMessage({ type: "loggpt.cancelThumbnail", id }).catch(() => {});
                reject(createAbortError());
            };
            signal?.addEventListener("abort", abort, { once: true });
        });
        try {
            const pending = runtime.sendMessage({ type: "loggpt.fetchThumbnail", id, url: url.href });
            const reply = await waitForExportReply(() => Promise.race([pending, interruption]), signal);
            if (reply?.ok !== true) {
                const failures = ["http_error", "timeout", "size_limit", "invalid_image", "redirect_blocked", "unavailable"];
                return { failure: failures.includes(reply?.reason) ? reply.reason : "request_failed" };
            }
            const extension = Object.hasOwn(THUMBNAIL_FORMATS, reply.mimeType) && THUMBNAIL_FORMATS[reply.mimeType];
            if (!extension || typeof reply.data !== "string" || reply.data.length > Math.ceil(THUMBNAIL_MAX_BYTES / 3) * 4) {
                return { failure: "invalid_image" };
            }
            const decoded = atob(reply.data);
            if (decoded.length > THUMBNAIL_MAX_BYTES) return { failure: "size_limit" };
            if (decoded.length === 0) return { failure: "invalid_image" };
            const bytes = new Uint8Array(decoded.length);
            for (let offset = 0; offset < bytes.length; offset += 1) bytes[offset] = decoded.charCodeAt(offset);
            return { bytes, extension, mimeType: reply.mimeType };
        } catch (error) {
            throwIfAborted(signal);
            if (error?.name === "TimeoutError") {
                runtime.sendMessage({ type: "loggpt.cancelThumbnail", id }).catch(() => {});
                return { failure: "timeout" };
            }
            return { failure: "request_failed" };
        } finally {
            signal?.removeEventListener("abort", abort);
        }
    }

    async function collectWebThumbnails(stem, thumbnails, artifactCount, downloaded, { signal, onProgress, writerForArtifact }) {
        const cachedImages = [];
        const savedPaths = new Set();
        let savedBytes = 0;
        let requests = 0;
        let successful = 0;
        let batch = [];
        const progress = () => onProgress?.({
            phase: "thumbnails", completed: cachedImages.length, total: thumbnails.size,
            successful, failed: cachedImages.length - successful,
        });
        progress();

        const finishBatch = async () => {
            for (const { original, occurrences, result } of await Promise.all(batch)) {
                throwIfAborted(signal);
                const item = {
                    thumbnail_url_sha256: await sha256Hex(textToUint8Array(original)),
                    occurrences,
                    download_status: "not_captured",
                    failure_reason: result.failure || null,
                };
                if (result.bytes) {
                    const hash = await sha256Hex(result.bytes);
                    const path = `${stem}/artifacts/cached-images/${hash}.${result.extension}`;
                    const alreadySaved = savedPaths.has(path);
                    if (!alreadySaved && savedBytes + result.bytes.length > THUMBNAIL_ARCHIVE_BYTES) {
                        item.failure_reason = "archive_size_limit";
                    } else {
                        if (!alreadySaved) {
                            throwIfAborted(signal);
                            if (writerForArtifact) {
                                await writerForArtifact(artifactCount + cachedImages.length).write(result.bytes);
                            } else {
                                downloaded.push({ path, data: result.bytes, modifiedAt: new Date() });
                            }
                            savedPaths.add(path);
                            savedBytes += result.bytes.length;
                        }
                        Object.assign(item, {
                            download_status: "downloaded", relative_path: path, mime_type: result.mimeType,
                            size: result.bytes.length, sha256: hash,
                        });
                        successful += 1;
                    }
                }
                cachedImages.push(item);
                progress();
            }
            batch = [];
        };
        for (const [original, occurrences] of thumbnails) {
            throwIfAborted(signal);
            const url = thumbnailURL(original);
            let pending;
            if (!url) pending = { failure: "unsupported_url" };
            else if (requests >= THUMBNAIL_MAX_REQUESTS) pending = { failure: "url_limit" };
            else {
                requests += 1;
                pending = fetchWebThumbnail(url, signal);
            }
            batch.push(Promise.resolve(pending).then(result => ({ original, occurrences, result })));
            if (batch.length === 2) await finishBatch();
        }
        await finishBatch();
        throwIfAborted(signal);
        return cachedImages;
    }

    async function collectArchiveEntries(stem, conversation, mediaEntries, token, preferences,
        { signal, onProgress, writerForArtifact, thumbnails } = {}) {
        const downloaded = [];
        const manifestItems = [];
        const usedNames = new Set();
        const selectedEntries = mediaEntries.filter(entry => entry.origin === "uploaded"
            ? preferences.includeUploaded
            : preferences.includeGenerated);
        let completed = 0;
        let successful = 0;
        let failed = 0;

        onProgress?.({ phase: "artifacts", completed, total: selectedEntries.length, successful, failed });

        for (const entry of mediaEntries) {
            throwIfAborted(signal);
            const selected = entry.origin === "uploaded"
                ? preferences.includeUploaded
                : preferences.includeGenerated;
            if (!selected) {
                manifestItems.push({
                    canonical_id: entry.canonicalId,
                    origin: entry.origin,
                    download_status: "skipped_by_user",
                });
                continue;
            }
            onProgress?.({
                phase: "artifacts", completed, total: selectedEntries.length, successful, failed,
                filename: entry.originalFilename || `Attachment ${completed + 1}`,
            });
            const result = await fetchMediaEntry(entry, token, signal, writerForArtifact?.(manifestItems.length));
            let savedFilename = sanitizeFilename(
                result.savedFilename
                || `${result.canonicalId || result.originalFilename || "attachment"}${inferExtension(result)}`
            );
            const extension = inferExtension(result) || (result.downloadStatus === "downloaded" ? ".bin" : "");
            const baseName = extension && savedFilename.endsWith(extension) ? savedFilename.slice(0, -extension.length) : savedFilename;
            let suffix = 2;
            while (usedNames.has(`${result.origin}/${savedFilename}`)) {
                savedFilename = `${baseName}-${suffix}${extension}`;
                suffix += 1;
            }
            usedNames.add(`${result.origin}/${savedFilename}`);
            const category = ["generated", "uploaded"].includes(result.origin) ? result.origin : "derived";
            const relativePath = `${stem}/artifacts/${category}/${savedFilename}`;
            let { downloadStatus, failureReason } = result;
            let bytes = null;
            let hash = null;
            if (downloadStatus === "downloaded" && result.blob) {
                // A Blob can survive MIME sniffing but fail when its full data is read for the ZIP.
                try {
                    const data = await waitForExportTask(() => result.blob.arrayBuffer(), signal,
                        DESKTOP_DOWNLOAD_IDLE_TIMEOUT, "Reading artifact data timed out.");
                    bytes = new Uint8Array(data);
                } catch (error) {
                    throwIfAborted(signal);
                    if (isAbortError(error)) throw error;
                    downloadStatus = "failed";
                    failureReason = error?.name === "TimeoutError" ? "Reading artifact data timed out."
                        : error?.name === "NotReadableError" ? "Could not read artifact data (NotReadableError)."
                        : "Could not read artifact data.";
                }
            }
            if (bytes) {
                throwIfAborted(signal);
                hash = await sha256Hex(bytes);
                throwIfAborted(signal);
            }
            manifestItems.push({
                canonical_id: result.canonicalId,
                asset_pointer: result.assetPointer,
                source_url: sanitizedSourceUrl(result.sourceUrl),
                original_filename: result.originalFilename,
                saved_filename: savedFilename,
                relative_path: downloadStatus === "downloaded" ? relativePath : null,
                origin: category,
                declared_mime_type: result.declaredMimeType || null,
                detected_mime_type: result.detectedMimeType || result.mimeType || null,
                mime_type: result.detectedMimeType || result.mimeType || null,
                width: result.width,
                height: result.height,
                duration: result.duration,
                size: downloadStatus === "downloaded" ? result.size : null,
                turn_id: result.turnId,
                message_id: result.messageId,
                role: result.role,
                content_type: result.contentType,
                download_status: downloadStatus,
                failure_reason: failureReason || null,
                sha256: hash,
            });
            if (bytes) {
                downloaded.push({
                    path: relativePath,
                    data: bytes,
                    modifiedAt: new Date(),
                });
            }
            completed += 1;
            if (downloadStatus === "downloaded") successful += 1;
            else failed += 1;
            onProgress?.({
                phase: "artifacts",
                completed,
                total: selectedEntries.length,
                successful,
                failed,
                filename: savedFilename,
            });
            await yieldToMainThread();
        }

        const claude = globalThis.LogGPTSources?.origin(conversation) === "claude";
        const manifest = {
            product: getProductConfig().productName,
            source_file: `${stem}.json`,
            conversation_title: (claude ? conversation.name : conversation?.title) || null,
            conversation_id: (claude ? conversation.uuid : conversation?.conversation_id) || null,
            exported_at: new Date().toISOString(),
            format_version: 2,
            selection: {
                generated_content: preferences.includeGenerated,
                uploaded_content: preferences.includeUploaded,
            },
            category_descriptions: {
                generated: claude ? "Content created by Claude or one of its tools." : "Content created by ChatGPT or one of its tools.",
                uploaded: "Content attached to the conversation by the user.",
                derived: "Supporting text or representations embedded in the conversation record.",
            },
            item_count: manifestItems.length,
            artifacts: manifestItems,
        };

        if (preferences.includeThumbnails === true) {
            manifest.cached_images = await collectWebThumbnails(stem,
                thumbnails ?? scanWebThumbnails(globalThis.LogGPTSources.mediaConversation(conversation)),
                manifestItems.length, downloaded, { signal, onProgress, writerForArtifact });
        }
        return { manifest, downloaded };
    }

    async function buildArchiveZipBlob(stem, conversation, mediaEntries, token, preferences, options = {}) {
        const { manifest, downloaded } = await collectArchiveEntries(stem, conversation, mediaEntries, token, preferences, options);
        const zipFiles = [
            {
                path: `${stem}.json`,
                data: textToUint8Array(JSON.stringify(conversation, null, 2)),
                modifiedAt: new Date(),
            },
            {
                path: `${stem}/artifact-manifest.json`,
                data: textToUint8Array(JSON.stringify(manifest, null, 2)),
                modifiedAt: new Date(),
            },
            ...downloaded,
        ];
        const archive = await buildZipBlob(zipFiles, options);
        return new Blob([archive], { type: "application/vnd.loggpt.archive" });
    }

    function setButtonBusy(button, busy) {
        if (!button) {
            return;
        }
        button.disabled = busy;
        button.style.opacity = busy ? "0.6" : "1";
        button.style.pointerEvents = busy ? "none" : "auto";
    }

    function removeExistingDialog() {
        document.getElementById("loggpt-export-dialog-backdrop")?.remove();
    }

    function focusMobileSaveDialog() {
        const panel = document.getElementById("loggpt-files-title")?.parentElement;
        panel?.focus({ preventScroll: true });
        return Boolean(panel);
    }

    function exportIsInProgress() {
        return Boolean(activeExport || (
            document.getElementById("loggpt-export-dialog-backdrop")
            && !document.getElementById("loggpt-files-title")
        ));
    }

    function showMobileSaveDialog(pending = false, initialState) {
        removeExistingDialog();
        const backdrop = document.createElement("div");
        backdrop.id = "loggpt-export-dialog-backdrop";
        backdrop.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.45);display:grid;place-items:center;z-index:2147483647";
        const panel = document.createElement("div");
        panel.lang = language();
        panel.setAttribute("role", "dialog");
        panel.setAttribute("aria-modal", "true");
        panel.setAttribute("aria-labelledby", "loggpt-files-title");
        panel.tabIndex = -1;
        panel.style.cssText = "box-sizing:border-box;width:min(640px,calc(100vw - 32px));max-height:calc(100dvh - 24px);overflow:auto;padding:20px;border-radius:16px;background:#fff;color:#111;font:15px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 20px 80px rgba(0,0,0,.25)";
        panel.innerHTML = `
            <div id="loggpt-files-title" style="font-size:18px;font-weight:700;">${pending ? h("export_pending", "An export is already pending") : h("export_ready", "Export ready")}</div>
            <p id="loggpt-files-name" style="margin:8px 0 0;font-weight:600;overflow-wrap:anywhere;" hidden></p>
            <p id="loggpt-files-location" style="margin:2px 0 0;color:#444;overflow-wrap:anywhere;"></p>
            <p id="loggpt-files-message" role="status" style="min-height:1.5em;margin:4px 0 12px;color:#555;"></p>
            <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
                <button type="button" id="loggpt-files-default" style="margin-right:auto;padding:8px 0;border:0;background:transparent;color:#444;text-decoration:underline;font-size:13px;" hidden>${h("set_default_folder", "Set Default Folder")}</button>
                <button type="button" id="loggpt-files-discard" style="padding:8px 14px;border-radius:10px;border:1px solid #aaa;background:#fff;color:#9b1c1c;" disabled>${h("discard_export", "Discard Export")}</button>
                <button type="button" id="loggpt-files-share" style="padding:8px 14px;border-radius:10px;border:1px solid #aaa;background:#fff;color:#111;">${h("choose_location", "Choose Location")}</button>
                <button type="button" id="loggpt-files-save" style="padding:8px 14px;border-radius:10px;border:0;background:#111;color:#fff;" hidden>${h("save", "Save")}</button>
            </div>`;
        backdrop.appendChild(panel);
        document.body.appendChild(backdrop);
        const share = panel.querySelector("#loggpt-files-share");
        const remember = panel.querySelector("#loggpt-files-default");
        const discard = panel.querySelector("#loggpt-files-discard");
        const save = panel.querySelector("#loggpt-files-save");
        const filename = panel.querySelector("#loggpt-files-name");
        const location = panel.querySelector("#loggpt-files-location");
        const message = panel.querySelector("#loggpt-files-message");
        const request = (operation, fields) => globalThis.LogGPTMobileExport.request(getRuntime(), operation, fields);
        const canShare = typeof navigator.share === "function";
        let selected;
        let busy = false;
        const showMessage = text => { message.textContent = text || ""; };
        const setBusy = value => {
            busy = value;
            share.disabled = remember.disabled = save.disabled = value;
            discard.disabled = value;
        };
        const update = state => {
            selected = state;
            discard.disabled = false;
            share.disabled = !state?.id;
            discard.textContent = state?.capturing ? t("discard_unfinished", "Discard Unfinished Export") : state?.id ? t("discard_export", "Discard Export") : t("close", "Close");
            save.hidden = !state?.folder;
            remember.hidden = !state?.filename || !canShare;
            filename.textContent = state?.filename || "";
            filename.hidden = !state?.filename;
            share.textContent = state?.folder ? t("change_location", "Change Location") : state?.capturing ? t("manage_export", "Manage Export") : t("choose_location", "Choose Location");
            location.textContent = state?.folder
                ? state.folder
                : state?.capturing
                    ? t("still_collecting", "The export is still being collected.")
                    : t("choose_save_prompt", "Choose where to save this file.");
        };
        const refresh = async () => {
            try {
                const state = await request("status");
                if (selected?.id && !state.id && !state.capturing) {
                    backdrop.remove();
                    return;
                }
                update(state);
                showMessage(!canShare && state.id ? t("share_save_instruction", "In Safari’s Share menu, tap Save LogGPT to Files.") : "");
            } catch (error) {
                showMessage(error.message);
            }
        };
        discard.addEventListener("click", async event => {
            if (!event.isTrusted || busy) return;
            if (!selected?.id) {
                backdrop.remove();
                return;
            }
            if (!window.confirm(t("confirm_discard", "Discard this export?"))) return;
            setBusy(true);
            showMessage(t("discarding", "Discarding…"));
            try {
                await request("discard", { id: selected.id });
                backdrop.remove();
            } catch (error) {
                showMessage(error.message);
            } finally {
                setBusy(false);
            }
        });
        share.hidden = !canShare;
        const openFiles = async (event, fragment) => {
            if (!event.isTrusted || busy) return;
            showMessage(t("share_save_tap", "Tap Save LogGPT to Files in Safari’s Share menu."));
            try {
                const origin = location.hostname === "claude.ai" ? "https://claude.ai" : "https://chatgpt.com";
                await navigator.share({ url: `${origin}/#${fragment}` });
                showMessage("");
                await refresh();
            } catch (error) {
                if (isAbortError(error)) {
                    showMessage("");
                } else {
                    share.hidden = remember.hidden = true;
                    showMessage(t("share_save_open", "Open Safari’s Share menu and tap Save LogGPT to Files."));
                }
            }
        };
        share.addEventListener("click", event => openFiles(event, "loggpt-save-export"));
        remember.addEventListener("click", event => openFiles(event, "loggpt-remember-folder"));
        save.addEventListener("click", async event => {
            if (!event.isTrusted || !selected?.id || busy) return;
            setBusy(true);
            showMessage(t("saving", "Saving…"));
            try {
                const result = await request("save", { id: selected.id, folderID: selected.folderID });
                panel.querySelector("#loggpt-files-title").textContent = t("export_saved", "Export saved");
                filename.textContent = result.filename;
                location.textContent = result.folder;
                showMessage(result.warning);
                save.hidden = share.hidden = remember.hidden = true;
                selected = undefined;
                discard.textContent = t("done", "Done");
                discard.style.color = "#111";
                if (!result.warning) setTimeout(() => backdrop.remove(), 2000);
            } catch (error) {
                if (error.code === "destination") {
                    update({ id: selected.id, filename: selected.filename });
                    showMessage(t("unusable_folder", "This folder couldn’t be used. Choose a location to save the staged export."));
                } else {
                    showMessage(error.message);
                }
            } finally {
                setBusy(false);
            }
        });
        const focusControl = () => (save.hidden ? (share.hidden || share.disabled ? discard : share) : save).focus();
        update(initialState);
        if (initialState) {
            if (!canShare) showMessage(t("share_save_instruction", "In Safari’s Share menu, tap Save LogGPT to Files."));
            focusControl();
        } else {
            showMessage(t("checking_location", "Checking where to save this export…"));
            refresh().then(focusControl);
        }
    }

    function createExportProgressDialog(controller) {
        removeExistingDialog();
        const backdrop = document.createElement("div");
        backdrop.id = "loggpt-export-dialog-backdrop";
        backdrop.style.cssText = [
            "position:fixed",
            "inset:0",
            "background:rgba(0,0,0,0.45)",
            "display:flex",
            "align-items:center",
            "justify-content:center",
            "z-index:2147483647",
        ].join(";");

        const panel = document.createElement("div");

        panel.lang = language();
        panel.setAttribute("role", "dialog");
        panel.setAttribute("aria-modal", "true");
        panel.style.cssText = [
            "width:min(440px,calc(100vw - 32px))",
            "background:#fff",
            "color:#111",
            "border-radius:16px",
            "padding:20px",
            "box-shadow:0 20px 80px rgba(0,0,0,0.25)",
            "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
        ].join(";");
        panel.innerHTML = `
            <div id="loggpt-progress-title" style="font-size:18px;font-weight:700;margin-bottom:8px;">${h("collecting_chat", "Collecting chat history information…")}</div>
            <div id="loggpt-progress-detail" aria-live="polite" style="font-size:14px;line-height:1.5;margin-bottom:14px;">${h("preparing_download", "Please wait while LogGPT prepares your download.")}</div>
            <div style="height:8px;background:#e5e5e5;border-radius:999px;overflow:hidden;margin-bottom:10px;">
                <div id="loggpt-progress-bar" style="height:100%;width:8%;background:#1677ff;border-radius:999px;transition:width 160ms ease;"></div>
            </div>
            <div id="loggpt-progress-summary" style="min-height:18px;font-size:12px;color:#555;overflow-wrap:anywhere;margin-bottom:16px;"></div>
            <div style="display:flex;justify-content:flex-end;">
                <button type="button" id="loggpt-progress-cancel" style="padding:8px 14px;border-radius:10px;border:1px solid #c8c8c8;background:#fff;cursor:pointer;">${h("cancel", "Cancel")}</button>
            </div>
        `;
        backdrop.appendChild(panel);
        document.body.appendChild(backdrop);

        const title = panel.querySelector("#loggpt-progress-title");
        const detail = panel.querySelector("#loggpt-progress-detail");
        const bar = panel.querySelector("#loggpt-progress-bar");
        const summary = panel.querySelector("#loggpt-progress-summary");
        const cancel = panel.querySelector("#loggpt-progress-cancel");
        cancel.addEventListener("click", () => {
            controller.abort();
            backdrop.remove();
        });

        return {
            close() {
                backdrop.remove();
            },
            setCancelable(cancelable) {
                cancel.disabled = !cancelable;
                cancel.style.opacity = cancelable ? "1" : "0.6";
            },
            update(status) {
                if (status.phase === "collecting") {
                    title.textContent = t("collecting_chat", "Collecting chat history information…");
                    detail.textContent = status.messageCount === undefined
                        ? status.detail || t("preparing_download", "Please wait while LogGPT prepares your download.")
                        : t("history_progress", "{1} messages collected across {2} history pages.", status.messageCount, status.pages);
                    bar.style.width = "8%";
                    summary.textContent = "";
                    return;
                }
                const total = Math.max(0, status.total || 0);
                const completed = Math.min(total, Math.max(0, status.completed || 0));
                const percent = total ? Math.max(4, Math.round((completed / total) * 100)) : 100;
                bar.style.width = `${percent}%`;
                if (status.phase === "artifacts" || status.phase === "thumbnails") {
                    const thumbnails = status.phase === "thumbnails";
                    title.textContent = thumbnails ? t("saving_thumbnails", "Saving web thumbnails…") : t("collecting_artifacts", "Collecting artifacts…");
                    if (thumbnails) {
                        detail.textContent = total
                            ? t("thumbnail_progress", "{1} of {2} thumbnails processed.", completed, total)
                            : t("no_thumbnails", "No saved web thumbnails were found in this conversation.");
                    } else {
                        detail.textContent = total
                            ? t("artifact_progress", "{1} of {2} artifacts collected.", completed, total)
                            : t("no_artifacts", "No selected artifacts were found. Creating the archive with its conversation JSON and manifest.");
                    }
                    const resultSummary = status.failed
                        ? t("result_summary", "{1} collected, {2} unavailable", status.successful || 0, status.failed)
                        : (status.filename || "");
                    summary.textContent = resultSummary;
                    return;
                }
                if (status.phase === "packaging") {
                    title.textContent = t("creating_archive", "Creating LogGPT Plus archive…");
                    detail.textContent = t("adding_file", "Adding file {1} of {2}.", completed, total);
                    summary.textContent = status.filename || "";
                }
            },
        };
    }

    function styleDialogCheckboxes(panel) {
        // The dialog shares ChatGPT's document; page resets must not hide our controls.
        for (const checkbox of panel.querySelectorAll("input[type='checkbox']")) {
            checkbox.style.setProperty("all", "initial", "important");
            for (const [property, value] of Object.entries({
                appearance: "auto",
                display: "inline-block",
                width: "16px",
                height: "16px",
                flex: "0 0 16px",
                margin: "3px 0 0",
                cursor: "pointer",
                "color-scheme": "light",
                "accent-color": "#1677ff",
            })) {
                checkbox.style.setProperty(property, value, "important");
            }
        }
    }

    async function promptForDownloadOptions(preferences, artifactCounts = { total: 0, generated: 0, uploaded: 0 }, signal) {
        throwIfAborted(signal);
        removeExistingDialog();
        return new Promise(resolve => {
            const backdrop = document.createElement("div");
            backdrop.id = "loggpt-export-dialog-backdrop";
            backdrop.style.cssText = [
                "position:fixed",
                "inset:0",
                "background:rgba(0,0,0,0.45)",
                "display:flex",
                "align-items:center",
                "justify-content:center",
                "z-index:2147483647",
            ].join(";");

            const panel = document.createElement("div");

            panel.lang = language();
            panel.style.cssText = [
                "width:min(480px,calc(100vw - 32px))",
                "background:#fff",
                "color:#111",
                "border-radius:16px",
                "padding:20px",
                "box-sizing:border-box",
                "max-height:calc(100dvh - 24px)",
                "overflow:auto",
                "box-shadow:0 20px 80px rgba(0,0,0,0.25)",
                "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
            ].join(";");

            panel.innerHTML = `
                <div style="font-size:18px;font-weight:700;margin-bottom:8px;">${h("plus_export", "LogGPT Plus Export")}</div>
                <div style="font-size:14px;line-height:1.5;margin-bottom:6px;">${h("plus_export_help", "Download JSON by itself, or create a ZIP-based LogGPT Plus file (.lgpt) containing the JSON and selected artifacts.")}</div>
                <div style="font-size:13px;color:#555;margin-bottom:16px;">${h("artifact_counts", "{1} total artifacts: {2} generated, {3} uploaded.", artifactCounts.total, artifactCounts.generated, artifactCounts.uploaded)}</div>
                <label style="display:flex;gap:10px;align-items:flex-start;margin-bottom:12px;">
                    <input type="checkbox" id="loggpt-include-media" />
                    <span><strong>${h("export_download_artifacts", "Download artifacts")}</strong><br><small>${h("export_artifacts_help", "Creates a .lgpt archive instead of a standalone JSON file.")}</small></span>
                </label>
                <div id="loggpt-artifact-types" style="margin:0 0 14px 28px;">
                    <label style="display:flex;gap:10px;align-items:flex-start;margin-bottom:8px;">
                        <input type="checkbox" id="loggpt-include-generated" />
                        <span>${h("generated_count", "Generated Content ({1})", artifactCounts.generated)} <small>${h("generated_examples", "(images, charts, and tool-created files)")}</small></span>
                    </label>
                    <label style="display:flex;gap:10px;align-items:flex-start;margin-bottom:8px;">
                        <input type="checkbox" id="loggpt-include-uploaded" />
                        <span>${h("uploaded_count", "Uploaded Content ({1})", artifactCounts.uploaded)} <small>${h("uploaded_examples", "(files attached by the user)")}</small></span>
                    </label>
                    <label style="display:flex;gap:10px;align-items:flex-start;">
                        <input type="checkbox" id="loggpt-include-thumbnails" />
                        <span>${Number.isInteger(artifactCounts.thumbnails) ? h("thumbnail_count", "Save web thumbnails for offline viewing ({1})", artifactCounts.thumbnails) : h("offline_thumbnails", "Save web thumbnails for offline viewing")}<br><small>${h("offline_thumbnails_help", "Saves copies of image-search thumbnails in this archive. Only saved thumbnail URLs are contacted; searches are not rerun.")}</small></span>
                    </label>
                </div>
                <label style="display:flex;gap:10px;align-items:flex-start;margin-bottom:18px;">
                    <input type="checkbox" id="loggpt-dont-ask" />
                    <span>${h("dont_ask_again", "Don't ask me again")} <small>${h("remember_options", "(use these choices for future downloads)")}</small></span>
                </label>
                <div style="display:flex;justify-content:flex-end;gap:10px;">
                    <button type="button" id="loggpt-export-cancel" style="padding:8px 14px;border-radius:10px;border:1px solid #c8c8c8;background:#fff;cursor:pointer;">${h("cancel", "Cancel")}</button>
                    <button type="button" id="loggpt-export-ok" style="padding:8px 14px;border-radius:10px;border:0;background:#111;color:#fff;cursor:pointer;">${h("ok", "OK")}</button>
                </div>
            `;

            backdrop.appendChild(panel);
            document.body.appendChild(backdrop);

            styleDialogCheckboxes(panel);
            const includeMediaCheckbox = panel.querySelector("#loggpt-include-media");
            const includeGeneratedCheckbox = panel.querySelector("#loggpt-include-generated");
            const includeUploadedCheckbox = panel.querySelector("#loggpt-include-uploaded");
            const includeThumbnailsCheckbox = panel.querySelector("#loggpt-include-thumbnails");
            const artifactCheckboxes = [includeGeneratedCheckbox, includeUploadedCheckbox, includeThumbnailsCheckbox];
            const supportsThumbnails = artifactCounts.thumbnails !== null;
            if (!supportsThumbnails) includeThumbnailsCheckbox.closest("label").remove();
            const dontAskCheckbox = panel.querySelector("#loggpt-dont-ask");

            includeMediaCheckbox.checked = preferences.includeMediaByDefault;
            includeGeneratedCheckbox.checked = includeMediaCheckbox.checked && preferences.includeGenerated;
            includeUploadedCheckbox.checked = includeMediaCheckbox.checked && preferences.includeUploaded;
            includeThumbnailsCheckbox.checked = includeMediaCheckbox.checked && preferences.includeThumbnails;

            function updateArtifactTypes(resetSelection = false) {
                const enabled = includeMediaCheckbox.checked;
                for (const checkbox of artifactCheckboxes) {
                    checkbox.disabled = !enabled;
                    if (resetSelection) checkbox.checked = enabled;
                }
                panel.querySelector("#loggpt-artifact-types").style.opacity = enabled ? "1" : "0.55";
            }
            includeMediaCheckbox.addEventListener("change", () => updateArtifactTypes(true));
            updateArtifactTypes();

            const finish = choice => {
                signal?.removeEventListener("abort", cancel);
                backdrop.remove();
                resolve(choice);
            };
            const cancel = () => finish({ cancelled: true, includeMedia: false, dontAskAgain: false });
            signal?.addEventListener("abort", cancel, { once: true });
            panel.querySelector("#loggpt-export-cancel").addEventListener("click", cancel);
            panel.querySelector("#loggpt-export-ok").addEventListener("click", () => {
                const includeGenerated = includeMediaCheckbox.checked && includeGeneratedCheckbox.checked;
                const includeUploaded = includeMediaCheckbox.checked && includeUploadedCheckbox.checked;
                const includeThumbnails = supportsThumbnails && includeMediaCheckbox.checked && includeThumbnailsCheckbox.checked;
                finish({
                    cancelled: false,
                    includeMedia: includeGenerated || includeUploaded || includeThumbnails,
                    includeGenerated,
                    includeUploaded,
                    includeThumbnails,
                    dontAskAgain: dontAskCheckbox.checked,
                });
            });
            backdrop.addEventListener("click", event => {
                if (event.target === backdrop) {
                    cancel();
                }
            });
        });
    }

    async function resolveDownloadOptions(config, artifactCounts, beforePrompt, forcePrompt = false, signal) {
        if (!config.enableMediaExport) {
            return { cancelled: false, includeMedia: false, includeGenerated: false, includeUploaded: false, includeThumbnails: false };
        }

        const preferences = await waitForExportReply(getStoredPreferences, signal);
        if (!forcePrompt && !preferences.promptOnDownload) {
            const thumbnails = artifactCounts?.thumbnails !== null && preferences.includeThumbnails;
            return {
                cancelled: false,
                includeMedia: preferences.includeMediaByDefault
                    && (preferences.includeGenerated || preferences.includeUploaded || thumbnails),
                includeGenerated: preferences.includeMediaByDefault && preferences.includeGenerated,
                includeUploaded: preferences.includeMediaByDefault && preferences.includeUploaded,
                includeThumbnails: preferences.includeMediaByDefault && thumbnails,
            };
        }

        beforePrompt?.();
        const decision = await promptForDownloadOptions(preferences, artifactCounts, signal);
        if (decision.cancelled) {
            return decision;
        }
        if (decision.dontAskAgain) {
            const remember = () => setStoredPreferences({
                promptOnDownload: false,
                includeMediaByDefault: decision.includeMedia,
                includeGenerated: decision.includeGenerated,
                includeUploaded: decision.includeUploaded,
                includeThumbnails: artifactCounts?.thumbnails === null ? preferences.includeThumbnails : decision.includeThumbnails,
            });
            await waitForExportReply(remember, signal);
        }
        return decision;
    }

    async function showBasicUpgradeNotice(entitlement, signal) {
        if (await waitForExportReply(getBasicUpgradeNoticeDismissed, signal)) {
            return { openUpgrade: false };
        }
        throwIfAborted(signal);
        removeExistingDialog();
        return new Promise(resolve => {
            const backdrop = document.createElement("div");
            backdrop.id = "loggpt-export-dialog-backdrop";
            backdrop.style.cssText = [
                "position:fixed", "inset:0", "background:rgba(0,0,0,0.45)",
                "display:flex", "align-items:center", "justify-content:center", "z-index:2147483647",
            ].join(";");
            const panel = document.createElement("div");
            panel.lang = language();
            panel.style.cssText = [
                "width:min(500px,calc(100vw - 32px))", "background:#fff", "color:#111",
                "border-radius:16px", "padding:22px", "box-shadow:0 20px 80px rgba(0,0,0,0.25)",
                "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif", "font-size:15px",
            ].join(";");
            panel.innerHTML = `
                <div style="font-size:19px;font-weight:700;margin-bottom:8px;">${h("basic_headline", "Keep the complete conversation with LogGPT Plus")}</div>
                <div style="line-height:1.5;margin-bottom:12px;">
                    ${entitlement?.displayPrice
                        ? h("basic_purchase_price", "Your JSON download will continue normally. A one-time in-app purchase for {1} can also archive generated images, charts, and uploaded files in a portable LogGPT Plus file (.lgpt).", entitlement.displayPrice)
                        : h("basic_purchase_help", "Your JSON download will continue normally. A one-time in-app purchase can also archive generated images, charts, and uploaded files in a portable LogGPT Plus file (.lgpt).")}
                </div>
                <div style="line-height:1.45;margin-bottom:14px;color:#444;">
                    ${h("basic_upgrade_help", "To upgrade, open the LogGPT toolbar icon and choose Get LogGPT Plus, or use Safari Settings → Extensions → LogGPT → Settings.")}
                </div>
                <label style="display:flex;gap:9px;align-items:center;margin-bottom:18px;">
                    <input type="checkbox" id="loggpt-dismiss-basic-notice" checked />
                    <span>${h("dont_show_again", "Don't show this again")}</span>
                </label>
                <div style="display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;">
                    <button type="button" id="loggpt-open-upgrade" style="padding:8px 14px;border-radius:10px;border:1px solid #aaa;background:#fff;cursor:pointer;">${h("open_loggpt", "Open LogGPT")}</button>
                    <button type="button" id="loggpt-continue-basic" style="padding:8px 14px;border-radius:10px;border:0;background:#111;color:#fff;cursor:pointer;">${h("download_json", "Download JSON")}</button>
                </div>`;
            backdrop.appendChild(panel);
            document.body.appendChild(backdrop);

            styleDialogCheckboxes(panel);
            const finish = openUpgrade => {
                signal?.removeEventListener("abort", cancel);
                backdrop.remove();
                resolve({ openUpgrade });
            };
            const cancel = () => finish(false);
            signal?.addEventListener("abort", cancel, { once: true });
            const accept = openUpgrade => {
                const dismissed = panel.querySelector("#loggpt-dismiss-basic-notice").checked;
                waitForExportReply(() => setBasicUpgradeNoticeDismissed(dismissed), signal).catch(() => {});
                finish(openUpgrade);
            };
            panel.querySelector("#loggpt-open-upgrade").addEventListener("click", () => accept(true));
            panel.querySelector("#loggpt-continue-basic").addEventListener("click", () => accept(false));
        });
    }

    async function getClaudeConversation(source, signal) {
        const sources = globalThis.LogGPTSources;
        const mobile = globalThis.LogGPTMobileExport;
        const budget = { bytes: 0 };
        const conversation = await sources.load(source, {
            document,
            resources: globalThis.performance?.getEntriesByType?.("resource"),
            signal,
            async requestJSON(url) {
                try {
                    const options = {
                        mode: "same-origin", credentials: "same-origin", redirect: "error", signal,
                        headers: { Accept: "application/json" },
                    };
                    const response = mobile ? await mobile.fetchArtifact(fetch, url, options)
                        : await fetchDesktopResponse(url, options);
                    if (!response.ok) throw new Error("Claude fetch failed");
                    if (mobile) return await mobile.readConversationJSON(response, budget, signal);
                    return await readDesktopResponse(response, signal, "json");
                } catch (error) {
                    if (mobile && error instanceof mobile.ExportError) throw error;
                    if (signal.aborted || isAbortError(error) || error?.name === "TimeoutError") throw error;
                    throw new Error(t("claude_read_failed", "LogGPT couldn’t read the Claude conversation. Make sure you’re signed in and try again."));
                }
            },
        });
        if (sources.resolve(location)?.id !== source.id) {
            throw new Error(t("claude_chat_changed", "The Claude conversation changed during capture. Start the export again."));
        }
        return conversation;
    }

    async function handleDownloadClick(event, retryWithOptions = false) {
        const button = event.currentTarget;
        const mobile = globalThis.LogGPTMobileExport;
        const source = globalThis.LogGPTSources.resolve(location);
        const threadId = source?.id;
        if (!threadId) {
            window.alert(t("no_conversation", "No conversation detected."));
            return;
        }

        if (exportIsInProgress() || (mobile && focusMobileSaveDialog())) {
            return;
        }

        const config = getProductConfig();
        const controller = new AbortController();
        activeExport = { controller, pathname: location.pathname };
        let progressDialog;
        let retry = false;
        try {
            progressDialog = createExportProgressDialog(controller);
            setButtonBusy(button, true);
            if (mobile) {
                progressDialog.update({ phase: "collecting", detail: t("checking_pending", "Checking for a pending export…") });
                const staged = await mobile.request(getRuntime(), "status", undefined, controller.signal);
                if (staged.id || staged.capturing) {
                    progressDialog.close();
                    showMobileSaveDialog(true, staged);
                    return;
                }
            }
            progressDialog.update({ phase: "collecting", detail: t("checking_loggpt_plus", "Checking LogGPT Plus access…") });
            const entitlement = await waitForExportReply(getPlusEntitlement, controller.signal);
            throwIfAborted(controller.signal);
            config.enableMediaExport = entitlement.hasPlus;
            updateDownloadButtonState(button, config.enableMediaExport);
            const claude = source.kind === "claude";
            progressDialog.update({ phase: "collecting", detail: claude
                ? t("reading_claude_chat", "Reading the full Claude conversation…")
                : t("reading_chat", "Reading the conversation from ChatGPT…") });
            const { token, conversation } = claude
                ? { conversation: await getClaudeConversation(source, controller.signal) }
                : await getConversation(source, controller.signal, status => progressDialog?.update(status));
            throwIfAborted(controller.signal);
            const stem = buildExportStem(threadId, conversation);

            const saveJSON = async () => {
                if (!mobile) {
                    downloadJSON(stem, conversation);
                    return;
                }
                await mobile.capture(getRuntime(), stem, conversation, false, controller.signal);
                progressDialog?.close();
                showMobileSaveDialog();
            };

            if (!config.enableMediaExport) {
                await saveJSON();
                progressDialog.close();
                progressDialog = null;
                if (mobile || claude) return;
                const basicNotice = await showBasicUpgradeNotice(entitlement, controller.signal);
                if (basicNotice.openUpgrade) {
                    getRuntime()?.sendMessage?.({ type: "loggpt.openContainingApp" }).catch(() => {});
                }
                return;
            }

            const mediaConversation = globalThis.LogGPTSources.mediaConversation(conversation);
            const mediaEntries = scanConversationMedia(mediaConversation);
            const thumbnails = claude ? null : scanWebThumbnails(mediaConversation);
            const artifactCounts = {
                ...getArtifactCounts(mediaEntries),
                thumbnails: claude ? null : Array.from(thumbnails.keys()).filter(url => thumbnailURL(url)).length,
            };
            const decision = await resolveDownloadOptions(config, artifactCounts, () => {
                progressDialog?.close();
                progressDialog = null;
            }, retryWithOptions, controller.signal);
            if (decision.cancelled) {
                return;
            }
            if (!decision.includeMedia) {
                if (mobile && !progressDialog) progressDialog = createExportProgressDialog(controller);
                await saveJSON();
                return;
            }

            if (!progressDialog) {
                progressDialog = createExportProgressDialog(controller);
            }
            if (mobile) {
                await mobile.capture(getRuntime(), stem, conversation, true, controller.signal, async (name, writerForArtifact) => {
                    const { manifest } = await collectArchiveEntries(name, conversation, mediaEntries, token, decision, {
                        signal: controller.signal,
                        onProgress: status => progressDialog?.update(status),
                        writerForArtifact,
                        thumbnails,
                    });
                    return manifest;
                });
                progressDialog.close();
                showMobileSaveDialog();
                return;
            }

            let artifactProgress;
            const zipBlob = await buildArchiveZipBlob(
                stem,
                conversation,
                mediaEntries,
                token,
                decision,
                {
                    signal: controller.signal,
                    onProgress: status => {
                        if (status.phase === "artifacts") artifactProgress = status;
                        progressDialog?.update(status);
                    },
                    thumbnails,
                }
            );
            throwIfAborted(controller.signal);
            progressDialog.setCancelable(false);
            triggerDownload(zipBlob, `${stem}.lgpt`);
            clog("Downloaded conversation archive", stem, { mediaEntries: mediaEntries.length });
            if (artifactProgress?.failed) {
                progressDialog.close();
                progressDialog = null;
                window.alert(t("partial_archive_summary",
                    "Archive prepared. Artifacts included: {1}. Unavailable: {2}. See the artifact manifest for details.",
                    artifactProgress.successful, artifactProgress.failed));
            }
        } catch (error) {
            if (isAbortError(error) || controller.signal.aborted) {
                clog("Export cancelled");
                return;
            }
            if (mobile && error instanceof mobile.ExportError) {
                progressDialog?.close();
                if (config.enableMediaExport && ["limit", "capacity"].includes(error.code)) {
                    retry = window.confirm(t("retry_options", "{1} Change export options and try again?", error.message));
                } else if (error.code === "busy") {
                    showMobileSaveDialog(true);
                } else {
                    window.alert(error.message);
                }
            } else if (source.kind === "claude") {
                progressDialog?.close();
                window.alert(error.message);
            } else if (mobile) {
                progressDialog?.close();
                window.alert(error?.name === "TimeoutError" ? error.message
                    : t("read_failed", "LogGPT couldn’t read this conversation. Make sure you’re signed in to ChatGPT and try again."));
            } else {
                progressDialog?.close();
                clog("Download failed", error);
                window.alert(error?.name === "TimeoutError" ? error.message
                    : t("export_failed", "Failed to export the conversation. Check the browser console for details."));
            }
        } finally {
            progressDialog?.close();
            if (activeExport?.controller === controller) {
                activeExport = null;
            }
            setButtonBusy(button, false);
            const currentButton = managesPageButton ? document.getElementById("loggpt-download-btn") : null;
            if (currentButton !== button) setButtonBusy(currentButton, false);
        }
        if (retry) await handleDownloadClick({ currentTarget: button }, true);
    }

    function handleToolbarDownload(message, _sender, sendResponse) {
        if (message?.type !== "loggpt.downloadCurrentConversation") return undefined;
        // Receiving a toolbar command confirms that this runtime is active.
        extensionState.connected = true;
        let response;
        if (!extensionState.available) {
            response = { started: false, error: t("reconnect", "Reload this page to reconnect LogGPT, then try again.") };
        } else if (!isConversationPage()) {
            response = { started: false, error: t("open_conversation", "Open a ChatGPT or Claude conversation first.") };
        } else if (exportIsInProgress()) {
            response = { started: false, error: t("export_busy", "An export is already running. Check the progress dialog in the page.") };
        } else {
            // No header button is required. Both entry points share options,
            // entitlement checks, progress, cancellation and file creation.
            const button = managesPageButton ? document.getElementById("loggpt-download-btn") : null;
            handleDownloadClick({ currentTarget: button })
                .catch(error => { clog("Unable to start export", error); window.alert(t("start_failed", "Unable to start the export. Reload this page and try again.")); });
            response = { started: true };
        }
        sendResponse(response);
        return false;
    }

    function updateDownloadButtonState(button, hasPlus) {
        if (!button) return;
        const config = getProductConfig();
        button.title = hasPlus
            ? t("download_json_or_artifacts", "Download conversation JSON or JSON + artifacts")
            : t("download_as_json", "Download conversation as JSON");
        const img = button.querySelector("img");
        const runtime = getRuntime();
        if (!img) return;
        if (hasPlus && runtime?.getURL) {
            img.src = runtime.getURL(config.isPlus ? "icons/download-icon.png" : "icons/plus/download-icon.png");
        } else {
            img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(getIconSVG());
        }
    }

    async function refreshDownloadButtonState() {
        if (!reconcileDownloadButton()) return;
        const button = document.getElementById("loggpt-download-btn");
        if (!button) return;

        const entitlement = await getPlusEntitlement();
        updateDownloadButtonState(button, entitlement.hasPlus);
    }

    function checkExtensionConnection() {
        if (connectionCheck || !isConversationPage()) return connectionCheck;
        const runtime = getRuntime();
        if (!runtime?.sendMessage) {
            extensionState.connected = false;
            reconcileDownloadButton();
            return;
        }

        // Safari can leave a content script running in the tab after unload.
        // Its messages may stop resolving, even for the standalone Plus build.
        connectionCheck = waitForExportTask(
            () => runtime.sendMessage({ type: "loggpt.checkConnection" }),
            undefined, 2500, "The LogGPT extension did not respond."
        ).catch(() => false).then(reply => {
            extensionState.connected = reply === true;
            if (extensionState.connected) {
                extensionState.available = true;
            }
            reconcileDownloadButton();
        }).finally(() => {
            connectionCheck = undefined;
        });
        return connectionCheck;
    }

    function createDownloadButton() {
        const button = document.createElement("button");
        button.id = "loggpt-download-btn";
        if (extensionId) button.setAttribute("data-loggpt-owner", extensionId);
        button.title = t("download_conversation", "Download conversation");
        button.setAttribute("aria-label", t("download_conversation", "Download conversation"));
        button.type = "button";
        button.style.cssText = [
            "width:32px",
            "height:32px",
            "flex:0 0 auto",
            "background:none",
            "border:none",
            "padding:0",
            "cursor:pointer",
            "display:flex",
            "align-items:center",
            "justify-content:center",
            "margin-right:-2px",
            "color:inherit",
            "pointer-events:auto",
        ].join(";");

        const img = document.createElement("img");
        img.alt = t("download", "Download");
        img.style.width = "24px";
        img.style.height = "24px";
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(getIconSVG());
        button.appendChild(img);
        hasPlusEntitlement().then(hasPlus => updateDownloadButtonState(button, hasPlus));
        button.addEventListener("mouseenter", () => refreshDownloadButtonState().catch(() => {}));
        button.addEventListener("click", handleDownloadClick);
        return button;
    }

    function findDownloadButtonHost(root = document) {
        const kind = globalThis.LogGPTSources.resolve(location)?.kind;
        if (kind === "claude") return globalThis.LogGPTSources.findClaudeButtonHost(root);
        const isDot = kind === "dots";
        const selector = "[data-testid='app-shell-header-context-menu-surface']";
        const surfaces = root.querySelectorAll
            ? Array.from(root.querySelectorAll(selector))
            : [root.querySelector?.(`${selector}[aria-hidden='false']`) || root.querySelector?.(selector)].filter(Boolean);
        let emptyDotTitlebar = null;
        for (const titlebarSurface of surfaces) {
            // ChatGPT can retain an old title bar inside a hidden conversation view.
            if (titlebarSurface.closest?.("[hidden], [aria-hidden='true']")
                || (titlebarSurface.getClientRects && !titlebarSurface.getClientRects().length)) {
                continue;
            }
            if (isDot) {
                // Own a direct slot in the header action strip rather than a
                // child of the site's replaceable, label-dependent menu.
                const actionStrip = titlebarSurface.querySelector("[data-app-shell-header-obstacle='true']");
                if (actionStrip) return { container: actionStrip, before: actionStrip.firstChild };
                const actions = titlebarSurface.querySelector("button[aria-label='Your dot actions']")
                    || titlebarSurface.querySelector("button[aria-label='Chat actions']");
                if (actions?.parentElement) return { container: actions.parentElement, before: actions };
                // Some Dot views render the app-shell titlebar with no native actions.
                const first = titlebarSurface.firstElementChild;
                if (!emptyDotTitlebar && titlebarSurface.matches?.("[data-app-shell-main-titlebar]")
                    && titlebarSurface.parentElement?.matches?.("header[data-app-shell-titlebar]")
                    && (!first || (first.id === "loggpt-download-btn" && !first.nextElementSibling))) {
                    emptyDotTitlebar = titlebarSurface;
                }
                continue;
            }
            const candidates = [
                titlebarSurface.querySelector("button[aria-label='Share']"),
                titlebarSurface.querySelector("[data-app-shell-header-obstacle='true'] button:not(#loggpt-download-btn)"),
                titlebarSurface.querySelector("button:not(#loggpt-download-btn)"),
            ];
            const anchor = candidates.find(candidate => candidate && candidate.id !== "loggpt-download-btn");
            if (anchor?.parentElement) {
                return { container: anchor.parentElement, before: anchor };
            }
        }
        if (isDot) {
            return emptyDotTitlebar
                ? { container: emptyDotTitlebar, before: null, alignEnd: true }
                : null;
        }
        if (surfaces.length) return null;

        const legacyActions = root.getElementById?.("conversation-header-actions")
            || root.querySelector?.("[data-testid='conversation-header-actions']");
        if (legacyActions) {
            return { container: legacyActions, before: legacyActions.firstChild };
        }

        const fallbackHeader = root.querySelector?.("header")
            || root.querySelector?.("[role='banner']");
        return fallbackHeader
            ? { container: fallbackHeader, before: fallbackHeader.firstChild }
            : null;
    }

    function injectDownloadButton(root = document) {
        if (!extensionState.available || !extensionState.connected || !isConversationPage()) {
            return false;
        }
        const host = findDownloadButtonHost(root);
        if (!host) {
            return false;
        }

        const button = root.getElementById("loggpt-download-btn") || createDownloadButton();
        const busy = exportIsInProgress();
        if (button.disabled !== busy) {
            setButtonBusy(button, busy);
        }
        button.style.marginInlineStart = host.alignEnd ? "auto" : "";
        button.style.marginRight = host.alignEnd ? "0px" : "-2px";
        if (host.before === button) {
            return true;
        }
        if (button.parentElement !== host.container || button.nextSibling !== host.before) {
            const before = !host.before || host.before.parentElement === host.container
                ? host.before
                : host.container.firstChild;
            host.container.insertBefore(button, before ?? null);
        }
        return true;
    }

    function reconcileDownloadButton() {
        const available = extensionState.available && extensionState.connected;
        const onConversation = isConversationPage();
        if (activeExport && (!available || activeExport.pathname !== location.pathname)) {
            activeExport.controller.abort();
            removeExistingDialog();
        }
        const button = document.getElementById("loggpt-download-btn");
        const owner = button?.getAttribute?.("data-loggpt-owner");
        if (owner && owner !== extensionId) managesPageButton = false;
        if (!available || !onConversation) {
            if (managesPageButton) {
                if (!onConversation || globalThis.LogGPTMobileExport) removeExistingDialog();
                button?.remove();
                managesPageButton = false;
            }
            return false;
        }
        if (!managesPageButton && button) return false;
        managesPageButton = true;
        return injectDownloadButton();
    }

    let reconcileFrame = null;

    function scheduleReconcileDownloadButton() {
        if (reconcileFrame !== null) {
            return false;
        }

        const run = () => {
            reconcileFrame = null;
            reconcileDownloadButton();
        };
        if (typeof window.requestAnimationFrame === "function") {
            reconcileFrame = window.requestAnimationFrame(run);
        } else {
            reconcileFrame = window.setTimeout(run, 16);
        }
        return true;
    }

    if (globalThis.__LOGGPT_TEST_MODE__) {
        globalThis.__LOGGPT_TEST_API__ = {
            buildExportStem,
            scanConversationMedia,
            scanWebThumbnails,
            resolveDownloadOptions,
            getArtifactCounts,
            buildArchiveZipBlob,
            collectArchiveEntries,
            sanitizedSourceUrl,
            hasPlusEntitlement,
            fetchMediaEntry,
            getThreadId,
            isConversationPage,
            getClaudeConversation,
            findDownloadButtonHost,
            injectDownloadButton,
            scheduleReconcileDownloadButton,
            promptForDownloadOptions,
            showBasicUpgradeNotice,
            handleToolbarDownload,
        };
        return;
    }

    if (window.ai_unixwzrd_LogGPT_instance) {
        clog("Already loaded and activated, returning.");
        return;
    }

    window.ai_unixwzrd_LogGPT_instance = true;
    // Another LogGPT variant can own the page button while this variant
    // still needs to receive export commands from its own toolbar popup.
    managesPageButton = !document.getElementById("loggpt-download-btn");
    const runtime = getRuntime();
    extensionId = runtime?.id;
    runtime?.onMessage?.addListener(handleToolbarDownload);

    window.addEventListener("popstate", scheduleReconcileDownloadButton);
    window.addEventListener("pageshow", scheduleReconcileDownloadButton);
    window.addEventListener("pagehide", () => activeExport?.controller.abort());
    // SPA history changes and CSS-only view switches need not produce DOM mutations.
    window.setInterval(() => {
        if (!document.hidden && (extensionState.connected || activeExport)) scheduleReconcileDownloadButton();
    }, 500);
    function refreshVisiblePage() {
        checkExtensionConnection();
        refreshDownloadButtonState().catch(() => {});
    }
    window.addEventListener("focus", refreshVisiblePage);
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) refreshVisiblePage();
    });
    window.setInterval(() => {
        // A disabled extension's unanswered messages can remain pending.
        // Recheck a lost connection only when the user returns to the tab.
        if (!document.hidden && extensionState.connected) checkExtensionConnection();
    }, 5000);
    if (managesPageButton) {
        window.setInterval(() => {
            if (!document.hidden && extensionState.connected) refreshDownloadButtonState().catch(() => {});
        }, 10000);
        reconcileDownloadButton();
    }

    const observer = new MutationObserver(() => {
        if (!extensionState.connected) return;
        if (managesPageButton) {
            scheduleReconcileDownloadButton();
        } else if (!document.getElementById("loggpt-download-btn") && isConversationPage()) {
            reconcileDownloadButton();
        }
    });

    // Observe the document root so provider-driven replacement of the page
    // body or header cannot silently detach the mount observer.
    observer.observe(document.documentElement || document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-hidden", "hidden", "data-testid"],
    });
})();
