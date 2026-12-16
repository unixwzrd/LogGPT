"use strict";

const assert = require("assert");
const fs = require("fs");
const vm = require("vm");

class FakeElement {
  constructor() {
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.textContent = "";
    this.listeners = {};
  }

  addEventListener(type, listener) {
    this.listeners[type] = listener;
  }

  async trigger(type) {
    return this.listeners[type]?.();
  }
}

(async () => {
  const ids = [
    "include-generated", "include-uploaded", "include-thumbnails", "download-artifacts", "ask-every-time",
    "saved-message", "product-heading", "locked", "mobile-basic", "plus-settings", "open-loggpt",
    "refresh-entitlement", "reset-defaults",
    "download-current-conversation", "download-status",
  ];
  const elements = Object.fromEntries(ids.map(id => [id, new FakeElement()]));
  let hasPlus = false;
  let closeCount = 0;
  let activeTabs = [{ id: 7 }];
  let exportResponse = { started: true };
  let disconnected = false;
  const exportRequests = [];
  const stored = {
    "loggpt.promptOnDownload": true,
    "loggpt.includeMediaByDefault": true,
    "loggpt.includeGenerated": true,
    "loggpt.includeUploaded": true,
  };
  const context = {
    console,
    URL,
    document: { documentElement: {}, querySelectorAll: () => [], getElementById: id => elements[id] },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    window: { close: () => { closeCount += 1; }, setTimeout: () => {} },
    browser: {
      tabs: {
        async query(query) {
          assert.equal(query.active, true);
          assert.equal(query.currentWindow, true);
          return activeTabs;
        },
        async sendMessage(tabId, message, options) {
          assert.equal(tabId, 7);
          assert.equal(message.type, "loggpt.downloadCurrentConversation");
          assert.equal(options.frameId, 0);
          exportRequests.push(message);
          if (disconnected) throw new Error("Receiving end does not exist");
          return exportResponse;
        },
      },
      storage: {
        local: {
          async get() { return { ...stored }; },
          async set(values) { Object.assign(stored, values); },
          async remove(key) { delete stored[key]; },
        },
      },
      runtime: {
        async sendMessage(message) {
          if (message.type === "loggpt.openContainingApp") return { opened: true };
          return { hasPlus, displayPrice: "$2.99", source: hasPlus ? "verified-cache" : "basic" };
        },
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync("localization.js", "utf8"), context);
  vm.runInContext(fs.readFileSync("conversation-sources.js", "utf8"), context);
  vm.runInContext(fs.readFileSync("options.js", "utf8"), context);
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(elements["plus-settings"].hidden, true);
  // Basic and Plus share the fallback; the page still applies entitlement rules.
  const previousSettings = JSON.stringify(stored);
  await elements["download-current-conversation"].trigger("click");
  assert.equal(closeCount, 1);
  assert.equal(exportRequests.length, 1);
  assert.equal(JSON.stringify(stored), previousSettings);
  exportResponse = { started: false, error: "An export is already running." };
  await elements["download-current-conversation"].trigger("click");
  assert.equal(closeCount, 1);
  assert.equal(elements["download-status"].textContent, exportResponse.error);
  disconnected = true;
  await elements["download-current-conversation"].trigger("click");
  assert.match(elements["download-status"].textContent, /reload/);
  assert.equal(elements["download-current-conversation"].disabled, false);
  disconnected = false;
  activeTabs = [];
  await elements["download-current-conversation"].trigger("click");
  assert.match(elements["download-status"].textContent, /Open a ChatGPT/);
  assert.equal(closeCount, 1);
  activeTabs = [{ id: 7 }];
  exportResponse = undefined;
  await elements["download-current-conversation"].trigger("click");
  assert.match(elements["download-status"].textContent, /Reload/);
  const availableTabs = context.browser.tabs;
  delete context.browser.tabs;
  await elements["download-current-conversation"].trigger("click");
  assert.match(elements["download-status"].textContent, /cannot contact/);
  context.browser.tabs = availableTabs;
  exportResponse = { started: true };
  hasPlus = true;
  await elements["refresh-entitlement"].trigger("click");
  assert.equal(elements["plus-settings"].hidden, false);
  assert.equal(elements["download-artifacts"].checked, true);
  const master = elements["download-artifacts"];
  const thumbnails = elements["include-thumbnails"];
  const categories = [elements["include-generated"], elements["include-uploaded"], thumbnails];
  assert(categories.every(checkbox => checkbox.checked && !checkbox.disabled));
  thumbnails.checked = false;
  await thumbnails.trigger("change");
  await elements["refresh-entitlement"].trigger("click");
  assert.equal(thumbnails.checked, false);

  master.checked = false;
  await master.trigger("change");
  assert(categories.every(checkbox => !checkbox.checked && checkbox.disabled));
  assert.equal(stored["loggpt.includeThumbnails"], false);
  master.checked = true;
  await master.trigger("change");
  assert(categories.every(checkbox => checkbox.checked && !checkbox.disabled));
  assert.equal(stored["loggpt.includeThumbnails"], true);

  master.checked = false;
  await master.trigger("change");
  await elements["reset-defaults"].trigger("click");
  assert.equal(master.checked, true);
  assert(categories.every(checkbox => checkbox.checked && !checkbox.disabled));
  assert.equal(stored["loggpt.includeThumbnails"], true);

  await elements["open-loggpt"].trigger("click");
  assert.equal(closeCount, 2);

  const claudePath = "/chat/11111111-1111-4111-8111-111111111111";
  const injections = [];
  const manifest = JSON.parse(fs.readFileSync("manifest-v3.json", "utf8"));
  context.browser.runtime.getManifest = () => manifest;
  context.browser.scripting = {
    async executeScript(details) {
      injections.push(JSON.parse(JSON.stringify(details)));
      disconnected = false;
    },
  };
  activeTabs = [{ id: 7, url: `https://claude.ai${claudePath}` }];
  disconnected = true;
  exportResponse = { started: true };
  const requestsBefore = exportRequests.length;
  await elements["download-current-conversation"].trigger("click");
  assert.equal(exportRequests.length - requestsBefore, 2, "Retry once after loading the missing listener");
  assert.equal(closeCount, 3);
  assert.deepEqual(injections, [{
    target: { tabId: 7, frameIds: [0] },
    files: manifest.content_scripts[0].js,
  }]);

  exportResponse = { started: false, error: "An export is already running." };
  await elements["download-current-conversation"].trigger("click");
  assert.equal(injections.length, 1, "Do not reinject when the page responds, even if busy");
  assert.equal(elements["download-status"].textContent, exportResponse.error);

  disconnected = true;
  for (const url of [`https://claude.ai.example.net${claudePath}`, "https://claude.ai/new", "https://chatgpt.com/c/thread"]) {
    activeTabs = [{ id: 7, url }];
    await elements["download-current-conversation"].trigger("click");
    assert.equal(injections.length, 1, "The fallback is limited to Claude conversation tabs");
  }
  activeTabs = [{ id: 7, url: `https://claude.ai${claudePath}` }];
  context.browser.scripting.executeScript = async () => { throw new Error("Permission denied"); };
  await elements["download-current-conversation"].trigger("click");
  assert.match(elements["download-status"].textContent, /Allow LogGPT on claude\.ai/);

  assert.equal(elements["mobile-basic"].hidden, true);
  context.browser.runtime.getManifest = () => ({
    content_scripts: [{ js: ["mobile-export.js"] }],
  });
  hasPlus = false;
  vm.runInContext(fs.readFileSync("options.js", "utf8"), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements["mobile-basic"].hidden, false);
  assert.equal(elements["locked"].hidden, true);
  assert.equal(elements["plus-settings"].hidden, true);
  assert.match(fs.readFileSync("options.html", "utf8"),
    /id="mobile-upgrade" href="loggpt:\/\/open" data-message="get_plus">Get LogGPT Plus/);
  hasPlus = true;
  await elements["refresh-entitlement"].trigger("click");
  assert.equal(elements["mobile-basic"].hidden, true);
  assert.equal(elements["plus-settings"].hidden, false);
  console.log("LogGPT options tests passed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
