"use strict";

const assert = require("assert");
const fs = require("fs");
const vm = require("vm");
const { webcrypto } = require("crypto");
const { TextDecoder } = require("util");

const fetchCalls = [];
const scheduledFrames = [];
const context = {
  __LOGGPT_TEST_MODE__: true,
  console,
  Blob,
  AbortController,
  setTimeout,
  clearTimeout,
  TextEncoder,
  TextDecoder,
  URL,
  crypto: webcrypto,
  location: { hostname: "chatgpt.com", pathname: "/c/thread" },
  window: {
    localStorage: { getItem() { return null; }, setItem() {} },
    requestAnimationFrame(callback) {
      scheduledFrames.push(callback);
      return scheduledFrames.length;
    },
  },
  document: {
    getElementById() { return null; },
    querySelector() { return null; },
  },
  fetch: async (url, options = {}) => {
    fetchCalls.push({ url: String(url), options });
    const response = (body, type, disposition = null) => ({
      ok: true,
      headers: { get: name => ({ "content-type": type, "content-disposition": disposition }[String(name).toLowerCase()] || null) },
      blob: async () => new Blob([body], { type }),
    });
    if (String(url).includes("/files/file-chart/download")) {
      const descriptor = {
        download_url: "https://chatgpt.com/backend-api/estuary/content?id=file-chart&sig=test",
        file_name: "chart-output",
      };
      return {
        ok: true,
        headers: { get: () => "application/json" },
        clone() { return { json: async () => descriptor }; },
        blob: async () => new Blob([JSON.stringify(descriptor)], { type: "application/json" }),
      };
    }
    if (String(url).includes("estuary/content?id=file-chart")) {
      return response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1]), "application/octet-stream", 'attachment; filename="final-chart.png"');
    }
    if (String(url).includes("file-vector")) return response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', "image/svg+xml");
    if (String(url).includes("file-audio")) return response(Uint8Array.from([0x49, 0x44, 0x33, 1]), "application/octet-stream");
    if (String(url).includes("file-table")) return response("name\tvalue\na\t1\n", "text/tab-separated-values", 'attachment; filename="results.tsv"');
    if (String(url).includes("file-unknown")) return response(Uint8Array.from([1, 2, 3, 4]), "application/octet-stream");
    if (String(url).includes("file-upload")) return response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), "image/png");
    if (String(url).includes("file-work-generated")) return response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1]), "image/png");
    if (String(url).includes("file-work-upload")) return response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 2]), "image/png");
    if (String(url).includes("interpreter/download") && String(url).includes("loggpt-artifact-test-chart.png")) {
      assert(String(url).includes("sandbox_path=%2Fworkspace%2Fscratch%2Ffixture%2Floggpt-artifact-test-chart.png"));
      return response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 3]), "image/png", 'attachment; filename="loggpt-artifact-test-chart.png"');
    }
    if (String(url).includes("interpreter/download") && String(url).includes("loggpt-artifact-test-data.csv")) {
      return response("name,value\na,1\n", "text/csv", 'attachment; filename="loggpt-artifact-test-data.csv"');
    }
    if (String(url).includes("interpreter/download") && String(url).includes("loggpt-artifact-test-diagram.svg")) {
      return response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', "image/svg+xml", 'attachment; filename="loggpt-artifact-test-diagram.svg"');
    }
    if (String(url).includes("interpreter/download") && String(url).includes("loggpt-artifact-test-notes.md")) {
      return response("# Artifact notes\n", "text/markdown", 'attachment; filename="loggpt-artifact-test-notes.md"');
    }
    if (String(url).includes("interpreter/download") && String(url).includes("report.pdf")) {
      assert(String(url).includes("message_id=message-sandbox"));
      assert(String(url).includes("sandbox_path=%2Fmnt%2Fdata%2Freport.pdf"));
      return response("%PDF-1.7\nartifact", "application/octet-stream", 'attachment; filename="report.pdf"');
    }
    if (String(url).includes("file-library-upload")) return response("%PDF-1.7\nupload", "application/pdf");
    if (String(url).includes("file-preview")) return response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), "image/png");
    throw new Error(`Unexpected fetch: ${url}`);
  },
};
context.globalThis = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync("localization.js", "utf8"), context);
vm.runInContext(fs.readFileSync("conversation-sources.js", "utf8"), context);
vm.runInContext(fs.readFileSync("LogGPT-conv-export.js", "utf8"), context);
const api = context.__LOGGPT_TEST_API__;

assert.equal(api.getThreadId(), "thread");
assert.equal(api.isConversationPage(), true);
context.location.pathname = "/g/g-custom/c/conversation-123";
assert.equal(api.getThreadId(), "conversation-123");
assert.equal(api.isConversationPage(), true);
context.location.pathname = "/codex/cloud/settings/analytics";
assert.equal(api.getThreadId(), null);
assert.equal(api.isConversationPage(), false);
context.location.pathname = "/";
assert.equal(api.isConversationPage(), false);
let toolbarReply;
assert.equal(api.handleToolbarDownload({ type: "unrelated" }, {}, () => { throw new Error("Do not answer unrelated messages"); }), undefined);
assert.equal(api.handleToolbarDownload({ type: "loggpt.downloadCurrentConversation" }, {}, response => { toolbarReply = response; }), false);
assert.equal(toolbarReply.started, false);
assert.equal(toolbarReply.error, "Open a ChatGPT or Claude conversation first.");
context.location.pathname = "/c/thread";

// A different LogGPT variant may already own the shared page button.
// This runtime still needs a listener for its own Safari toolbar.
const toolbarListeners = [];
const toolbarContext = {
  console,
  document: {
    addEventListener() {},
    getElementById(id) {
      return id === "loggpt-download-btn" || id === "loggpt-export-dialog-backdrop" ? {} : null;
    },
  },
  location: { hostname: "chatgpt.com", pathname: "/c/thread" },
  MutationObserver: class { observe() {} },
  window: { addEventListener() {}, setInterval() {} },
  browser: { runtime: { onMessage: { addListener: callback => toolbarListeners.push(callback) } } },
};
vm.createContext(toolbarContext);
vm.runInContext(fs.readFileSync("localization.js", "utf8"), toolbarContext);
vm.runInContext(fs.readFileSync("conversation-sources.js", "utf8"), toolbarContext);
const exporterSource = fs.readFileSync("LogGPT-conv-export.js", "utf8");
vm.runInContext(exporterSource, toolbarContext);
vm.runInContext(exporterSource, toolbarContext);
assert.equal(toolbarListeners.length, 1);
toolbarListeners[0]({ type: "loggpt.downloadCurrentConversation" }, {}, response => { toolbarReply = response; });
assert.equal(toolbarReply.started, false);
assert.match(toolbarReply.error, /An export is already running/);

assert.equal(
  api.buildExportStem("thread", { title: "A / Test", create_time: 1700000000, update_time: 1700086400 }),
  "2023-11-14-2023-11-15-a-test"
);
assert.equal(
  api.buildExportStem("thread", {
    title: "James Talarico Context",
    create_time: Date.parse("2026-05-28T00:00:00Z") / 1000,
    update_time: Date.parse("2026-08-12T00:00:00Z") / 1000,
  }),
  "2026-05-28-2026-08-12-james-talarico-context"
);
assert.equal(api.sanitizedSourceUrl("https://example.test/a.png?sig=secret"), "https://example.test/a.png");

assert.equal(
  api.buildExportStem("room-1", { format: "loggpt.dots", title: "Mia Fourier", create_time: 1700000000, update_time: 1700086400 }),
  "2023-11-14-2023-11-15-mia-fourier-dot"
);
// Naming follows the captured payload, not whichever tab route is currently visible.
assert.equal(
  api.buildExportStem("thread", { title: "Work fixture", source: { kind: "work" }, create_time: 1700000000, update_time: 1700086400 }),
  "2023-11-14-2023-11-15-work-fixture"
);
for (const [nativeOrigin, suffix] of [["tpp", "-work"], [null, "-chat"], ["future-origin", ""], [undefined, ""]]) {
  assert.equal(
    api.buildExportStem("thread", { title: "Neutral fixture", mapping: {}, conversation_origin: nativeOrigin, create_time: 1700000000, update_time: 1700086400 }),
    `2023-11-14-2023-11-15-neutral-fixture${suffix}`
  );
}
assert.equal(
  api.buildExportStem("thread", { title: "Artifact test for ChatGPT Work", mapping: {}, conversation_origin: "tpp", create_time: 1700000000, update_time: 1700086400 }),
  "2023-11-14-2023-11-15-artifact-test-for-chatgpt-work-work"
);
assert.equal(
  api.buildExportStem("room-1", { format: "loggpt.dots", title: "Mia Fourier Dot", create_time: 1700000000, update_time: 1700086400 }),
  "2023-11-14-2023-11-15-mia-fourier-dot-dot"
);
assert.equal(
  api.buildExportStem("thread", { title: "Test Chat", mapping: {}, conversation_origin: null, create_time: 1700000000, update_time: 1700086400 }),
  "2023-11-14-2023-11-15-test-chat-chat"
);

const shareButton = { parentElement: null };
const currentToolbar = {
  firstChild: shareButton,
  insertBefore(button, before) {
    assert.equal(before, shareButton);
    button.parentElement = this;
    button.nextSibling = before;
  },
};
shareButton.parentElement = currentToolbar;
const currentTitlebar = {
  querySelector(selector) {
    return selector === "button[aria-label='Share']" ? shareButton : null;
  },
};
const currentHeaderDocument = {
  getElementById() { return null; },
  querySelector(selector) {
    return selector === "[data-testid='app-shell-header-context-menu-surface'][aria-hidden='false']" ? currentTitlebar : null;
  },
};
assert.deepEqual(
  { ...api.findDownloadButtonHost(currentHeaderDocument) },
  { container: currentToolbar, before: shareButton }
);

const staleButton = { parentElement: {}, nextSibling: null, style: {} };
currentHeaderDocument.getElementById = id => id === "loggpt-download-btn" ? staleButton : null;
assert.equal(api.injectDownloadButton(currentHeaderDocument), true);
assert.equal(staleButton.parentElement, currentToolbar);
assert.equal(staleButton.nextSibling, shareButton);

const onlyLogGPTButton = { id: "loggpt-download-btn", parentElement: currentToolbar, style: {} };
const transitioningTitlebar = {
  querySelector(selector) {
    return selector === "button[aria-label='Share']" ? null : onlyLogGPTButton;
  },
};
const transitioningDocument = {
  getElementById(id) { return id === "loggpt-download-btn" ? onlyLogGPTButton : null; },
  querySelector(selector) {
    return selector === "[data-testid='app-shell-header-context-menu-surface'][aria-hidden='false']" ? transitioningTitlebar : null;
  },
};
assert.equal(api.findDownloadButtonHost(transitioningDocument), null);
assert.equal(api.injectDownloadButton(transitioningDocument), false);

// Share can be absent while the new conversation's More action is already mounted.
const moreButton = { id: "conversation-more", parentElement: currentToolbar };
transitioningTitlebar.querySelector = selector =>
  selector === "button[aria-label='Share']" ? null : moreButton;
assert.deepEqual(
  { ...api.findDownloadButtonHost(transitioningDocument) },
  { container: currentToolbar, before: moreButton }
);
currentToolbar.insertBefore = function (button, before) {
  assert.equal(before, moreButton);
  button.parentElement = this;
  button.nextSibling = before;
};
context.location.pathname = "/c/next-conversation";
assert.equal(api.injectDownloadButton(transitioningDocument), true);
assert.equal(onlyLogGPTButton.nextSibling, moreButton);
context.location.pathname = "/c/thread";

// Dots uses its Chat actions menu, never a retained Share control.
context.location.pathname = "/dots/11111111-1111-4111-8111-111111111111";
const dotActions = { parentElement: currentToolbar };
const dotDocument = {
  querySelectorAll() { return [{ querySelector(selector) {
    if (selector === "button[aria-label='Chat actions']") return dotActions;
    return selector === "button[aria-label='Share']" ? shareButton : null;
  } }]; },
};
assert.deepEqual({ ...api.findDownloadButtonHost(dotDocument) }, { container: currentToolbar, before: dotActions });
// The live Dots header now calls its menu "Your dot actions". Sidebar rows
// still use "Chat actions", so discovery must remain scoped to the titlebar.
const currentDotActions = { parentElement: currentToolbar };
const updatedDotTitlebar = {
  querySelector(selector) {
    if (selector === "button[aria-label='Your dot actions']") return currentDotActions;
    return selector === "button[aria-label='Share']" ? shareButton : null;
  },
  getClientRects() { return [{}]; },
};
const updatedDotDocument = {
  querySelectorAll() { return [updatedDotTitlebar]; },
  querySelector() { throw new Error("Do not search sidebar Chat actions outside the titlebar"); },
};
assert.deepEqual({ ...api.findDownloadButtonHost(updatedDotDocument) }, { container: currentToolbar, before: currentDotActions });
const stripFirstChild = {};
const dotActionStrip = { firstChild: stripFirstChild };
const renamedDotTitlebar = {
  querySelector(selector) {
    return selector === "[data-app-shell-header-obstacle='true']" ? dotActionStrip : null;
  },
};
const renamedDotDocument = { querySelectorAll() { return [renamedDotTitlebar]; } };
assert.deepEqual({ ...api.findDownloadButtonHost(renamedDotDocument) }, { container: dotActionStrip, before: stripFirstChild }, "The marked Dot action strip does not depend on menu labels");
const ownedDotButton = { parentElement: dotActionStrip, style: {} };
dotActionStrip.firstChild = ownedDotButton;
renamedDotDocument.getElementById = () => ownedDotButton;
assert.equal(api.injectDownloadButton(renamedDotDocument), true, "An already anchored button must not be reinserted on every observer pass");
const hiddenDotTitlebar = { ...updatedDotTitlebar, getClientRects() { return []; } };
assert.equal(api.findDownloadButtonHost({ querySelectorAll() { return [hiddenDotTitlebar]; } }), null);
assert.deepEqual({ ...api.findDownloadButtonHost({ querySelectorAll() { return [hiddenDotTitlebar, updatedDotTitlebar]; } }) }, { container: currentToolbar, before: currentDotActions });
assert.equal(api.findDownloadButtonHost({ querySelectorAll() { return []; } }), null);

// The live Dot profile view leaves its main titlebar empty while sidebar
// rows still expose "Chat actions". Insert only in the owning app-shell header.
let fallbackInsertions = 0;
const emptyDotTitlebar = {
  matches: selector => selector === "[data-app-shell-main-titlebar]",
  parentElement: { matches: selector => selector === "header[data-app-shell-titlebar]" },
  firstElementChild: null,
  getClientRects: () => [{}],
  querySelector: () => null,
  insertBefore(button, before) {
    assert.equal(before, null);
    fallbackInsertions += 1;
    this.firstElementChild = button;
    button.parentElement = this;
    button.nextSibling = null;
  },
};
const fallbackDotButton = { id: "loggpt-download-btn", style: {}, parentElement: null, nextSibling: null };
const emptyDotDocument = {
  querySelectorAll: () => [hiddenDotTitlebar, emptyDotTitlebar],
  querySelector() { throw new Error("Do not fall back to the sidebar"); },
  getElementById: () => fallbackDotButton,
};
assert.deepEqual({ ...api.findDownloadButtonHost(emptyDotDocument) }, {
  container: emptyDotTitlebar, before: null, alignEnd: true,
});
assert.equal(api.findDownloadButtonHost({
  querySelectorAll: () => [{ ...emptyDotTitlebar, parentElement: { matches: () => false } }],
}), null, "An unowned empty surface does not get a Dot button");
assert.equal(api.injectDownloadButton(emptyDotDocument), true);
assert.equal(fallbackDotButton.style.marginInlineStart, "auto");
assert.equal(fallbackDotButton.style.marginRight, "0px");
assert.equal(api.injectDownloadButton(emptyDotDocument), true);
assert.equal(fallbackInsertions, 1, "An empty Dot titlebar settles after a single insertion");

dotActionStrip.firstChild = stripFirstChild;
stripFirstChild.parentElement = dotActionStrip;
dotActionStrip.insertBefore = function (button, before) {
  assert.equal(before, stripFirstChild);
  button.parentElement = this;
};
emptyDotDocument.querySelectorAll = () => [emptyDotTitlebar, renamedDotTitlebar];
assert.equal(api.injectDownloadButton(emptyDotDocument), true);
assert.equal(fallbackDotButton.parentElement, dotActionStrip, "Prefer the native action strip when it reappears");
assert.equal(fallbackDotButton.style.marginInlineStart, "");
assert.equal(fallbackDotButton.style.marginRight, "-2px");
context.location.pathname = "/c/thread";

// A retained old conversation header must not capture the new conversation's button.
const retainedTitlebar = {
  querySelector() { return shareButton; },
  getClientRects() { return []; },
};
transitioningTitlebar.getClientRects = () => [{}];
const retainedHeaderDocument = {
  getElementById: transitioningDocument.getElementById,
  querySelectorAll() { return [retainedTitlebar, transitioningTitlebar]; },
};
assert.deepEqual(
  { ...api.findDownloadButtonHost(retainedHeaderDocument) },
  { container: currentToolbar, before: moreButton }
);
onlyLogGPTButton.parentElement = {};
onlyLogGPTButton.nextSibling = null;
assert.equal(api.injectDownloadButton(retainedHeaderDocument), true);
assert.equal(onlyLogGPTButton.parentElement, currentToolbar);
assert.equal(onlyLogGPTButton.nextSibling, moreButton);

assert.equal(api.scheduleReconcileDownloadButton(), true);
assert.equal(api.scheduleReconcileDownloadButton(), false);
assert.equal(scheduledFrames.length, 1);
scheduledFrames.shift()();
assert.equal(api.scheduleReconcileDownloadButton(), true);
assert.equal(scheduledFrames.length, 1);
scheduledFrames.shift()();

const legacyFirstButton = {};
const legacyToolbar = { firstChild: legacyFirstButton };
const legacyHeaderDocument = {
  getElementById(id) { return id === "conversation-header-actions" ? legacyToolbar : null; },
  querySelector() { return null; },
};
assert.deepEqual(
  { ...api.findDownloadButtonHost(legacyHeaderDocument) },
  { container: legacyToolbar, before: legacyFirstButton }
);

const conversation = {
  title: "Archive",
  conversation_id: "conversation-1",
  mapping: {
    uploaded: { message: {
      id: "message-uploaded", author: { role: "user" }, content: { content_type: "multimodal_text" },
      metadata: { attachments: [{ id: "file-upload", name: "input.png", url: "https://chatgpt.com/backend-api/estuary/content?id=file-upload&sig=secret" }] },
    } },
    moreGenerated: { message: {
      id: "message-more", author: { role: "tool" }, content: { content_type: "execution_output" },
      metadata: {
        artifacts: [
          { file_id: "file-vector", title: "diagram", mime_type: "image/svg+xml" },
          { audio_asset_pointer: "file-service://file-audio", title: "narration" },
          { file_id: "file-table", title: "results" },
          { file_id: "file-unknown", title: "mystery" },
        ],
      },
    } },
    externalCitation: { message: {
      id: "message-external", author: { role: "assistant" }, content: { content_type: "text" },
      metadata: { citation: { url: "https://example.test/not-an-artifact.pdf" } },
    } },
    generated: { message: {
      id: "message-generated", author: { role: "tool" }, content: { content_type: "execution_output" },
      metadata: { ada_visualizations: [{ type: "chart", file_id: "file-chart", title: "Chart" }] },
    } },
    sandboxArtifact: { message: {
      id: "message-sandbox", author: { role: "assistant" },
      content: { content_type: "text", parts: ["[Report](sandbox:/mnt/data/report.pdf)"] },
      metadata: { content_references: [{ type: "file", source: "my_files", id: "file-library-upload", name: "source.pdf" }] },
    } },
    toolPreview: { message: {
      id: "message-preview", author: { role: "tool", name: "container.open_image" }, content: { content_type: "execution_output" },
      metadata: { attachments: [{ id: "file-preview", name: "/mnt/data/render/page-1.png", mime_type: "image/png" }] },
    } },
    trustedSearchResult: { message: {
      id: "message-search", author: { role: "assistant" }, content: { content_type: "text" },
      metadata: { search_result: { url: "https://images.openai.com/static/search-result.png", title: "Not an artifact" } },
    } },
    uploadedReferencedByTool: { message: {
      id: "message-reference", author: { role: "tool" }, content: { content_type: "execution_output" },
      metadata: { file_id: "file-upload" },
    } },
  },
};
const entries = api.scanConversationMedia(conversation);
assert(entries.some(entry => entry.canonicalId === "file-upload" && entry.origin === "uploaded"));
assert(entries.some(entry => entry.canonicalId === "file-chart" && entry.origin === "generated"));
assert(entries.some(entry => entry.originalFilename === "report.pdf" && entry.origin === "generated" && entry.sourceUrl.includes("/interpreter/download?message_id=message-sandbox&sandbox_path=")));
assert(entries.some(entry => entry.canonicalId === "file-library-upload" && entry.origin === "uploaded"));
assert(!entries.some(entry => entry.canonicalId === "file-preview"));
assert(!entries.some(entry => entry.sourceUrl === "https://example.test/not-an-artifact.pdf"));
assert(!entries.some(entry => entry.sourceUrl === "https://images.openai.com/static/search-result.png"));
const artifactCounts = api.getArtifactCounts(entries);
assert.equal(artifactCounts.total, entries.length);
assert.equal(artifactCounts.generated + artifactCounts.uploaded, artifactCounts.total);
assert.equal(artifactCounts.uploaded, entries.filter(entry => entry.origin === "uploaded").length);

const workConversation = {
  title: "ChatGPT Work archive",
  conversation_id: "work-conversation",
  mapping: {
    generatedImage: { message: {
      id: "message-work-image",
      author: { role: "tool", name: "work-image-tool" },
      content: { content_type: "multimodal_text", parts: [{
        content_type: "image_asset_pointer",
        asset_pointer: "sediment://file-work-generated",
        size_bytes: 2115045,
        width: 1254,
        height: 1254,
      }] },
      metadata: { image_gen_title: "Friendly Robot Organizes a Digital Archive" },
    } },
    generatedFiles: { message: {
      id: "message-work-files",
      author: { role: "assistant" },
      content: { content_type: "text", parts: [
        "[Chart](sandbox:/workspace/scratch/fixture/loggpt-artifact-test-chart.png)\n"
          + "[Data](sandbox:/workspace/scratch/fixture/loggpt-artifact-test-data.csv)\n"
          + "[Diagram](sandbox:/workspace/scratch/fixture/loggpt-artifact-test-diagram.svg)\n"
          + "[Notes](sandbox:/workspace/scratch/fixture/loggpt-artifact-test-notes.md)",
      ] },
      metadata: {},
    } },
    uploadedImages: { message: {
      id: "message-work-uploaded",
      author: { role: "user" },
      content: { content_type: "multimodal_text", parts: [
        { content_type: "image_asset_pointer", asset_pointer: "sediment://file-work-upload-1", width: 441, height: 207 },
        { content_type: "image_asset_pointer", asset_pointer: "sediment://file-work-upload-2", width: 493, height: 409 },
      ] },
      metadata: { attachments: [
        { id: "file-work-upload-1", library_file_id: "libfile-work-upload-1", name: "uploaded-one.png", mime_type: "image/png" },
        { id: "file-work-upload-2", library_file_id: "libfile-work-upload-2", name: "uploaded-two.png", mime_type: "image/png" },
      ] },
    } },
  },
};
const workEntries = api.scanConversationMedia(workConversation);
const workCounts = api.getArtifactCounts(workEntries);
assert.deepEqual({ ...workCounts }, { total: 7, generated: 5, uploaded: 2 });
assert(workEntries.some(entry => entry.canonicalId === "file-work-generated" && entry.origin === "generated"));
assert(workEntries.some(entry => entry.canonicalId === "file-work-generated" && entry.originalFilename === "Friendly Robot Organizes a Digital Archive"));
assert(workEntries.some(entry => entry.sourceUrl?.includes("sandbox_path=%2Fworkspace%2Fscratch%2Ffixture%2Floggpt-artifact-test-chart.png")));
assert.equal(workEntries.filter(entry => entry.canonicalId === "file-work-upload-1").length, 1);

function storedZipEntries(bytes) {
  const result = new Map();
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const size = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = bytes.subarray(nameStart, nameStart + nameLength).toString("utf8");
    result.set(name, bytes.subarray(dataStart, dataStart + size));
    offset = dataStart + size;
  }
  return result;
}

const progressEvents = [];
const exportController = new AbortController();
api.buildArchiveZipBlob(
  "archive",
  conversation,
  entries,
  "token",
  { includeGenerated: true, includeUploaded: true },
  { signal: exportController.signal, onProgress: event => progressEvents.push(event) }
)
  .then(async blob => {
    assert.equal(blob.type, "application/vnd.loggpt.archive");
    const bytes = Buffer.from(await blob.arrayBuffer());
    assert.equal(bytes.readUInt32LE(0), 0x04034b50, "LGPT remains a standard ZIP container");
    const files = storedZipEntries(bytes);
    assert(files.has("archive.json"));
    assert(files.has("archive/artifact-manifest.json"));
    assert([...files.keys()].some(name => name.endsWith("final-chart.png")), `${[...files.keys()].join("\n")}\n${fetchCalls.map(call => call.url).join("\n")}`);
    assert([...files.keys()].some(name => name.endsWith("diagram.svg")));
    assert([...files.keys()].some(name => name.endsWith("narration.mp3")));
    assert([...files.keys()].some(name => name.endsWith("results.tsv")));
    assert([...files.keys()].some(name => name.endsWith("mystery.bin")));
    assert(fetchCalls.some(call => call.url.includes("/estuary/content?id=file-chart")));
    assert([...files.keys()].some(name => name.includes("archive/artifacts/uploaded/input.png")));
    assert([...files.keys()].some(name => name.endsWith("archive/artifacts/generated/report.pdf")));
    assert([...files.keys()].some(name => name.endsWith("archive/artifacts/uploaded/source.pdf")));
    assert(!files.get("archive/artifact-manifest.json").toString("utf8").includes("sig=secret"));
    const manifest = JSON.parse(files.get("archive/artifact-manifest.json").toString("utf8"));
    assert.equal(manifest.format_version, 2);
    assert(manifest.artifacts.some(item => item.saved_filename === "narration.mp3" && item.detected_mime_type === "audio/mpeg"));
    assert(!fetchCalls.some(call => call.url.startsWith("https://example.test/")));
    assert(progressEvents.some(event => event.phase === "artifacts" && event.completed === entries.length && event.total === entries.length));
    assert(progressEvents.some(event => event.phase === "packaging" && event.completed === event.total));
    assert(fetchCalls.filter(call => call.url.includes("backend-api")).every(call => call.options.signal && !call.options.signal.aborted));

    const cancelledController = new AbortController();
    const cancelledProgress = [];
    await assert.rejects(
      api.buildArchiveZipBlob(
        "cancelled",
        conversation,
        entries,
        "token",
        { includeGenerated: true, includeUploaded: true },
        {
          signal: cancelledController.signal,
          onProgress(event) {
            cancelledProgress.push(event);
            if (event.phase === "artifacts" && event.completed === 1) cancelledController.abort();
          },
        }
      ),
      error => error?.name === "AbortError"
    );
    assert(cancelledProgress.some(event => event.phase === "artifacts" && event.completed === 1));
    assert(!cancelledProgress.some(event => event.phase === "packaging"));

    const workBlob = await api.buildArchiveZipBlob(
      "work-archive",
      workConversation,
      workEntries,
      "token",
      { includeGenerated: true, includeUploaded: true }
    );
    const workFiles = storedZipEntries(Buffer.from(await workBlob.arrayBuffer()));
    const workManifest = JSON.parse(workFiles.get("work-archive/artifact-manifest.json").toString("utf8"));
    assert.equal(workManifest.item_count, 7);
    assert(workManifest.artifacts.every(item => item.download_status === "downloaded"));
    assert([...workFiles.keys()].some(name => name.endsWith("Friendly_Robot_Organizes_a_Digital_Archive.png")));
    assert([...workFiles.keys()].some(name => name.endsWith("loggpt-artifact-test-chart.png")));
    assert([...workFiles.keys()].some(name => name.endsWith("uploaded-one.png")));

    let headerSignal;
    let streamCancelled = false;
    context.setTimeout = (callback, delay) => setTimeout(callback, Math.min(delay, 20));
    context.fetch = (url, options) => {
      if (url.endsWith("id=stall-headers")) {
        headerSignal = options.signal;
        return new Promise(() => {});
      }
      if (url.endsWith("id=stall-body")) {
        const body = new ReadableStream({ cancel() { streamCancelled = true; } });
        return Promise.resolve(new Response(body));
      }
      return Promise.resolve(new Response(new Uint8Array([1, 2, 3])));
    };
    const stalledEntries = ["stall-headers", "stall-body", "available"].map(id => ({
      sourceUrl: `https://chatgpt.com/backend-api/estuary/content?id=${id}`,
      savedFilename: `${id}.bin`,
      origin: "generated",
    }));
    const stalledArchive = await api.buildArchiveZipBlob("stalled", conversation, stalledEntries, "token",
      { includeGenerated: true, includeUploaded: false });
    const stalledFiles = storedZipEntries(Buffer.from(await stalledArchive.arrayBuffer()));
    const stalledManifest = JSON.parse(stalledFiles.get("stalled/artifact-manifest.json").toString("utf8"));
    assert.deepEqual(stalledManifest.artifacts.map(item => item.download_status), ["failed", "failed", "downloaded"]);
    assert(headerSignal.aborted, "A header timeout must abort the underlying fetch");
    assert(streamCancelled, "A body timeout must cancel the underlying reader");

    class UnreadableArtifact extends Blob {
      async arrayBuffer() {
        throw new DOMException("The I/O read operation failed.", "NotReadableError");
      }
    }

    let onStalledArtifactRead;
    class StalledArtifact extends Blob {
      arrayBuffer() {
        onStalledArtifactRead?.();
        return new Promise(() => {});
      }
    }

    context.fetch = async url => {
      const ArtifactBlob = url.endsWith("id=unreadable") ? UnreadableArtifact : StalledArtifact;
      if (url.endsWith("id=available")) return new Response("%PDF-1.7\nfixture");
      // The header slice can be read, but reading the entire artifact for the ZIP fails.
      return {
        ok: true,
        headers: new Headers({ "content-type": "application/pdf" }),
        blob: async () => new ArtifactBlob(["%PDF-1.7\nfixture"], { type: "application/pdf" }),
      };
    };
    const readFailureEntries = ["unreadable", "stalled-read", "available"].map(id => ({
      canonicalId: id,
      sourceUrl: `https://chatgpt.com/backend-api/estuary/content?id=${id}`,
      originalFilename: `${id}.pdf`,
      origin: "generated",
    }));
    const readProgress = [];
    const partialArchive = await api.buildArchiveZipBlob("partial", conversation, readFailureEntries, "token",
      { includeGenerated: true, includeUploaded: false }, { onProgress: event => readProgress.push(event) });
    const partialFiles = storedZipEntries(Buffer.from(await partialArchive.arrayBuffer()));
    const partialManifest = JSON.parse(partialFiles.get("partial/artifact-manifest.json").toString("utf8"));
    assert.deepEqual(partialManifest.artifacts.map(item => item.download_status), ["failed", "failed", "downloaded"]);
    assert.match(partialManifest.artifacts[0].failure_reason, /NotReadableError/);
    assert.match(partialManifest.artifacts[1].failure_reason, /timed out/i);
    for (const artifact of partialManifest.artifacts.slice(0, 2)) {
      assert.equal(artifact.relative_path, null);
      assert.equal(artifact.sha256, null);
    }
    assert.deepEqual([...partialFiles.keys()], [
      "partial.json", "partial/artifact-manifest.json", "partial/artifacts/generated/available.pdf",
    ]);
    assert(readProgress.some(event => event.phase === "artifacts"
      && event.completed === 3 && event.successful === 1 && event.failed === 2));
    const abortRead = new AbortController();
    onStalledArtifactRead = () => abortRead.abort();
    await assert.rejects(
      api.buildArchiveZipBlob("aborted-read", conversation, readFailureEntries.slice(1), "token",
        { includeGenerated: true }, { signal: abortRead.signal }),
      { name: "AbortError" }
    );
    console.log("LogGPT exporter tests passed");
  })
  .catch(error => { console.error(error); process.exitCode = 1; });
