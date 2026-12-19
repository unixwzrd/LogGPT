(function() {
  const { text: t, language } = globalThis.LogGPTText;
  const STORAGE_KEYS = {
    promptOnDownload: "loggpt.promptOnDownload",
    includeMediaByDefault: "loggpt.includeMediaByDefault",
    includeGenerated: "loggpt.includeGenerated",
    includeUploaded: "loggpt.includeUploaded",
    includeThumbnails: "loggpt.includeThumbnails",
    basicUpgradeNoticeDismissed: "loggpt.basicUpgradeNoticeDismissed",
  };

  function getStorageArea() {
    if (typeof browser !== "undefined" && browser.storage?.local) {
      return browser.storage.local;
    }
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      return chrome.storage.local;
    }
    return null;
  }

  function getRuntime() {
    if (typeof browser !== "undefined" && browser.runtime) return browser.runtime;
    if (typeof chrome !== "undefined" && chrome.runtime) return chrome.runtime;
    return null;
  }

  function getTabs() {
    if (typeof browser !== "undefined" && browser.tabs) return browser.tabs;
    if (typeof chrome !== "undefined" && chrome.tabs) return chrome.tabs;
    return null;
  }

  function claudeToolbarScripts(tabURL) {
    let location;
    try { location = new URL(tabURL); } catch { return null; }
    if (location.protocol !== "https:" || location.username || location.password
      || globalThis.LogGPTSources?.resolve(location)?.kind !== "claude") return null;
    // Use only the extension's packaged Claude content scripts, in manifest order.
    return getRuntime()?.getManifest?.()?.content_scripts?.find(script =>
      script.matches?.includes("https://claude.ai/*"))?.js || null;
  }

  function getScripting() {
    if (typeof browser !== "undefined" && browser.scripting) return browser.scripting;
    if (typeof chrome !== "undefined" && chrome.scripting) return chrome.scripting;
    return null;
  }

  async function requestConversationExport(tabs, tab, fallbackFiles) {
    const send = () => tabs.sendMessage(tab.id, { type: "loggpt.downloadCurrentConversation" }, { frameId: 0 });
    const scripting = fallbackFiles?.length ? getScripting() : null;
    try {
      const reply = await send();
      if (reply != null || !scripting?.executeScript) return reply;
    } catch (error) {
      if (!scripting?.executeScript) throw error;
    }
    // This runs only after the user clicks Download on a recognized Claude tab,
    // if Safari did not deliver the command to a resident content script.
    await scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: fallbackFiles });
    return send();
  }

  async function requestEntitlement() {
    const runtime = getRuntime();
    if (!runtime?.sendMessage) return { hasPlus: false, displayPrice: null };
    try {
      const response = await runtime.sendMessage({ type: "loggpt.getPlusEntitlement" });
      return {
        hasPlus: response?.hasPlus === true,
        displayPrice: response?.displayPrice || null,
        source: response?.source || "basic",
      };
    } catch (error) {
      console.error("[LogGPT Plus] Could not check entitlement", error);
      return { hasPlus: false, displayPrice: null, source: "unavailable" };
    }
  }

  async function readSettings() {
    const storage = getStorageArea();
    if (!storage) {
      return {
        promptOnDownload: localStorage.getItem(STORAGE_KEYS.promptOnDownload) !== "false",
        includeMediaByDefault: localStorage.getItem(STORAGE_KEYS.includeMediaByDefault) !== "false",
        includeGenerated: localStorage.getItem(STORAGE_KEYS.includeGenerated) !== "false",
        includeUploaded: localStorage.getItem(STORAGE_KEYS.includeUploaded) !== "false",
        includeThumbnails: localStorage.getItem(STORAGE_KEYS.includeThumbnails) !== "false",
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

  async function writeSettings(settings) {
    const storage = getStorageArea();
    if (!storage) {
      localStorage.setItem(STORAGE_KEYS.promptOnDownload, String(settings.promptOnDownload));
      localStorage.setItem(STORAGE_KEYS.includeMediaByDefault, String(settings.includeMediaByDefault));
      localStorage.setItem(STORAGE_KEYS.includeGenerated, String(settings.includeGenerated));
      localStorage.setItem(STORAGE_KEYS.includeUploaded, String(settings.includeUploaded));
      localStorage.setItem(STORAGE_KEYS.includeThumbnails, String(settings.includeThumbnails));
      return;
    }
    await storage.set({
      [STORAGE_KEYS.promptOnDownload]: settings.promptOnDownload,
      [STORAGE_KEYS.includeMediaByDefault]: settings.includeMediaByDefault,
      [STORAGE_KEYS.includeGenerated]: settings.includeGenerated,
      [STORAGE_KEYS.includeUploaded]: settings.includeUploaded,
      [STORAGE_KEYS.includeThumbnails]: settings.includeThumbnails,
    });
  }

  async function initialize() {
    document.documentElement.lang = language();
    for (const element of document.querySelectorAll("[data-message]")) {
      element.textContent = t(element.dataset.message, element.textContent);
    }

    const generatedCheckbox = document.getElementById("include-generated");
    const uploadedCheckbox = document.getElementById("include-uploaded");
    const thumbnailsCheckbox = document.getElementById("include-thumbnails");
    const artifactCheckboxes = [generatedCheckbox, uploadedCheckbox, thumbnailsCheckbox];
    const downloadArtifactsCheckbox = document.getElementById("download-artifacts");
    const askEveryTimeCheckbox = document.getElementById("ask-every-time");
    const savedMessage = document.getElementById("saved-message");
    const downloadButton = document.getElementById("download-current-conversation");
    const downloadStatus = document.getElementById("download-status");

    downloadButton.addEventListener("click", async () => {
      if (downloadButton.disabled) return;
      downloadButton.disabled = true;
      downloadStatus.textContent = t("opening_export", "Opening export in the current tab…");
      let fallbackFiles = null;
      try {
        const tabs = getTabs();
        if (!tabs?.query || !tabs?.sendMessage) {
          downloadStatus.textContent = t("no_tab_access", "This browser cannot contact the current tab. Use the in-page download button.");
          return;
        }
        const [tab] = await tabs.query({ active: true, currentWindow: true });
        if (tab?.id == null) {
          downloadStatus.textContent = t("open_conversation", "Open a ChatGPT or Claude conversation first.");
          return;
        }
        fallbackFiles = claudeToolbarScripts(tab.url);
        const response = await requestConversationExport(tabs, tab, fallbackFiles);
        if (response?.started) {
          window.close();
        } else {
          downloadStatus.textContent = response?.error || t("reload_conversation", "Reload the conversation page to reconnect LogGPT, then try again.");
        }
      } catch (error) {
        downloadStatus.textContent = fallbackFiles
          ? t("allow_claude_reload", "Allow LogGPT on claude.ai in Safari, then reload this conversation and try again.")
          : t("allow_reload", "Open a ChatGPT or Claude conversation, allow LogGPT on that site, and reload the page after updating the extension.");
      } finally {
        downloadButton.disabled = false;
      }
    });

    function updateArtifactControls(resetSelection = false) {
      const enabled = downloadArtifactsCheckbox.checked;
      for (const checkbox of artifactCheckboxes) {
        checkbox.disabled = !enabled;
        if (resetSelection) checkbox.checked = enabled;
      }
    }

    async function loadSettings() {
      const settings = await readSettings();
      downloadArtifactsCheckbox.checked = settings.includeMediaByDefault;
      generatedCheckbox.checked = downloadArtifactsCheckbox.checked && settings.includeGenerated;
      uploadedCheckbox.checked = downloadArtifactsCheckbox.checked && settings.includeUploaded;
      thumbnailsCheckbox.checked = downloadArtifactsCheckbox.checked && settings.includeThumbnails;
      askEveryTimeCheckbox.checked = settings.promptOnDownload;
      updateArtifactControls();
    }

    async function persist() {
      const nextSettings = {
        promptOnDownload: askEveryTimeCheckbox.checked,
        includeMediaByDefault: downloadArtifactsCheckbox.checked,
        includeGenerated: generatedCheckbox.checked,
        includeUploaded: uploadedCheckbox.checked,
        includeThumbnails: thumbnailsCheckbox.checked,
      };
      await writeSettings(nextSettings);
      savedMessage.textContent = t("settings_saved", "Saved");
      window.setTimeout(() => {
        if (savedMessage.textContent === t("settings_saved", "Saved")) {
          savedMessage.textContent = "";
        }
      }, 1200);
    }

    const usesFiles = getRuntime()?.getManifest?.()?.content_scripts?.some(
      script => script.js?.includes("mobile-export.js")
    );

    async function showEntitlement() {
      savedMessage.textContent = t("checking_plus", "Checking Plus access…");
      const entitlement = await requestEntitlement();
      const hasPlus = entitlement.hasPlus;
      document.getElementById("product-heading").textContent = hasPlus ? "LogGPT Plus" : "LogGPT";
      document.getElementById("locked").hidden = hasPlus || Boolean(usesFiles);
      document.getElementById("mobile-basic").hidden = hasPlus || !usesFiles;
      document.getElementById("plus-settings").hidden = !hasPlus;
      const upgradeButton = document.getElementById("open-loggpt");
      upgradeButton.textContent = entitlement.displayPrice
        ? t("upgrade_price", "Upgrade to LogGPT Plus — {1}", entitlement.displayPrice)
        : t("get_plus_ellipsis", "Get LogGPT Plus…");
      if (hasPlus) {
        await loadSettings();
      }
      savedMessage.textContent = "";
      return hasPlus;
    }

    document.getElementById("open-loggpt").addEventListener("click", async () => {
      const runtime = getRuntime();
      const response = await runtime?.sendMessage?.({ type: "loggpt.openContainingApp" });
      if (response?.opened !== false) {
        window.close();
      } else if (response.message) {
        savedMessage.textContent = response.message;
      }
    });
    document.getElementById("refresh-entitlement").addEventListener("click", showEntitlement);

    generatedCheckbox.addEventListener("change", persist);
    uploadedCheckbox.addEventListener("change", persist);
    thumbnailsCheckbox.addEventListener("change", persist);
    askEveryTimeCheckbox.addEventListener("change", persist);
    downloadArtifactsCheckbox.addEventListener("change", () => {
      updateArtifactControls(true);
      return persist();
    });
    document.getElementById("reset-defaults").addEventListener("click", async () => {
      downloadArtifactsCheckbox.checked = true;
      askEveryTimeCheckbox.checked = true;
      updateArtifactControls(true);
      await persist();
      const storage = getStorageArea();
      if (storage) {
        await storage.remove(STORAGE_KEYS.basicUpgradeNoticeDismissed);
      } else {
        localStorage.removeItem(STORAGE_KEYS.basicUpgradeNoticeDismissed);
      }
      savedMessage.textContent = t("reset_done", "Defaults restored");
    });
    await showEntitlement();
  }

  initialize().catch(error => {
    console.error("[LogGPT Plus]", error);
  });
})();
