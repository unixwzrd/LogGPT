// Source-specific capture adapters. Keep UI, ZIP creation and purchases outside this module.
(function () {
    "use strict";

    const DOT_FORMAT = "loggpt.dots";
    const DOT_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:~[a-f0-9]{32})?$/i;
    const CLAUDE_FORMAT = "loggpt.claude-visible";
    const CLAUDE_TURN = '[data-testid="user-message"], [data-testid="assistant-message"]';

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

    function loadVisibleClaude(source, { document, signal }) {
        checkAbort(signal);
        const column = document?.querySelector('main[data-testid="chat-column"]');
        if (!column) throw new Error("The Claude conversation isn't visible yet.");

        const messages = [];
        const counts = { generated_references: 0, uploaded_references: 0, files_saved: 0 };
        for (const turn of column.querySelectorAll(CLAUDE_TURN)) {
            checkAbort(signal);
            if (!rendered(turn) || turn.parentElement?.closest(CLAUDE_TURN)) continue;
            const role = turn.getAttribute("data-testid") === "user-message" ? "user" : "assistant";
            // The assistant container also includes UI labels and tool controls.
            const blocks = role === "user" ? [turn] : Array.from(turn.querySelectorAll(".standard-markdown"))
                .filter(block => rendered(block) && !block.parentElement?.closest(".standard-markdown"));
            const text = blocks.map(block => block.innerText.trim()).filter(Boolean).join("\n\n");
            const code_blocks = blocks.flatMap(block => Array.from(block.querySelectorAll("pre")))
                .filter(rendered)
                .map(pre => ({ text: (pre.querySelector("code") || pre).textContent }));
            const kind = role === "user" ? "uploaded" : "generated";
            const labels = kind === "uploaded"
                // Claude puts input attachment cards before the user message body.
                ? Array.from(turn.closest("article")?.querySelectorAll(
                    '[data-cds-card-body] [data-cds="CardLink"][role="button"], ' +
                    '[data-cds-tile-content] [data-cds="CardLink"][role="button"]'
                ) || []).filter(card => rendered(card) && (card.compareDocumentPosition(turn) & 4))
                    .map(card => card.innerText.trim() || card.querySelector("img[alt]")?.alt.trim())
                : Array.from(turn.querySelectorAll('[data-testid="file-card-block"]')).filter(rendered)
                    .map(card => card.querySelector('[data-testid="file-card-open"]')?.innerText.trim());
            const files = labels.filter(Boolean).map(visible_label => ({ visible_label, kind, status: "reference-only" }));
            if (!text && !files.length) continue;
            counts[`${kind}_references`] += files.length;
            messages.push({ role, text, ...(code_blocks.length ? { code_blocks } : {}), ...(files.length ? { files } : {}) });
        }
        if (!messages.length) throw new Error("No visible Claude messages were found.");
        return {
            format: CLAUDE_FORMAT,
            format_version: 1,
            conversation_id: source.id,
            title: column.querySelector('header[data-testid="chat-header"] h2')?.innerText.trim() || "Claude conversation",
            source: { provider: "claude", capture: "rendered-page", history_complete: null },
            artifact_counts: counts,
            messages,
        };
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
        return firstAction ? { container: header, before: firstAction } : null;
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
            if (conversation?.format === CLAUDE_FORMAT) return "claude";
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
            if (source.kind === "claude") return loadVisibleClaude(source, options);
            const adapter = adapters.find(item => item.kind === source.kind);
            if (!adapter) throw new Error("Unsupported conversation source.");
            return adapter.load(source, options);
        },
        findClaudeButtonHost,
        mediaConversation: conversation => conversation.format === DOT_FORMAT ? dotMediaConversation(conversation) : conversation,
    });
})();
