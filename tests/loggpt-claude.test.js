"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const { LogGPTSources: sources } = vm.runInNewContext(
    `${fs.readFileSync("conversation-sources.js", "utf8")}\n;globalThis`, { URL },
);
const path = "/chat/11111111-1111-4111-8111-111111111111";
const location = { hostname: "claude.ai", pathname: path };
const source = sources.resolve(location);

function node({ text = "", id = "", hidden = false, selects = {}, groups = {} } = {}) {
    return {
        innerText: text,
        textContent: text,
        getAttribute(name) { return name === "data-testid" ? id : null; },
        getClientRects() { return hidden ? [] : [{}]; },
        closest() { return hidden ? this : null; },
        querySelector(selector) { return selects[selector] || null; },
        querySelectorAll(selector) { return groups[selector] || []; },
    };
}

test("Claude matching is limited to one private conversation route on claude.ai", () => {
    assert.equal(source?.kind, "claude");
    assert.equal(sources.resolve({ ...location, pathname: `${path}/` })?.id, source.id);
    for (const pathname of ["/new", "/chat", "/chat/settings", `${path}/extra`, path.replace("/chat/", "/share/")]) {
        assert.equal(sources.resolve({ ...location, pathname }), null);
    }
    assert.equal(sources.resolve({ ...location, hostname: "claude.ai.example.net" }), null);
});

const org = "22222222-2222-4222-8222-222222222222";
const requestPath = "/api/organizations/" + org + "/chat_conversations/" + source.id;
const query = "tree=True&rendering_mode=messages&render_all_tools=true";
const requestURL = "https://claude.ai" + requestPath + "?" + query;
const observed = name => ({ name, initiatorType: "fetch" });
const messageID = i => "10000000-0000-4000-8000-" + String(i).padStart(12, "0");
const rootPlaceholder = "33333333-3333-4333-8333-333333333333";

function nativeChat(length = 12) {
    return {
        uuid: source.id,
        name: "Claude fixture",
        created_at: "2026-12-15T01:20:00Z",
        updated_at: "2026-12-16T02:20:00Z",
        current_leaf_message_uuid: messageID(length),
        chat_messages: Array.from({ length }, (_, index) => ({
            uuid: messageID(index + 1),
            created_at: new Date(Date.parse("2026-12-15T01:20:00Z") + index * 1000).toISOString(),
            index,
            parent_message_uuid: index ? messageID(index) : rootPlaceholder,
            sender: index % 2 ? "assistant" : "human",
            content: [{ type: "text", text: "Synthetic message " + (index + 1) }],
        })),
    };
}

function view(first, last, total, streaming = false) {
    const rows = Array.from({ length: last - first + 1 }, (_, offset) => ({
        ...node(),
        getAttribute(name) {
            return {
                "data-of": messageID(first + offset),
                "data-message-count": String(total),
                "data-perf-row-streaming": String(streaming),
            }[name] || null;
        },
    }));
    return node({ selects: {
        'main[data-testid="chat-column"]': node({ groups: { "article[data-transcript-row]": rows } }),
    } });
}

async function capture(data, options = {}) {
    return sources.load(source, {
        document: view(6, 12, 12),
        resources: [observed(requestURL)],
        requestJSON: async url => {
            assert.equal(url, requestURL);
            return data;
        },
        ...options,
    });
}

test("one Claude read returns all 12 native turns even when only seven are rendered", async () => {
    const data = nativeChat();
    data.chat_messages[7].content.push({ type: "tool_use", input: { widget_code: "<svg></svg>" } });
    data.chat_messages[4].attachments = [{ id: "test-upload" }];
    const alternate = { ...data.chat_messages[8], uuid: messageID(30), parent_message_uuid: messageID(8) };
    data.chat_messages.push(alternate);
    let requests = 0;
    const exported = await capture(data, {
        requestJSON: async url => {
            assert.equal(url, requestURL);
            requests++;
            return data;
        },
    });
    assert.strictEqual(exported, data, "Keep the native fields and exact provider records");
    assert.equal(requests, 1);
    assert.equal(exported.chat_messages.length, 13, "Preserve alternate branches as well as the active 12-turn path");
    assert.equal(sources.origin(exported), "claude");
});

test("long Claude history does not depend on the visible page window", async () => {
    const payload = nativeChat(2000);
    const result = await capture(payload, { document: view(1994, 2000, 2000) });
    assert.strictEqual(result, payload);
});

test("Claude removes body window limits even if Safari retained only the latest request", async () => {
    const data = nativeChat(26);
    const full = requestURL + "&include_inline_comparison=true";
    const windowed = observed(full + "&bodies=window&bodies_limit=8");
    for (const resources of [[observed(full), windowed], [windowed]]) {
        const requests = [];
        const result = await capture(data, {
            document: view(10, 26, 26),
            resources,
            requestJSON: async url => { requests.push(url); return data; },
        });
        assert.deepEqual(requests, [full]);
        assert.strictEqual(result, data);
    }
});

test("a complete Claude tree with seven omitted assistant bodies is not a complete export", async () => {
    const data = nativeChat(26);
    const omitted = data.chat_messages.filter(m => m.sender === "assistant" && m.index < 14);
    data.body_load = {
        requested: "window", served: "window", limit: 8, has_older: true,
        omitted_message_uuids: omitted.map(m => m.uuid),
    };
    const check = () => capture(data, { document: view(10, 26, 26) });
    for (const m of omitted) Object.assign(m, { content: [], text: "", truncated: false });
    await assert.rejects(check(), /No partial export was saved/);
    delete data.body_load;
    await assert.rejects(check(), /No partial export was saved/);
    for (const m of omitted) m.content = [{ type: "tool_use", input: { widget_code: "<svg/>" } }];
    for (const flag of [{ has_older: true }, { has_newer: true }, { omitted_message_uuids: [omitted[0].uuid] }]) {
        data.body_load = flag;
        await assert.rejects(check(), /No partial export was saved/);
    }
    data.body_load = { has_older: false, omitted_message_uuids: [] };
    assert.strictEqual(await check(), data, "A tool-only turn is not an empty placeholder");
});

test("does not request another chat, host, a non-tree response, or a URL with login data", async () => {
    const invalid = [
        observed(requestURL.replace("claude.ai", "claude.ai.example.test")),
        observed(requestURL.replace("https://", "https://user@")),
        observed(requestURL.replace(source.id, messageID(50))),
        observed(requestURL.replace("tree=True", "tree=False")),
        observed(requestURL.replace("&render_all_tools=true", "")),
        observed(requestURL.replace(org, "organization")),
        { ...observed(requestURL), initiatorType: "img" },
    ];
    await assert.rejects(capture(nativeChat(), {
        resources: invalid,
        requestJSON() { assert.fail("No request should be made"); },
    }), /couldn’t find Claude’s full conversation request/);

    const data = nativeChat();
    await capture(data, { resources: [observed(requestURL), ...invalid] });
});

test("rejects partial, disconnected, mismatched, or wrong-branch Claude responses", async () => {
    const mutations = [
        data => { data.chat_messages.splice(0, 5); },
        data => { data.chat_messages.splice(4, 1); },
        data => { data.chat_messages[11].parent_message_uuid = messageID(12); },
        data => { data.chat_messages.push(data.chat_messages[0]); },
        data => { data.current_leaf_message_uuid = messageID(11); },
        data => { data.current_leaf_message_uuid = messageID(13); },
        data => { data.uuid = messageID(50); },
        data => { data.pagination = { has_more: true }; },
        data => { data.next_cursor = "next"; },
    ];
    for (const mutate of mutations) {
        const data = nativeChat();
        mutate(data);
        await assert.rejects(capture(data), /No partial export was saved/);
    }
    await assert.rejects(capture(nativeChat(), { document: view(6, 12, 13) }), /No partial export was saved/);
    await assert.rejects(capture(nativeChat(), { document: view(7, 13, 12) }), /No partial export was saved/);
});

test("cancelled or streaming Claude captures do not save a native response", async () => {
    const controller = new AbortController();
    await assert.rejects(capture(nativeChat(), {
        signal: controller.signal,
        requestJSON() { controller.abort(); return nativeChat(); },
    }), { name: "AbortError" });

    await assert.rejects(capture(nativeChat(), {
        document: view(6, 12, 12, true),
        requestJSON() { assert.fail("A streaming transcript should not be fetched"); },
    }), /still responding/);
});

test("Mac exporter uses the signed-in page without token handling and names the native JSON", async () => {
    const controller = new AbortController();
    const data = nativeChat();
    let reads = 0;
    const context = vm.createContext({
        __LOGGPT_TEST_MODE__: true,
        URL, Blob, AbortController, setTimeout, clearTimeout,
        location,
        document: view(6, 12, 12),
        performance: { getEntriesByType: () => [observed(requestURL)] },
        fetch: async (url, options) => {
            assert.equal(url, requestURL);
            assert.equal(options.mode, "same-origin");
            assert.equal(options.credentials, "same-origin");
            assert.equal(options.redirect, "error");
            assert.equal(options.headers.Authorization, undefined);
            reads++;
            return new Response(JSON.stringify(data));
        },
    });
    for (const file of ["localization.js", "conversation-sources.js", "LogGPT-conv-export.js"]) {
        vm.runInContext(fs.readFileSync(file, "utf8"), context);
    }
    const api = context.__LOGGPT_TEST_API__;
    const conversation = await api.getClaudeConversation(source, controller.signal);
    assert.equal(reads, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(conversation)), data);
    assert.equal(api.buildExportStem(source.id, conversation), "2026-12-15-2026-12-16-claude-fixture-claude");
});

function plusFixture() {
    const data = nativeChat();
    const upload = "/mnt/user-data/uploads/sales.csv";
    const output = "/mnt/user-data/outputs/report.pdf";
    data.chat_messages[0].files = [{ path: upload, size_bytes: 3 }];
    data.chat_messages[0].attachments = [{ id: "snippet", file_name: "test.js.txt", file_type: "text/plain", extracted_content: "code" }];
    const resource = file_path => ({ type: "local_resource", file_path, mime_type: "application/pdf" });
    data.chat_messages[1].content.push(
        { type: "tool_result", name: "present_files", content: [
            resource(output), resource(output), resource(upload), resource("/mnt/user-data/outputs/../secret"),
            resource("https://example.com/foo"), resource("/mnt/user-data/outputs/%2e%2e%2fsecret"),
        ] },
        { type: "tool_use", name: "visualize:show_widget", input: { title: "Chart", widget_code: "<script>throw 1</script>" } },
    );
    const requests = [];
    const context = vm.createContext({
        __LOGGPT_TEST_MODE__: true,
        URL, Blob, TextEncoder, TextDecoder, AbortController, setTimeout, clearTimeout,
        crypto: require("node:crypto").webcrypto, location, document: view(6, 12, 12),
        performance: { getEntriesByType: () => [observed(requestURL)] },
        async fetch(url, options) {
            if (url === requestURL) return Response.json(data);
            const u = new URL(url);
            requests.push([u.origin, u.pathname, u.searchParams.get("path"), options.mode, options.credentials, options.redirect, options.headers]);
            return new Response(u.searchParams.get("path") === upload ? "csv" : "%PDF-test");
        },
    });
    for (const file of ["localization.js", "conversation-sources.js", "LogGPT-conv-export.js"]) {
        vm.runInContext(fs.readFileSync(file, "utf8"), context);
    }
    return { api: context.__LOGGPT_TEST_API__, requests, context, upload, output, data };
}

test("Claude Plus captures original image and PDF records without paths, never thumbnails or unrelated URLs", async () => {
    const { api, context, data } = plusFixture();
    const signal = new AbortController().signal;
    const png = "/api/organizations/" + org + "/files/" + messageID(60) + "/contents";
    const pdf = "/api/" + org + "/files/" + messageID(61) + "/document_pdf";
    const image = (n, url) => ({
        file_kind: "image", file_name: "demo.png", file_uuid: messageID(n), uuid: messageID(n),
        original_asset: { file_variant: "original", url }, thumbnail_url: "/thumbnail",
        size_bytes: 4, media_type: "image/png",
    });
    data.chat_messages[0].files = [
        image(60, png), image(60, png),
        { file_kind: "document", file_uuid: messageID(61), file_name: "summary.pdf", size_bytes: 9,
          document_asset: { file_variant: "original", url: pdf } },
        image(62, png), image(63, "https://example.org/image"),
        image(64, png.replace(org, messageID(65)).replace(messageID(60), messageID(64))),
        image(66, png.replace(messageID(60), messageID(66)).replace("contents", "thumbnail")),
    ];
    data.chat_messages[0].attachments = [];
    const conversation = await api.getClaudeConversation(source, signal);
    const entries = api.scanConversationMedia(conversation);
    const calls = [];
    context.fetch = async (url, options) => {
        calls.push([url, options.credentials, options.mode, options.redirect]);
        return url.endsWith("/contents") ? new Response(new Uint8Array([137,80,78,71])) : new Response("%PDF-test");
    };
    const { downloaded, manifest } = await api.collectArchiveEntries("demo", conversation, entries, undefined,
        { includeGenerated: false, includeUploaded: true }, { signal });
    assert.deepEqual(calls, [png, pdf].map(path => ["https://claude.ai" + path, "same-origin", "same-origin", "error"]));
    assert.deepEqual(Array.from(downloaded, file => file.path),
        ["demo/artifacts/uploaded/demo.png", "demo/artifacts/uploaded/summary.pdf"]);
    assert.equal(manifest.artifacts.filter(item => item.download_status === "failed").length, 4);
    assert.ok(!JSON.stringify(manifest).includes(org));
});

test("Claude Plus counts only presented files, uploads and widgets and fetches only selected categories", async () => {
    for (const uploaded of [true, false]) {
        const { api, requests, upload, output } = plusFixture();
        const signal = new AbortController().signal;
        const conversation = await api.getClaudeConversation(source, signal);
        const original = JSON.stringify(conversation);
        const entries = api.scanConversationMedia(conversation);
        assert.deepEqual({ ...api.getArtifactCounts(entries) }, { total: 4, generated: 2, uploaded: 2 });
        assert.equal(requests.length, 0);
        const { downloaded, manifest } = await api.collectArchiveEntries("demo", conversation, entries, undefined,
            { includeGenerated: !uploaded, includeUploaded: uploaded }, { signal });
        assert.deepEqual(requests, [["https://claude.ai", "/api/organizations/" + org + "/conversations/" +
            source.id + "/wiggle/download-file", uploaded ? upload : output, "same-origin", "same-origin", "error", undefined]]);
        assert.equal(manifest.conversation_id, source.id);
        assert.equal(manifest.conversation_title, conversation.name);
        assert.equal(manifest.artifacts.filter(item => item.download_status === "skipped_by_user").length, 2);
        assert.equal(downloaded.length, 2);
        assert.equal(Buffer.from(downloaded[1].data).toString(), uploaded ? "code" : "<script>throw 1</script>");
        assert.ok(downloaded[1].path.endsWith(uploaded ? "test.js.txt" : "Chart.html.txt"));
        assert.equal(JSON.stringify(conversation), original);
        assert.ok(!JSON.stringify(manifest).includes(org));
    }
});

test("Claude mobile capture streams selected files to native storage and rejects truncated data", async () => {
    require("../localization.js");
    require("../mobile-export.js");
    const mobile = globalThis.LogGPTMobileExport;
    const { api, context, data, upload } = plusFixture();
    context.LogGPTMobileExport = mobile;
    const signal = new AbortController().signal;
    const conversation = await api.getClaudeConversation(source, signal);
    const entries = api.scanConversationMedia(conversation);
    const parts = new Map();
    const runtime = {
        async sendMessage({ operation, entry, offset, data, index }) {
            if (operation === "begin") return { ok: true, id: "test" };
            if (operation === "resetArtifact") parts.delete(String(index));
            if (operation !== "append") return { ok: true };
            const bytes = Buffer.from(data, "base64");
            assert.ok(bytes.length <= 256 * 1024);
            assert.equal(parts.get(entry)?.length || 0, offset);
            parts.set(entry, Buffer.concat([parts.get(entry) || Buffer.alloc(0), bytes]));
            return { ok: true, offset: offset + bytes.length };
        },
    };
    const pdf = Buffer.alloc(300000, 65);
    context.fetch = async url => {
        const response = new Response(new URL(url).searchParams.get("path") === upload ? "csv" : pdf);
        response.blob = () => assert.fail("Mobile downloads must stream");
        return response;
    };
    const capture = () => mobile.capture(runtime, "demo", conversation, true, signal, async (name, writerForArtifact) => {
        const { manifest, downloaded } = await api.collectArchiveEntries(name, conversation, entries, undefined,
            { includeGenerated: true, includeUploaded: true }, { signal, writerForArtifact });
        assert.equal(downloaded.length, 0);
        return manifest;
    });
    await capture();
    const manifest = JSON.parse(parts.get("manifest"));
    assert.equal(manifest.conversation_id, data.uuid);
    assert.deepEqual(manifest.artifacts.map(item => item.download_status), Array(4).fill("downloaded"));
    const files = manifest.artifacts.map((_, i) => parts.get(String(i)));
    assert.ok(files.some(bytes => bytes.equals(pdf)));
    assert.ok(files.some(bytes => bytes.toString() === "csv"));
    assert.ok(files.some(bytes => bytes.toString() === "<script>throw 1</script>"));
    const text = entries.find(entry => entry.inlineText === "code");
    text.inlineText = "";
    parts.clear();
    context.fetch = async () => new Response("short");
    await capture();
    assert.equal(parts.get(String(entries.indexOf(text))).length, 0);
    const failed = JSON.parse(parts.get("manifest")).artifacts.findIndex(item => item.download_status === "failed");
    assert.notEqual(failed, -1);
    assert(!parts.has(String(failed)));
    context.fetch = async () => new Response("{}", { headers: { "content-length": "20000000" } });
    await assert.rejects(api.getClaudeConversation(source, signal), { code: "conversationLimit" });
});

test("Claude Plus toolbar reaches the artifact picker before any download and respects Cancel", async () => {
    const { api, context, requests } = plusFixture();
    const elements = new Map();
    const element = () => ({
        style: {}, setAttribute() {}, appendChild() {}, remove() {}, closest() { return this; },
        addEventListener(type, listener) { this[type] = listener; },
        querySelectorAll() { return []; },
        querySelector(selector) {
            assert.ok(this.innerHTML.includes('id="' + selector.slice(1) + '"'));
            if (!elements.has(selector)) elements.set(selector, element());
            return elements.get(selector);
        },
    });
    let panel;
    Object.assign(context.document, {
        body: element(), getElementById: () => null,
        createElement(tag) {
            assert.notEqual(tag, "a", "No download until the user chooses");
            return (panel = element());
        },
    });
    context.browser = {
        runtime: { getManifest: () => ({ name: "LogGPT Plus Dev" }) },
        storage: { local: { get: async () => ({}) } },
    };
    const alerts = [];
    context.window = { alert: message => alerts.push(message) };
    api.handleToolbarDownload({ type: "loggpt.downloadCurrentConversation" }, {}, reply => assert.equal(reply.started, true));
    for (let i = 0; i < 50 && !elements.has("#loggpt-export-cancel") && !alerts.length; i++) {
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.deepEqual(alerts, []);
    assert.match(panel.innerHTML, /4 total artifacts: 2 generated, 2 uploaded/);
    assert.equal(elements.get("#loggpt-include-generated").checked, true);
    assert.equal(elements.get("#loggpt-include-uploaded").checked, true);
    elements.get("#loggpt-export-cancel").click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests, []);
    assert.deepEqual(alerts, []);
});

test("Claude Plus reports unavailable files without falling back to ChatGPT or packaging an error page", async () => {
    const { api, context } = plusFixture();
    const signal = new AbortController().signal;
    const entries = api.scanConversationMedia(await api.getClaudeConversation(source, signal));
    const calls = [];
    context.fetch = async url => {
        calls.push(url);
        return new Response("<html>login</html>", { headers: { "Content-Type": "text/html" } });
    };
    const result = await api.fetchMediaEntry(entries[2], undefined, signal);
    assert.equal(result.downloadStatus, "failed");
    assert.equal(result.blob, null);
    assert.deepEqual(calls, [entries[2].claudeURL]);
});

test("Claude keeps one button in the chat header while the canvas hides and restores actions", () => {
    const files = node();
    const share = node();
    const hidden = node({ hidden: true });
    const selector = ':scope > button[data-testid="wiggle-controls-actions-toggle"], ' +
        ':scope > button[data-testid="wiggle-controls-actions-share"], ' +
        ':scope > button[data-testid="side-panel-toggle"]';
    const actions = [hidden, files, share];
    const header = node({ groups: { [selector]: actions } });
    const column = node({ selects: { 'header[data-testid="chat-header"]': header } });
    const document = node({ selects: { 'main[data-testid="chat-column"]': column } });
    const button = { id: "loggpt-download-btn", style: {} };
    document.getElementById = id => id === button.id ? button : null;
    files.parentElement = share.parentElement = header;
    let insertions = 0;
    header.insertBefore = (element, before) => {
        assert.strictEqual(element, button);
        insertions++;
        element.parentElement = header;
        element.nextSibling = before;
    };
    const context = vm.createContext({ __LOGGPT_TEST_MODE__: true, location, document });
    for (const file of ["localization.js", "conversation-sources.js", "LogGPT-conv-export.js"]) {
        vm.runInContext(fs.readFileSync(file, "utf8"), context);
    }
    const inject = () => context.__LOGGPT_TEST_API__.injectDownloadButton(document);
    assert.equal(sources.findClaudeButtonHost(document)?.container, header);
    assert.equal(sources.findClaudeButtonHost(document)?.before, files);
    assert.equal(inject(), true);
    assert.strictEqual(button.nextSibling, files);
    actions.splice(0, actions.length, hidden);
    assert.equal(inject(), true);
    assert.strictEqual(button.parentElement, header);
    assert.strictEqual(button.nextSibling, null);
    assert.equal(button.style.marginInlineStart, "auto");
    actions.length = 0;
    assert.equal(inject(), true);
    assert.equal(insertions, 2, "Resizing must not reinsert a settled button");
    actions.push(hidden, share);
    assert.equal(inject(), true);
    assert.strictEqual(button.nextSibling, share);
    assert.equal(button.style.marginInlineStart, "");
    actions.unshift(files);
    assert.equal(inject(), true);
    assert.strictEqual(button.nextSibling, files);
    header.getClientRects = () => [];
    assert.equal(sources.findClaudeButtonHost(document), null);
    assert.equal(sources.findClaudeButtonHost(node()), null);
});

test("Safari extensions on Mac, iPhone and iPad request only the exact Claude origin", () => {
    const permission = "https://claude.ai/*";
    for (const path of ["manifest-v3.json", "LogGPT/LogGPT Plus Extension/Resources/manifest.json", "LogGPT/Mobile/Resources/manifest.json"]) {
        const manifest = JSON.parse(fs.readFileSync(path, "utf8"));
        assert.deepEqual(manifest.host_permissions.filter(host => host.includes("claude")), [permission], path);
        assert(manifest.content_scripts.some(script => script.matches.includes(permission) && script.js.includes("LogGPT-conv-export.js")), path);
    }
});
