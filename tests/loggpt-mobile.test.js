"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

require("../localization.js");
require("../mobile-export.js");

const mobile = globalThis.LogGPTMobileExport;
const chunkSize = 256 * 1024;
const conversationLimit = 16 * 1024 * 1024;

function bridge(onAppend = () => {}) {
    const calls = [];
    const entries = new Map();
    let writesInFlight = 0;
    return {
        calls,
        entries,
        async sendMessage(message) {
            calls.push(message.operation);
            assert.equal(message.type, "loggpt.mobileExport");
            if (message.operation === "begin") {
                assert.ok(Buffer.byteLength(message.stem) <= 240);
                return { ok: true, id: "fixture-job" };
            }
            assert.equal(message.id, "fixture-job");
            if (message.operation === "append") {
                assert.equal(writesInFlight++, 0);
                const bytes = Buffer.from(message.data, "base64");
                const parts = entries.get(message.entry) || [];
                assert.ok(bytes.length <= chunkSize);
                assert.equal(message.offset, parts.reduce((size, part) => size + part.length, 0));
                await onAppend(message, bytes);
                parts.push(bytes);
                entries.set(message.entry, parts);
                writesInFlight -= 1;
                return { ok: true, offset: message.offset + bytes.length };
            }
            if (message.operation === "resetArtifact") entries.delete(String(message.index));
            if (message.operation === "cancel") entries.clear();
            return { ok: true };
        },
    };
}

test("conversation responses share an actual-byte budget across Dots pages", async () => {
    const page = { messages: ["sample", "🙂"] };
    const json = JSON.stringify(page);
    const bytes = Buffer.byteLength(json);
    const budget = { bytes: conversationLimit - bytes };
    assert.deepEqual(await mobile.readConversationJSON(new Response(json), budget), page);
    assert.equal(budget.bytes, conversationLimit);
    await assert.rejects(mobile.readConversationJSON(new Response("{}"), budget), {
        code: "conversationLimit",
    });
});

test("Basic staging preserves Unicode across chunks and commits after write acknowledgements", async () => {
    const runtime = bridge();
    const conversation = { title: "a".repeat(65525) + "🙂" + "é".repeat(300000) };
    await mobile.capture(runtime, "日".repeat(150), conversation, false);
    const file = Buffer.concat(runtime.entries.get("conversation"));
    assert.deepEqual(JSON.parse(file.toString("utf8")), conversation);
    assert.equal(runtime.calls.filter(operation => operation === "append").length > 1, true);
    assert.equal(runtime.calls.at(-1), "finish");
});

test("Plus stages attachment bytes from streams without using a body Blob", async () => {
    const input = Buffer.alloc(3 * chunkSize + 42, 0x61);
    const source = new Blob([input], { type: "application/json" });
    const runtime = bridge();
    await mobile.capture(runtime, "streamed", { title: "Stream" }, true, undefined, async (stem, entry) => {
        const writer = entry(1);
        await writer.write(Uint8Array.of(1, 2));
        await writer.reset();
        const body = await mobile.openBody(source.stream(), true);
        assert.equal(body.descriptor, null);
        assert.equal(body.head.byteLength, 4096);
        await body.copy(writer.write);
        return { source_file: stem + ".json", size: writer.size() };
    });
    assert.equal(runtime.calls.at(-1), "finish");
    assert.deepEqual(Buffer.concat(runtime.entries.get("1")), input);
    assert.equal(JSON.parse(Buffer.concat(runtime.entries.get("manifest"))).size, input.byteLength);
});

test("small network chunks share one acknowledged 256 KiB write buffer", async () => {
    const sample = Uint8Array.from({ length: chunkSize + 8193 }, (_, index) => index % 251);
    let offset = 0;
    const stream = new ReadableStream({
        pull(controller) {
            const next = sample.subarray(offset, offset + 1024);
            if (next.length === 0) return controller.close();
            offset += next.length;
            controller.enqueue(next);
        },
    });
    const body = await mobile.openBody(stream, false);
    const chunks = [];
    await body.copy(async data => chunks.push(Buffer.from(data)));
    assert.deepEqual(chunks.map(chunk => chunk.length), [chunkSize, 8193]);
    assert.deepEqual(Buffer.concat(chunks), Buffer.from(sample));
});

test("a stalled artifact response or body times out and cancels the network work", async () => {
    const context = {
        AbortController, DOMException, TextEncoder, TextDecoder,
        clearTimeout, setTimeout: callback => setTimeout(callback, 10),
    };
    vm.runInNewContext(fs.readFileSync("localization.js", "utf8"), context);
    vm.runInNewContext(fs.readFileSync("mobile-export.js", "utf8"), context);
    const timed = context.LogGPTMobileExport;
    let requestSignal;
    await assert.rejects(timed.fetchArtifact((_, options) => {
        requestSignal = options.signal;
        return new Promise(() => {});
    }, "https://example.test/attachment", {}), { name: "TimeoutError" });
    assert.equal(requestSignal.aborted, true);

    let cancelled = false;
    const stream = new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(4096)); },
        cancel() { cancelled = true; },
    });
    const body = await timed.openBody(stream, false);
    await assert.rejects(body.copy(async () => {}), { name: "TimeoutError" });
    assert.equal(cancelled, true);
    assert.equal(stream.locked, false);
});

test("small JSON descriptors are resolved without downloading them as artifacts", async () => {
    const descriptor = { download_url: "https://files.oaiusercontent.com/example" };
    const body = await mobile.openBody(new Response(JSON.stringify(descriptor)).body, true);
    assert.deepEqual(body.descriptor, descriptor);
    await body.close();
});

test("a cancelled capture clears staging without sealing the job", async () => {
    const controller = new AbortController();
    const runtime = bridge(async message => {
        if (message.entry === "0") controller.abort();
    });
    await assert.rejects(mobile.capture(runtime, "cancel", {}, true, controller.signal, async (_, entry) => {
        await entry(0).write(new Uint8Array(chunkSize * 2));
    }), { name: "AbortError" });
    assert.equal(runtime.calls.at(-1), "cancel");
    assert.equal(runtime.entries.size, 0);
});

test("Cancel can leave a stalled conversation read and a stalled native write", async () => {
    const never = new Promise(() => {});
    const readerController = new AbortController();
    let cancelled = false;
    const stream = new ReadableStream({
        cancel() { cancelled = true; return never; },
    });
    const read = mobile.readConversationJSON(new Response(stream), { bytes: 0 }, readerController.signal);
    readerController.abort();
    await assert.rejects(read, { name: "AbortError" });
    assert.equal(cancelled, true);
    assert.equal(stream.locked, false);

    const context = {
        AbortController, DOMException, TextEncoder, TextDecoder, btoa,
        clearTimeout, setTimeout: callback => setTimeout(callback, 20),
    };
    vm.runInNewContext(fs.readFileSync("localization.js", "utf8"), context);
    vm.runInNewContext(fs.readFileSync("mobile-export.js", "utf8"), context);
    const timed = context.LogGPTMobileExport;
    let writing;
    const writeStarted = new Promise(resolve => { writing = resolve; });
    const runtime = bridge();
    const send = runtime.sendMessage.bind(runtime);
    runtime.sendMessage = message => {
        if (message.operation === "append") {
            writing();
            return never;
        }
        if (message.operation === "cancel") {
            runtime.calls.push("cancel");
            return never;
        }
        return send(message);
    };
    const captureController = new AbortController();
    const capture = timed.capture(runtime, "stalled-write", {}, false, captureController.signal);
    await writeStarted;
    captureController.abort();
    await assert.rejects(capture, { name: "AbortError" });
    assert.deepEqual(runtime.calls, ["begin", "cancel"]);
    await assert.rejects(timed.request({ sendMessage: () => never }, "status"), { code: "timeout" });
});

test("a late native begin reply cleans up the capture after Cancel", async () => {
    let reply;
    const beginning = new Promise(resolve => { reply = resolve; });
    const runtime = bridge();
    const send = runtime.sendMessage.bind(runtime);
    runtime.sendMessage = message => message.operation === "begin" ? beginning : send(message);
    const controller = new AbortController();
    const capture = mobile.capture(runtime, "late-begin", {}, false, controller.signal);
    controller.abort();
    await assert.rejects(capture, { name: "AbortError" });
    reply({ ok: true, id: "fixture-job" });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(runtime.calls, ["cancel"]);
});

test("capacity rejection and an unconfirmed write both cancel the job", async () => {
    for (const response of [
        { ok: false, code: "capacity", message: "Not enough space" },
        { ok: true, offset: 0 },
    ]) {
        const runtime = bridge();
        const send = runtime.sendMessage.bind(runtime);
        runtime.sendMessage = async message => {
            return message.operation === "append" ? response : send(message);
        };
        await assert.rejects(mobile.capture(runtime, "interrupted", { title: "Test" }, false), {
            code: response.code || "interrupted",
        });
        assert.deepEqual(runtime.calls, ["begin", "cancel"]);
    }
});

test("the Safari relay accepts ChatGPT tab messages only", async () => {
    const calls = [];
    let onMessage;
    const context = {
        browser: {
            runtime: {
                getManifest: () => ({ name: "LogGPT" }),
                onMessage: { addListener: callback => { onMessage = callback; } },
                sendNativeMessage: async (_, message) => {
                    calls.push(message);
                    return { ok: true };
                },
            },
        },
    };
    vm.runInNewContext(fs.readFileSync("background.js", "utf8"), context);
    const message = { type: "loggpt.mobileExport", operation: "begin", stem: "test", archive: false };
    assert.equal((await onMessage(message, { tab: { url: "https://example.com/" } })).ok, false);
    assert.equal((await onMessage({ type: "loggpt.mobileExport", operation: "save" },
        { url: "https://chatgpt.com/c/thread", frameId: 1 })).ok, false);
    assert.equal((await onMessage(message, { url: "https://chatgpt.com/c/thread" })).ok, true);
    const thumbnail = { type: "loggpt.fetchThumbnail", id: "thumbnail", url: "https://images.openai.com/example" };
    assert.equal((await onMessage(thumbnail, { url: "https://example.com/", frameId: 0 })).ok, false);
    const chat = { url: "https://chatgpt.com/c/thread", frameId: 0 };
    assert.equal((await onMessage(thumbnail, { ...chat, frameId: 1 })).ok, false);
    assert.equal((await onMessage({ ...thumbnail, token: "never-forward" }, chat)).ok, true);
    assert.equal((await onMessage({ type: "loggpt.cancelThumbnail", id: "thumbnail" }, chat)).ok, true);
    assert.deepEqual(calls.map(call => call.command), ["getPlusEntitlement", "mobileExport", "fetchThumbnail", "cancelThumbnail"]);
    assert.deepEqual(Object.keys(calls[2]).sort(), ["command", "id", "url"]);
    const claude = { url: "https://claude.ai/chat/thread", frameId: 0 };
    assert.equal((await onMessage(message, claude)).ok, true);
    assert.equal((await onMessage(thumbnail, claude)).ok, false);
    assert.equal((await onMessage(message, { ...claude, frameId: 1 })).ok, false);
    for (const url of ["http://claude.ai/", "https://claude.ai.example.com/", "https://files.claude.ai/"]) {
        assert.equal((await onMessage(message, { url, tab: claude })).ok, false);
    }
    assert.equal(calls.length, 5);
    assert.equal(calls.at(-1).command, "mobileExport");
});

test("repeated downloads reuse a pending export and its save dialog", async () => {
    const elements = new Map();
    const makeElement = () => ({
        style: {},
        setAttribute() {},
        addEventListener() {},
        focus() {},
        appendChild(child) { child.parentElement = this; },
        set innerHTML(markup) {
            for (const [, id] of markup.matchAll(/ id="([^"]+)"/g)) {
                elements.set(id, { ...makeElement(), parentElement: this });
            }
        },
        querySelector(selector) { return elements.get(selector.slice(1)); },
        remove() {
            for (const [id, element] of elements) {
                if (element === this || element.parentElement?.parentElement === this) elements.delete(id);
            }
        },
    });
    const calls = [];
    let sendStatus;
    const status = new Promise(resolve => { sendStatus = resolve; });
    const context = {
        __LOGGPT_TEST_MODE__: true,
        AbortController, URL,
        window: { alert: message => assert.fail(message) },
        location: new URL("https://chatgpt.com/c/thread"),
        navigator: { share() {} },
        document: { body: makeElement(), createElement: makeElement, getElementById: id => elements.get(id) },
        LogGPTMobileExport: { request(_runtime, operation) { calls.push(operation); return status; } },
    };
    vm.runInNewContext(fs.readFileSync("conversation-sources.js", "utf8"), context);
    vm.runInNewContext(fs.readFileSync("localization.js", "utf8"), context);
    vm.runInNewContext(fs.readFileSync("LogGPT-conv-export.js", "utf8"), context);
    const download = () => {
        let reply;
        context.__LOGGPT_TEST_API__.handleToolbarDownload({ type: "loggpt.downloadCurrentConversation" }, {}, response => { reply = response; });
        return reply;
    };
    assert.equal(download().started, true);
    assert.equal(download().started, false);
    assert.deepEqual(calls, ["status"]);
    sendStatus({ id: "existing-export", filename: "test.lgpt", folder: "Downloads" });
    await new Promise(resolve => setImmediate(resolve));
    const filename = elements.get("loggpt-files-name");
    assert.equal(filename.textContent, "test.lgpt");
    assert.equal(download().started, true);
    assert.equal(elements.get("loggpt-files-name"), filename);
    assert.deepEqual(calls, ["status"]);
});

test("the shared exporter stages real response streams and preserves its v2 manifest", async () => {
    const attachment = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 1, 2, 3);
    const context = {
        __LOGGPT_TEST_MODE__: true,
        LogGPTMobileExport: mobile,
        Blob, URL, TextEncoder, TextDecoder,
        location: { origin: "https://chatgpt.com" },
        async fetch(url, options) {
            if (url === "https://chatgpt.com/image-descriptor") {
                assert.equal(options.headers.Authorization, "Bearer fixture");
                return Response.json({
                    download_url: "https://files.oaiusercontent.com/chart?sig=temporary",
                    file_name: "chart",
                });
            }
            if (url.startsWith("https://files.oaiusercontent.com/")) {
                assert.equal(options.headers.Authorization, undefined);
                const response = new Response(attachment, { headers: { "content-type": "application/octet-stream" } });
                response.blob = () => assert.fail("Mobile artifacts must stream");
                response.arrayBuffer = () => assert.fail("Mobile artifacts must stream");
                return response;
            }
            return new Response(null, { status: 404 });
        },
    };
    vm.runInNewContext(fs.readFileSync("localization.js", "utf8"), context);
    vm.runInNewContext(fs.readFileSync("LogGPT-conv-export.js", "utf8"), context);
    const entries = [
        { canonicalId: "file-chart", sourceUrl: "https://chatgpt.com/image-descriptor", origin: "generated" },
        { canonicalId: "file-skip", origin: "uploaded" },
        { canonicalId: "file-missing", sourceUrl: "https://chatgpt.com/missing", origin: "generated" },
    ];
    const runtime = bridge();
    await mobile.capture(runtime, "fixture", { conversation_id: "test" }, true, undefined, async (stem, writerForArtifact) => {
        const { manifest, downloaded } = await context.__LOGGPT_TEST_API__.collectArchiveEntries(
            stem, { conversation_id: "test" }, entries, "fixture",
            { includeGenerated: true, includeUploaded: false }, { writerForArtifact },
        );
        assert.equal(downloaded.length, 0);
        return manifest;
    });
    assert.deepEqual(Buffer.concat(runtime.entries.get("0")), Buffer.from(attachment));
    const manifest = JSON.parse(Buffer.concat(runtime.entries.get("manifest")));
    assert.equal(manifest.format_version, 2);
    assert.equal(manifest.artifacts[0].relative_path, "fixture/artifacts/generated/chart.png");
    assert.equal(manifest.artifacts[0].source_url, "https://files.oaiusercontent.com/chart");
    assert.equal(manifest.artifacts[0].size, attachment.length);
    assert.deepEqual(manifest.artifacts.map(item => item.download_status), ["downloaded", "skipped_by_user", "failed"]);
});
