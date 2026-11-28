(() => {
    "use strict";
    const { text: t } = globalThis.LogGPTText;

    const CHUNK_SIZE = 256 * 1024;
    const CONVERSATION_LIMIT = 16 * 1024 * 1024;
    const DESCRIPTOR_LIMIT = 64 * 1024;
    const SNIFF_SIZE = 4096;
    const ATTACHMENT_IDLE_TIMEOUT = 30_000;
    const SAFARI_REPLY_TIMEOUT = 15_000;
    const encoder = new TextEncoder();

    class ExportError extends Error {
        constructor(code, message) {
            super(message);
            this.code = code;
        }
    }

    function checkAbort(signal) {
        if (signal?.aborted) throw new DOMException("Export cancelled.", "AbortError");
    }

    async function waitFor(start, signal, timeoutMs, message) {
        checkAbort(signal);
        let timeout;
        let abort;
        try {
            const stopped = new Promise((_, reject) => {
                timeout = setTimeout(() => reject(new DOMException(
                    message, "TimeoutError"
                )), timeoutMs);
                abort = () => reject(new DOMException("Export cancelled.", "AbortError"));
                signal?.addEventListener("abort", abort, { once: true });
            });
            return await Promise.race([start(), stopped]);
        } finally {
            clearTimeout(timeout);
            signal?.removeEventListener("abort", abort);
        }
    }

    function waitForSafari(start, signal, timeoutMs = SAFARI_REPLY_TIMEOUT) {
        return waitFor(start, signal, timeoutMs, t("mobile_safari_timeout", "Safari stopped responding. Reload this tab and try the export again."));
    }

    async function fetchArtifact(fetchResponse, url, options) {
        const controller = new AbortController();
        try {
            return await waitFor(() => fetchResponse(url, { ...options, signal: controller.signal }),
                options.signal, ATTACHMENT_IDLE_TIMEOUT, t("download_stalled", "The download stopped responding."));
        } catch (error) {
            controller.abort();
            throw error;
        }
    }

    async function readConversationJSON(response, budget, signal) {
        const tooLarge = () => new ExportError("conversationLimit",
            t("mobile_too_large", "This conversation is too large for mobile export. Open it on your Mac to export the full history."));
        if (Number(response.headers.get("content-length")) > CONVERSATION_LIMIT - budget.bytes) {
            response.body?.cancel().catch(() => {});
            throw tooLarge();
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const text = [];
        try {
            while (true) {
                checkAbort(signal);
                const { value, done } = await waitFor(() => reader.read(), signal,
                    ATTACHMENT_IDLE_TIMEOUT, t("chat_stalled", "ChatGPT stopped sending the conversation. Try the export again."));
                if (done) break;
                budget.bytes += value.byteLength;
                if (budget.bytes > CONVERSATION_LIMIT) throw tooLarge();
                text.push(decoder.decode(value, { stream: true }));
            }
            text.push(decoder.decode());
            return JSON.parse(text.join(""));
        } finally {
            reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    }

    // Peek without cloning (which can cause WebKit to buffer a second entire
    // response). An incomplete JSON preview is treated as the artifact itself.
    async function openBody(stream, inspectJSON, signal) {
        const reader = stream?.getReader();
        const prefix = [];
        const previewLength = inspectJSON ? DESCRIPTOR_LIMIT + 1 : SNIFF_SIZE;
        const preview = new Uint8Array(previewLength);
        let length = 0;
        let done = !reader;
        let closed = false;
        const read = () => waitFor(() => reader.read(), signal, ATTACHMENT_IDLE_TIMEOUT,
            t("attachment_stalled", "The attachment download stopped responding."));
        const close = () => {
            if (!reader || closed) return;
            closed = true;
            reader.cancel().catch(() => {});
            reader.releaseLock();
        };

        try {
            while (!done && length < previewLength) {
                checkAbort(signal);
                const part = await read();
                done = part.done;
                if (done) break;
                prefix.push(part.value);
                const bytes = part.value.subarray(0, previewLength - length);
                preview.set(bytes, length);
                length += bytes.byteLength;
            }
            let descriptor = null;
            if (inspectJSON && done && length <= DESCRIPTOR_LIMIT) {
                try {
                    const candidate = JSON.parse(new TextDecoder().decode(preview.subarray(0, length)));
                    if (typeof candidate?.download_url === "string") descriptor = candidate;
                } catch (_) {
                    // A JSON file or a mismatched MIME declaration need no URL resolution.
                }
            }
            return {
                descriptor,
                head: preview.subarray(0, Math.min(length, SNIFF_SIZE)),
                close,
                async copy(write) {
                    const buffer = new Uint8Array(CHUNK_SIZE);
                    let buffered = 0;
                    const transfer = async bytes => {
                        for (let start = 0; start < bytes.byteLength;) {
                            checkAbort(signal);
                            const size = Math.min(bytes.byteLength - start, buffer.byteLength - buffered);
                            buffer.set(bytes.subarray(start, start + size), buffered);
                            buffered += size;
                            start += size;
                            if (buffered === buffer.byteLength) {
                                await write(buffer);
                                buffered = 0;
                            }
                        }
                    };
                    try {
                        for (const bytes of prefix) await transfer(bytes);
                        prefix.length = 0;
                        while (!done) {
                            const part = await read();
                            done = part.done;
                            if (!done) await transfer(part.value);
                        }
                        if (buffered) await write(buffer.subarray(0, buffered));
                    } finally {
                        close();
                    }
                },
            };
        } catch (error) {
            await close();
            throw error;
        }
    }

    function base64(bytes) {
        let binary = "";
        for (let start = 0; start < bytes.length; start += 8192) {
            binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
        }
        return btoa(binary);
    }

    function safeStem(stem) {
        let count = 0;
        let name = "";
        for (const character of stem) {
            if (/[/\\:\p{Cc}]/u.test(character)) continue;
            count += encoder.encode(character).byteLength;
            if (count > 240) break;
            name += character;
        }
        return name.replace(/^\.+/, "") || "chatgpt-conversation";
    }

    async function request(runtime, operation, fields, signal, onLateReply) {
        let reply;
        let pending;
        try {
            reply = await waitForSafari(() => {
                pending = runtime.sendMessage({ type: "loggpt.mobileExport", operation, ...fields });
                return pending;
            }, signal, operation === "save" ? 120_000 : SAFARI_REPLY_TIMEOUT);
        } catch (error) {
            if (onLateReply && pending) pending.then(onLateReply).catch(() => {});
            if (error?.name === "AbortError") throw error;
            if (error?.name === "TimeoutError") {
                throw new ExportError("timeout", operation === "save"
                    ? t("mobile_save_timeout", "Safari didn’t confirm the save. Check the destination in Files before retrying.")
                    : error.message);
            }
            throw new ExportError("interrupted", t("mobile_connection_lost", "LogGPT lost its connection to Safari. Reload the page and try again."));
        }
        if (!reply?.ok) throw new ExportError(reply?.code || "interrupted",
            reply?.message || t("mobile_export_unconfirmed", "Safari didn’t confirm the export. Reload this tab and try again."));
        return reply;
    }

    async function capture(runtime, stem, conversation, archive, signal, populate) {
        const send = (operation, fields) => request(runtime, operation, fields, signal);
        const cancel = id => request(runtime, "cancel", { id }).catch(() => {});
        checkAbort(signal);
        const name = safeStem(stem);
        const { id } = await request(runtime, "begin", { stem: name, archive }, signal, late => {
            if (late?.ok && late.id) return cancel(late.id);
        });
        const entryWriter = entry => {
            let offset = 0;
            let written = false;
            return {
                size: () => offset,
                write: async bytes => {
                    // An empty response still represents an actual file in the archive.
                    for (let start = 0; start < bytes.byteLength || (!written && start === 0); start += CHUNK_SIZE) {
                        checkAbort(signal);
                        const chunk = bytes.subarray(start, start + CHUNK_SIZE);
                        const reply = await send("append", { id, entry, offset, data: base64(chunk) });
                        if (reply.offset !== offset + chunk.byteLength) {
                            throw new ExportError("interrupted", t("mobile_write_unconfirmed", "LogGPT could not confirm the last write. Try the export again."));
                        }
                        written = true;
                        offset = reply.offset;
                    }
                },
                reset: async () => {
                    if (written) await send("resetArtifact", { id, index: Number(entry) });
                    offset = 0;
                    written = false;
                },
            };
        };

        const writeJSON = async (entry, value) => {
            const writer = entryWriter(entry);
            const json = JSON.stringify(value);
            for (let start = 0; start < json.length;) {
                let end = Math.min(start + 64 * 1024, json.length);
                const last = json.charCodeAt(end - 1);
                if (end < json.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
                await writer.write(encoder.encode(json.slice(start, end)));
                start = end;
            }
        };

        try {
            await writeJSON("conversation", conversation);
            if (archive) {
                const manifest = await populate(name, index => entryWriter(String(index)));
                await writeJSON("manifest", manifest);
            }
            checkAbort(signal);
            await send("finish", { id });
        } catch (error) {
            void cancel(id);
            throw error;
        }
    }

    globalThis.LogGPTMobileExport = Object.freeze({ readConversationJSON, fetchArtifact, openBody, capture, request, waitForSafari, ExportError });
})();
