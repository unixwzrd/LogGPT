"use strict";

const assert = require("node:assert/strict");
const { createHash, webcrypto } = require("node:crypto");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const { deflateSync, crc32 } = require("node:zlib");

const proxyURL = (id, purpose = "inline") => `https://images.openai.com/static-rsc-4/${id}?purpose=${purpose}&sig=fixture`;
const marker = '<AsyncImageGroup query={["gallery"]} aspectRatio="5:4" layout="carousel"/>';
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function png(red) {
  const uint32 = value => {
    const data = Buffer.alloc(4);
    data.writeUInt32BE(value);
    return data;
  };
  const chunk = (type, data) => {
    const payload = Buffer.concat([Buffer.from(type), data]);
    return Buffer.concat([uint32(data.length), payload, uint32(crc32(payload))]);
  };
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
    chunk("IDAT", deflateSync(Buffer.from([0, red, 0, 128]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function turn(id, references, text = marker) {
  return { id, parent: null, children: [], message: {
    id, author: { role: "assistant" }, recipient: "all", create_time: 100,
    content: { content_type: "text", parts: [text] },
    metadata: { content_references: references },
  } };
}

function hidden(ids) {
  return { type: "hidden", safe_urls: ids.flatMap(id => [
    `https://example.test/source-${id}`, proxyURL(id, "fullsize"), proxyURL(id),
  ]) };
}

function explicit(urls) {
  return { type: "image_group", images: urls.map(thumbnail_url => ({ image_result: { thumbnail_url } })) };
}

function setup(sendMessage, settings = {}, document) {
  const context = {
    __LOGGPT_TEST_MODE__: true, Blob, TextEncoder, URL, crypto: webcrypto, atob, console, setTimeout, clearTimeout,
    document,
    browser: { runtime: { sendMessage }, storage: { local: { get: async () => settings } } },
  };
  vm.createContext(context);
  for (const path of ["localization.js", "conversation-sources.js", "LogGPT-conv-export.js"]) {
    vm.runInContext(fs.readFileSync(path, "utf8"), context);
  }
  return context.__LOGGPT_TEST_API__;
}

function zipEntries(bytes) {
  const entries = new Map();
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const size = bytes.readUInt32LE(offset + 18);
    const name = offset + 30;
    const end = name + bytes.readUInt16LE(offset + 26);
    const data = end + bytes.readUInt16LE(offset + 28);
    entries.set(bytes.toString("utf8", name, end), bytes.subarray(data, data + size));
    offset = data + size;
  }
  return entries;
}

test("only saved explicit and unambiguous same-turn ordered thumbnails qualify", () => {
  const api = setup();
  const original = "https://images.openai.com/static-rsc-4/café?sig=fixture";
  const mapping = {
    one: turn("msg-one", [explicit([original, undefined, proxyURL("second"), original])], "Explicit"),
    two: turn("msg-two", [hidden(["c", "a", "b"])], `${marker}\n\nHere is code: \`${marker}\`\n\n~~~example\n${marker}\n~~~`),
    three: turn("msg-three", [hidden(["d"]), hidden(["e"])]),
    four: turn("msg-four", [hidden(["f"])], `${marker}\n\n${marker}`),
    five: turn("msg-five", [hidden(["g"])], "No widget here"),
    six: turn("msg-six", [{ type: "hidden", safe_urls: [proxyURL("h", "fullsize"), proxyURL("h")] }]),
    seven: turn("msg-seven", [{ type: "hidden", safe_urls: ["https://example.test/standalone"] }]),
  };
  const result = api.scanWebThumbnails({ mapping });
  assert.deepEqual([...result.keys()], [original, proxyURL("second"), ...["c", "a", "b"].map(id => proxyURL(id))]);
  assert.deepEqual(JSON.parse(JSON.stringify(result.get(original))), [
    { turn_id: "msg-one", image_position: 0 }, { turn_id: "msg-one", image_position: 3 },
  ]);
});

test("Plus defaults to thumbnails, while explicit opt-out and Basic keep image requests off", async () => {
  const conversation = { mapping: { gallery: turn("gallery", [hidden([1, 2, 3])]) } };
  let calls = 0;
  const settings = { "loggpt.promptOnDownload": false };
  const api = setup(() => calls++, settings);
  const plus = { enableMediaExport: true };
  assert.equal((await api.resolveDownloadOptions(plus)).includeThumbnails, true);
  settings["loggpt.includeThumbnails"] = false;
  const optedOut = await api.resolveDownloadOptions(plus);
  assert.equal(optedOut.includeThumbnails, false);
  const ordinaryArchive = await api.collectArchiveEntries("gallery", conversation, [], "bearer", optedOut);
  assert.equal("cached_images" in ordinaryArchive.manifest, false);

  Object.assign(settings, {
    "loggpt.includeMediaByDefault": false,
    "loggpt.includeGenerated": false,
    "loggpt.includeUploaded": false,
    "loggpt.includeThumbnails": true,
  });
  const off = await api.resolveDownloadOptions(plus);
  assert.equal(off.includeMedia, false);
  await api.collectArchiveEntries("gallery", conversation, [], "bearer", off);
  settings["loggpt.includeMediaByDefault"] = true;
  const basic = await api.resolveDownloadOptions({ enableMediaExport: false });
  assert.equal(basic.includeMedia, false);
  await api.collectArchiveEntries("gallery", conversation, [], "bearer", basic);
  assert.equal(calls, 0);

  const thumbnailOnly = await api.resolveDownloadOptions(plus);
  assert.equal(thumbnailOnly.includeMedia, true);
  assert.equal(thumbnailOnly.includeThumbnails, true);
  assert.equal(thumbnailOnly.includeGenerated || thumbnailOnly.includeUploaded, false);
});

test("the export options dialog toggles categories and settles on abort", async () => {
  const inputs = new Map();
  const element = () => ({
    style: {},
    listeners: new Map(),
    addEventListener(type, listener) { this.listeners.set(type, listener); },
    trigger(type) { this.listeners.get(type)(); },
    appendChild() {},
    remove() {},
    querySelectorAll() { return []; },
    querySelector(selector) {
      assert(this.innerHTML.includes(`id="${selector.slice(1)}"`));
      if (!inputs.has(selector)) inputs.set(selector, element());
      return inputs.get(selector);
    },
  });
  const document = { body: element(), createElement: element, getElementById: () => null };
  const api = setup(undefined, {}, document);
  const completion = api.promptForDownloadOptions({
    includeMediaByDefault: true, includeGenerated: true, includeUploaded: true, includeThumbnails: false,
  });
  const master = inputs.get("#loggpt-include-media");
  const categories = ["generated", "uploaded", "thumbnails"].map(name => inputs.get(`#loggpt-include-${name}`));
  assert.deepEqual(categories.map(checkbox => checkbox.checked), [true, true, false]);
  master.checked = false;
  master.trigger("change");
  assert(categories.every(checkbox => checkbox.disabled && !checkbox.checked));
  master.checked = true;
  master.trigger("change");
  assert(categories.every(checkbox => !checkbox.disabled && checkbox.checked));
  categories[0].checked = false;
  inputs.get("#loggpt-export-ok").trigger("click");
  const choice = await completion;
  assert.equal(choice.includeMedia, true);
  assert.equal(choice.includeGenerated, false);
  assert.equal(choice.includeThumbnails, true);

  const controller = new AbortController();
  const cancelled = api.promptForDownloadOptions({}, undefined, controller.signal);
  controller.abort();
  assert.equal((await cancelled).cancelled, true);
});

test("six-image thumbnail-only ZIP preserves JSON, originals and v2 artifact metadata", async () => {
  const ids = [4, 2, 8, 3, 5, 1];
  const conversation = {
    title: "Six thumbnails", conversation_id: "gallery", current_node: "gallery", create_time: 100,
    mapping: { gallery: turn("gallery", [hidden(ids)]) },
  };
  let active = 0;
  let peak = 0;
  const requests = [];
  const api = setup(async message => {
    assert.deepEqual(Object.keys(message).sort(), ["id", "type", "url"]);
    assert.equal(message.type, "loggpt.fetchThumbnail");
    requests.push(message.url);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active -= 1;
    const id = Number(new URL(message.url).pathname.split("/").pop());
    return { ok: true, mimeType: "image/png", data: png(id).toString("base64") };
  });
  const zip = await api.buildArchiveZipBlob("gallery", conversation, [], "never-forward", { includeThumbnails: true });
  const files = zipEntries(Buffer.from(await zip.arrayBuffer()));
  assert.equal(peak, 2);
  assert.deepEqual(requests, ids.map(id => proxyURL(id)));
  assert.deepEqual(JSON.parse(files.get("gallery.json")), conversation);
  const manifestText = files.get("gallery/artifact-manifest.json").toString();
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.format_version, 2);
  assert.equal(manifest.item_count, 0);
  assert.deepEqual(manifest.artifacts, []);
  assert(!manifestText.includes("sig=fixture"));
  assert.equal(files.size, 8);
  for (const [position, id] of ids.entries()) {
    const bytes = png(id);
    const hash = sha256(bytes);
    const path = `gallery/artifacts/cached-images/${hash}.png`;
    assert.deepEqual(manifest.cached_images[position], {
      thumbnail_url_sha256: sha256(proxyURL(id)),
      occurrences: [{ turn_id: "gallery", image_position: position }],
      download_status: "downloaded", failure_reason: null,
      relative_path: path, size: bytes.length, mime_type: "image/png", sha256: hash,
    });
    assert.deepEqual(files.get(path), bytes);
  }
});

test("duplicates deduplicate on URL and content while unusable captures are reported", async () => {
  const first = "https://images.openai.com/static-rsc-4/café?sig=fixture";
  const urls = [first, proxyURL("same"), first, proxyURL("expired"), proxyURL("html"),
    proxyURL("large"), proxyURL("redirect"), proxyURL("timeout"), proxyURL("full", "fullsize"),
    "https://images.openai.com.evil.test/thumb", "https://u@images.openai.com/thumb"];
  const requests = [];
  const bytes = png(5).toString("base64");
  const api = setup(async ({ url }) => {
    requests.push(url);
    const reasons = { expired: "http_error", html: "invalid_image", large: "size_limit",
      redirect: "redirect_blocked", timeout: "timeout" };
    const reason = reasons[new URL(url).pathname.split("/").pop()];
    return reason ? { ok: false, reason } : { ok: true, mimeType: "image/png", data: bytes };
  });
  const conversation = { mapping: { one: turn("one", [explicit(urls)]) } };
  const staged = new Map();
  const { manifest, downloaded } = await api.collectArchiveEntries("fixture", conversation, [], null,
    { includeThumbnails: true }, { writerForArtifact: index => ({ write: value => staged.set(index, Buffer.from(value)) }) });
  assert.equal(downloaded.length, 0);
  assert.deepEqual([...staged], [[0, png(5)]]);
  assert.equal(requests.length, 7);
  assert(requests[0].includes("caf%C3%A9"));
  const cache = JSON.parse(JSON.stringify(manifest.cached_images));
  assert.equal(cache[0].thumbnail_url_sha256, sha256(first));
  assert.equal(cache[0].occurrences.length, 2);
  assert.equal(cache[0].relative_path, cache[1].relative_path);
  assert.deepEqual(cache.slice(2).map(item => item.failure_reason),
    ["http_error", "invalid_image", "size_limit", "redirect_blocked", "timeout", "unsupported_url", "unsupported_url", "unsupported_url"]);
  assert(cache.slice(2).every(item => item.download_status === "not_captured" && !item.relative_path));
});

test("unique thumbnail files count toward the archive byte budget", async () => {
  const ids = Array.from({ length: 18 }, (_, i) => i);
  const conversation = { mapping: { one: turn("one", [explicit(ids.map(id => proxyURL(id)))]) } };
  const indexes = [];
  const api = setup(async ({ url }) => {
    const id = Number(new URL(url).pathname.split("/").pop());
    const data = Buffer.alloc(2 * 1024 * 1024, id === 17 ? 0 : id);
    return { ok: true, mimeType: "image/png", data: data.toString("base64") };
  });
  const { manifest } = await api.collectArchiveEntries("fixture", conversation, [], null, { includeThumbnails: true }, {
    writerForArtifact: index => ({ write: () => indexes.push(index) }),
  });
  assert.deepEqual(indexes, ids.slice(0, 16));
  assert.equal(manifest.cached_images[16].failure_reason, "archive_size_limit");
  assert.equal(manifest.cached_images[17].relative_path, manifest.cached_images[0].relative_path);
});

test("the URL budget is enforced and cancellation stops both in-flight requests", async () => {
  const urls = Array.from({ length: 102 }, (_, i) => proxyURL(i));
  const conversation = { mapping: { one: turn("one", [explicit(urls)]) } };
  let requests = 0;
  let api = setup(async () => {
    requests += 1;
    return { ok: false, reason: "http_error" };
  });
  const { manifest } = await api.collectArchiveEntries("fixture", conversation, [], null, { includeThumbnails: true });
  assert.equal(requests, 100);
  assert.equal(manifest.cached_images[100].failure_reason, "url_limit");
  assert.equal(manifest.cached_images[101].failure_reason, "url_limit");

  const controller = new AbortController();
  const started = [];
  const cancelled = [];
  api = setup(message => {
    if (message.type === "loggpt.cancelThumbnail") {
      cancelled.push(message.id);
      return Promise.resolve({});
    }
    started.push(message.id);
    return new Promise(() => {});
  });
  const pending = api.collectArchiveEntries("fixture", conversation, [], null,
    { includeThumbnails: true }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(started.length, 2);
  assert.deepEqual(cancelled, started);
});
