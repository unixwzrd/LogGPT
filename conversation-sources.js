// Source-specific capture adapters. Keep UI, ZIP creation and purchases outside this module.
(function () {
    "use strict";

    const DOT_FORMAT = "loggpt.dots";
    const t = globalThis.LogGPTText?.text || ((_, fallback) => fallback);
    const DOT_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:~[a-f0-9]{32})?$/i;
    const CLAUDE_UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
    const CLAUDE_CHAT_REQUEST = /^\/api\/organizations\/([a-f0-9-]+)\/chat_conversations\/([a-f0-9-]+)$/i;

    function checkAbort(signal) {
        if (signal?.aborted) {
            const error = new Error("Export cancelled.");
            error.name = "AbortError";
            throw error;
        }
    }

    function timestamp(value) {
        const time = Date.parse(value);
        if (!Number.isFinite(time)) throw new Error("Dots returned an invalid message timestamp.");
        return time / 1000;
    }

    function dotRole(message, members) {
        const member = members.find(item => item.account_user_id === message.account_user_id);
        if (member) return member.aeon_id ? "assistant" : "user";
        if (Array.isArray(message.raw_messages)) return "assistant";
        if (!message.account_user_id && message.role === "system") return "system";
        throw new Error("Dots returned a sender missing from room membership; export stopped to avoid misattribution.");
    }

    function dotAttachments(message, roomId) {
        return (message.content?.attachments || message.attachments || [])
            .filter(item => item.type === "file")
            .map(item => {
                const file = item.file || {};
                const id = item.file_id || file.file_id || file.id;
                if (typeof id !== "string" || !id) throw new Error("Dots returned a file without an identifier.");
                return {
                    id,
                    file_id: id,
                    name: file.name || id,
                    mime_type: file.mime_type || null,
                    asset_pointer: file.asset_pointer || null,
                    // Refresh expiring signed URLs through the room's file descriptor endpoint.
                    url: `/backend-api/messaging/rooms/${encodeURIComponent(roomId)}/files/${encodeURIComponent(id)}`,
                };
            });
    }

    function dotMediaConversation(conversation) {
        const mapping = Object.create(null);
        for (const message of conversation.messages) {
            if (message.deleted_at) continue;
            mapping[message.id] = {
                message: {
                    id: message.id,
                    author: { role: dotRole(message, conversation.room.members) },
                    content: { content_type: "text", parts: [] },
                    metadata: { attachments: dotAttachments(message, conversation.room.id) },
                },
            };
        }
        return { conversation_id: conversation.conversation_id, mapping };
    }

    async function loadDot(source, { requestJSON, signal, onProgress }) {
        const dot = await requestJSON(`/backend-api/tbo/${encodeURIComponent(source.id)}`);
        if (dot.id !== source.id || typeof dot.messaging_room_id !== "string" || !dot.messaging_room_id) {
            throw new Error("Dots returned unexpected conversation metadata.");
        }
        const base = `/backend-api/messaging/rooms/${encodeURIComponent(dot.messaging_room_id)}`;
        const room = await requestJSON(base);
        if (room.id !== dot.messaging_room_id || !Array.isArray(room.members)) {
            throw new Error("Dots returned unexpected room membership.");
        }
        const messages = new Map();
        const cursors = new Set();
        let before = null;
        let pages = 0;
        let complete = false;
        for (; pages < 1000;) {
            checkAbort(signal);
            const query = new URLSearchParams({ limit: "32" });
            if (before) query.set("before", before);
            const page = await requestJSON(`${base}/messages?${query}`);
            checkAbort(signal);
            pages += 1;
            if (!Array.isArray(page.items)) throw new Error("Dots returned an unexpected message page.");
            if (!page.items.length) {
                if (page.prev_cursor) throw new Error("Dots returned an empty page with more history; export stopped.");
                complete = true;
                break;
            }
            let added = 0;
            for (const message of page.items) {
                if (typeof message.id !== "string" || !message.id) throw new Error("Dots returned a message without an identifier.");
                timestamp(message.created_at);
                dotRole(message, room.members);
                if (!messages.has(message.id)) {
                    added += 1;
                    messages.set(message.id, message);
                }
            }
            const next = page.prev_cursor || page.items[0].id;
            if (!added || typeof next !== "string" || cursors.has(next)) {
                throw new Error("Dots history pagination stopped making progress; no partial export was saved.");
            }
            cursors.add(next);
            before = next;
            onProgress?.({ phase: "collecting", messageCount: messages.size, pages });
        }
        if (!complete) throw new Error("Dots history exceeded the export pagination limit; no partial export was saved.");
        checkAbort(signal);
        const ordered = [...messages.values()].sort((a, b) => timestamp(a.created_at) - timestamp(b.created_at));
        return {
            format: DOT_FORMAT,
            format_version: 1,
            title: dot.display_name || "Dot conversation",
            conversation_id: room.id,
            create_time: ordered.length ? timestamp(ordered[0].created_at) : timestamp(dot.created_at),
            update_time: ordered.length ? Math.max(...ordered.map(m => timestamp(m.updated_at || m.created_at))) : timestamp(dot.updated_at),
            source: {
                kind: "dots",
                scope: "main_timeline",
                exported_at: new Date().toISOString(),
                history_complete: true,
                history_pages: pages,
                excluded: ["linked_task_histories", "nested_reply_histories"],
            },
            dot: {
                id: dot.id,
                display_name: dot.display_name,
                active_root_thread_id: dot.active_root_thread_id || null,
            },
            room: { id: room.id, members: room.members },
            // Preserve source records, including original roles, replies, widgets and task references.
            messages: ordered,
        };
    }

    function rendered(element) {
        return !element.closest('[hidden], [aria-hidden="true"], [inert]') && element.getClientRects().length > 0;
    }

    function positiveInteger(text) {
        if (!/^[1-9][0-9]*$/.test(text ?? "")) return null;
        const value = Number(text);
        return Number.isSafeInteger(value) ? value : null;
    }

    function observedClaudeRequest(id, resources) {
        // Use only a full-tree read already made by this page, for this chat.
        // Never derive an organization from a cookie or follow redirects.
        for (let index = resources.length - 1; index >= 0; index--) {
            const resource = resources[index];
            if (!["fetch", "xmlhttprequest"].includes(resource.initiatorType)) continue;
            let url;
            try { url = new URL(resource.name); } catch (_error) { continue; }
            if (url.origin !== "https://claude.ai" || url.username || url.password) continue;
            const match = url.pathname.match(CLAUDE_CHAT_REQUEST);
            if (!match || !CLAUDE_UUID.test(match[1]) || match[2] !== id) continue;
            if (url.searchParams.get("tree")?.toLowerCase() !== "true" ||
                url.searchParams.get("rendering_mode") !== "messages" ||
                url.searchParams.get("render_all_tools")?.toLowerCase() !== "true") continue;
            // A full tree can still request only the latest message bodies.
            // Keep Claude's other rendering options, but not its viewport limits.
            url.searchParams.delete("bodies");
            url.searchParams.delete("bodies_limit");
            url.hash = "";
            return url.href;
        }
        return null;
    }

    function claudeView(document) {
        const column = document?.querySelector('main[data-testid="chat-column"]');
        const rows = Array.from(column?.querySelectorAll("article[data-transcript-row]") || []).filter(rendered);
        const turns = new Set();
        const totals = new Set();
        for (const row of rows) {
            if (row.getAttribute("data-perf-row-streaming") === "true") {
                throw new Error(t("claude_responding", "Claude is still responding. Try again after it finishes."));
            }
            const count = positiveInteger(row.getAttribute("data-message-count"));
            if (count) totals.add(count);
            const id = row.getAttribute("data-of");
            if (CLAUDE_UUID.test(id || "")) turns.add(id);
        }
        return { turns, total: totals.size === 1 ? totals.values().next().value : null };
    }

    function validateClaudeTree(data, id, view) {
        const incomplete = () => new Error(t("claude_incomplete", "LogGPT couldn’t verify the full Claude conversation. No partial export was saved. Reload the chat and try again."));
        if (data?.uuid !== id || !Array.isArray(data.chat_messages) || !data.chat_messages.length ||
            data.has_more || data.next_cursor || data.pagination?.has_more || data.pagination?.next_cursor) throw incomplete();
        const bodies = data.body_load;
        if (bodies?.has_older || bodies?.has_newer || bodies?.omitted_message_uuids?.length) throw incomplete();

        const nodes = new Map();
        for (const message of data.chat_messages) {
            if (!CLAUDE_UUID.test(message?.uuid || "") || nodes.has(message.uuid) ||
                message.parent_message_uuid !== null && !CLAUDE_UUID.test(message.parent_message_uuid || "")) throw incomplete();
            // Missing replies can have valid IDs and truncated:false. Tool-only
            // responses and file-only prompts, on the other hand, are valid.
            if (!message.text?.trim() && !message.content?.length &&
                !message.files?.length && !message.attachments?.length && !message.sync_sources?.length) throw incomplete();
            nodes.set(message.uuid, message);
        }

        // Claude's root can point to a UUID not included in the response. A root
        // starting at index zero is required; accepting a dangling mid-chat node
        // as the root would pass off a truncated response as the whole transcript.
        const roots = [];
        const children = new Map();
        for (const message of nodes.values()) {
            const parent = message.parent_message_uuid;
            if (!nodes.has(parent)) roots.push(message);
            else if (children.has(parent)) children.get(parent).push(message.uuid);
            else children.set(parent, [message.uuid]);
        }
        if (roots.length !== 1 || roots[0].index !== 0 || !nodes.has(data.current_leaf_message_uuid)) throw incomplete();

        // Validate the entire tree, including retained alternate branches.
        const connected = [roots[0].uuid];
        for (let index = 0; index < connected.length; index++) {
            for (const child of children.get(connected[index]) || []) connected.push(child);
        }
        if (connected.length !== nodes.size) throw incomplete();

        const active = new Set();
        let current = data.current_leaf_message_uuid;
        while (nodes.has(current)) {
            active.add(current);
            current = nodes.get(current).parent_message_uuid;
        }
        if ((view.total !== null && active.size < view.total) ||
            [...view.turns].some(turn => !active.has(turn))) throw incomplete();
        return data;
    }

    // Keep the observed organization out of the native JSON and the archive.
    const claudeFileEndpoints = new WeakMap();

    async function loadClaude(source, { document, resources, requestJSON, signal }) {
        checkAbort(signal);
        claudeView(document);
        const url = observedClaudeRequest(source.id, resources || []);
        if (!url) {
            throw new Error(t("claude_reload_request", "LogGPT couldn’t find Claude’s full conversation request. Reload this chat, wait for it to finish loading, then try again."));
        }
        const data = await requestJSON(url);
        checkAbort(signal);
        validateClaudeTree(data, source.id, claudeView(document));
        const endpoint = new URL(url);
        const org = endpoint.pathname.match(CLAUDE_CHAT_REQUEST)[1];
        endpoint.search = "";
        endpoint.pathname = endpoint.pathname.replace("/chat_conversations/", "/conversations/") + "/wiggle/download-file";
        claudeFileEndpoints.set(data, { endpoint: endpoint.href, org });
        return data;
    }

    function claudeArtifacts(conversation) {
        const { endpoint, org } = claudeFileEndpoints.get(conversation) || {};
        const entries = new Map();
        for (const message of conversation.chat_messages) {
            const uploaded = message.sender === "human";
            const add = (id, originalFilename, contentType, mimeType, extra) => {
                if (entries.has(id)) return;
                entries.set(id, {
                    provider: "claude", canonicalId: id, originalFilename, contentType,
                    mimeType, declaredMimeType: mimeType, turnId: message.uuid, messageId: message.uuid,
                    role: uploaded ? "user" : "assistant", origin: uploaded ? "uploaded" : "generated",
                    ...extra,
                });
            };
            // Only file records from this conversation, never paths from prose or tool commands.
            const file = (path, mimeType, size) => {
                const prefix = uploaded ? "/mnt/user-data/uploads/" : "/mnt/user-data/outputs/";
                if (typeof path !== "string" || !path.startsWith(prefix)) return;
                const name = path.slice(prefix.length);
                if (!name || /[\\/\x00-\x1f]|%[0-9a-f]{2}/i.test(name) || /^\.+$/.test(name)) return;
                const url = endpoint && new URL(endpoint);
                url?.searchParams.set("path", path);
                add("claude:" + path, name, "file", mimeType, {
                    assetPointer: path, claudeURL: url?.href, expectedSize: size,
                });
            };
            if (uploaded) {
                for (const item of message.files || []) {
                    if (item.path) {
                        file(item.path, item.mime_type || item.file_type, item.size_bytes);
                        continue;
                    }
                    // Native image/document uploads have no sandbox path. Only accept
                    // the original belonging to this file and the observed chat's org.
                    const id = item.file_uuid || item.uuid;
                    if (!CLAUDE_UUID.test(id || "") || (item.uuid && item.uuid !== id)) continue;
                    const image = item.file_kind === "image";
                    if (!image && item.file_kind !== "document") continue;
                    const asset = image ? item.original_asset : item.document_asset;
                    const expected = image ? "/api/organizations/" + org + "/files/" + id + "/contents"
                        : "/api/" + org + "/files/" + id + "/document_pdf";
                    const original = org && asset?.file_variant === "original" && asset.url === expected;
                    const name = typeof item.file_name === "string" && item.file_name || id;
                    const pdf = !image && /\.pdf$/i.test(name);
                    add("claude:file:" + id, name, "file", image ? item.media_type : "application/pdf", {
                        claudeURL: original && (image || pdf) ? new URL(expected, endpoint).href : undefined,
                        expectedSize: item.size_bytes,
                    });
                }
                for (const [index, item] of (message.attachments || []).entries()) {
                    const id = item.id || message.uuid + ":" + index;
                    const name = item.file_name || "attachment.txt";
                    const plain = typeof item.extracted_content === "string" && /^text\//i.test(item.file_type);
                    add("claude:attachment:" + id, plain ? name : name + ".txt", "extracted_text",
                        plain ? item.file_type : "text/plain", { inlineText: item.extracted_content });
                }
                continue;
            }
            if (message.sender !== "assistant") continue;
            for (const [index, block] of (message.content || []).entries()) {
                if (block.type === "tool_result" && block.name === "present_files" && Array.isArray(block.content)) {
                    for (const item of block.content) {
                        if (item.type === "local_resource") file(item.file_path, item.mime_type);
                    }
                } else if (block.type === "tool_use" && block.name === "visualize:show_widget" &&
                    typeof block.input?.widget_code === "string" && block.input.widget_code) {
                    // Preserve source as inert text; no widget code or dependencies run during export.
                    add("claude:widget:" + message.uuid + ":" + index,
                        String(block.input.title || "widget").slice(0, 150) + ".html.txt", "widget_code", "text/plain",
                        { inlineText: block.input.widget_code });
                }
            }
        }
        return Array.from(entries.values());
    }

    function findClaudeButtonHost(root) {
        const column = root.querySelector?.('main[data-testid="chat-column"]');
        const header = column?.querySelector('header[data-testid="chat-header"]');
        if (!header || !rendered(header)) return null;
        // Match the first visible right-side action, not a label or a fixed position.
        const firstAction = Array.from(header.querySelectorAll(
            ':scope > button[data-testid="wiggle-controls-actions-toggle"], ' +
            ':scope > button[data-testid="wiggle-controls-actions-share"], ' +
            ':scope > button[data-testid="side-panel-toggle"]'
        )).find(rendered);
        // The canvas can hide every action. Keep the button in the chat
        // header's flex layout so it follows the divider without covering tabs.
        return firstAction
            ? { container: header, before: firstAction }
            : { container: header, before: null, alignEnd: true };
    }

    const adapters = [
        {
            kind: "dots",
            match(path) {
                const match = path.match(/^\/dots\/([^/]+)\/?$/);
                return match && DOT_ID.test(match[1]) ? match[1] : null;
            },
            load: loadDot,
        },
        {
            kind: "chatgpt",
            match: path => path.match(/(?:^|\/)c\/([A-Za-z0-9_-]+)(?:\/|$)/)?.[1] || null,
            load: (source, { requestJSON }) => requestJSON(`/backend-api/conversation/${encodeURIComponent(source.id)}`),
        },
    ];

    globalThis.LogGPTSources = Object.freeze({
        origin(conversation) {
            if (conversation?.format === "loggpt.claude-visible" ||
                Array.isArray(conversation?.chat_messages) && CLAUDE_UUID.test(conversation.uuid || "")) return "claude";
            if (conversation?.format === DOT_FORMAT) return "dot";
            if (!conversation?.mapping || typeof conversation.mapping !== "object" || conversation.format) return null;
            // Native markers observed in the paired ChatGPT/Work exports. Do not
            // infer origin from a title, model slug, account type, or current URL.
            if (conversation.conversation_origin === "tpp") return "work";
            if (conversation.conversation_origin === null) return "chat";
            return null;
        },
        resolve(location) {
            if (location.hostname === "claude.ai") {
                const id = location.pathname.match(/^\/chat\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i)?.[1];
                return id ? { kind: "claude", id } : null;
            }
            if (location.hostname !== "chatgpt.com" && !location.hostname.endsWith(".chatgpt.com")) return null;
            for (const adapter of adapters) {
                const id = adapter.match(location.pathname);
                if (id) return { kind: adapter.kind, id };
            }
            return null;
        },
        async load(source, options) {
            if (source.kind === "claude") return loadClaude(source, options);
            const adapter = adapters.find(item => item.kind === source.kind);
            if (!adapter) throw new Error("Unsupported conversation source.");
            return adapter.load(source, options);
        },
        findClaudeButtonHost,
        claudeArtifacts,
        mediaConversation: conversation => conversation.format === DOT_FORMAT ? dotMediaConversation(conversation) : conversation,
    });
})();
