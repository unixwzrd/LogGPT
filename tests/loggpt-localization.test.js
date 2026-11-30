"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const readJSON = path => JSON.parse(fs.readFileSync(path, "utf8"));
const locales = ["de", "en", "es", "fr", "it", "ja", "pt"];
const placeholders = message => (message.match(/\{\d+\}|\$\d+|%@/g) || []).sort();
const catalog = locale => readJSON(`_locales/${locale}/messages.json`);

test("all translated extension catalogs cover the English messages and their substitutions", () => {
  const catalogs = Object.fromEntries(locales.map(locale => [locale, catalog(locale)]));
  const english = catalogs.en;
  for (const [locale, messages] of Object.entries(catalogs)) {
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(english).sort(), locale);
    assert.equal(messages.locale_identifier.message, locale);
    for (const [key, { message }] of Object.entries(messages)) {
      assert(message.trim(), `${locale}: ${key}`);
      assert.deepEqual(placeholders(message), placeholders(english[key].message), `${locale}: ${key}`);
    }
  }

  const manifests = [
    "manifest-v2.json", "manifest-v2-plus.json", "manifest-v3.json", "manifest-v3-plus.json",
    "LogGPT/LogGPT Plus Extension/Resources/manifest.json", "LogGPT/Mobile/Resources/manifest.json",
  ];
  for (const path of manifests) {
    const manifest = readJSON(path);
    assert.equal(manifest.default_locale, "en", path);
    const scripts = manifest.content_scripts[0].js;
    assert.equal(scripts[0], "localization.js", path);
    const descriptionKey = manifest.description.match(/^__MSG_(\w+)__$/)?.[1];
    assert(descriptionKey, `${path}: expected a localized description`);
    for (const [locale, messages] of Object.entries(catalogs)) {
      const description = messages[descriptionKey]?.message;
      assert.equal(typeof description, "string", `${path}: ${locale} description`);
      assert(description.trim(), `${path}: ${locale} description is empty`);
      assert(description.length <= 112, `${path}: ${locale} description is ${description.length} characters (maximum 112)`);
    }
  }
});

test("native app, Mac window, and Files action catalogs include all supported languages", () => {
  for (const path of [
    "LogGPT/LogGPT/Resources/Localizable.xcstrings",
    "LogGPT/LogGPT/Resources/MacInterface.xcstrings",
    "LogGPT/Mobile/InfoPlist.xcstrings",
  ]) {
    const { strings, sourceLanguage } = readJSON(path);
    assert.equal(sourceLanguage, "en");
    for (const [key, { extractionState, localizations }] of Object.entries(strings)) {
      // Xcode can add the internal bundle name when archiving the Files action.
      if (key === "CFBundleName" && extractionState === "extracted_with_value") continue;
      const english = localizations.en?.stringUnit?.value ?? key;
      for (const language of locales.filter(locale => locale !== "en")) {
        const translation = localizations[language]?.stringUnit?.value;
        assert(translation?.trim(), `${path}: ${language}: ${key}`);
        assert.deepEqual(placeholders(translation), placeholders(english), `${path}: ${language}: ${key}`);
      }
    }
  }
});

test("localized substitutions can reorder and the HTML helper escapes prices and text", () => {
  const messages = catalog("ja");
  const context = vm.createContext({
    browser: {
      i18n: {
        getMessage: key => messages[key]?.message || "",
      },
    },
  });
  vm.runInContext(fs.readFileSync("localization.js", "utf8"), context);
  assert.equal(context.LogGPTText.language(), "ja");
  assert.equal(context.LogGPTText.text("history_progress", "{1} messages across {2} pages.", 38, 2),
    "2ページの履歴から38件のメッセージを収集しました。");
  assert.equal(context.LogGPTText.text("missing", "English fallback {1}", "x"), "English fallback x");
  assert.match(context.LogGPTText.html("upgrade_price", "Upgrade — {1}", "<{3}>"), /&lt;\{3\}&gt;/);
});
