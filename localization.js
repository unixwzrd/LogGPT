(function() {
  const i18n = (typeof browser !== "undefined" ? browser : globalThis.chrome)?.i18n;
  const htmlEntities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const language = () => (i18n?.getMessage?.("locale_identifier") || "en");
  const numberFormat = new Intl.NumberFormat(language());

  function text(key, fallback, ...values) {
    const substitutions = values.map(value => typeof value === "number" ? numberFormat.format(value) : String(value));
    // Resolve the language first, then substitute locally. WebKit can corrupt
    // text when a translation reorders its positional substitutions.
    const template = i18n?.getMessage?.(key) || fallback;
    return template.replace(/\{(\d+)\}/g, (match, index) => substitutions[Number(index) - 1] ?? match);
  }

  globalThis.LogGPTText = Object.freeze({
    text,
    html: (...args) => text(...args).replace(/[&<>"']/g, character => htmlEntities[character]),
    language,
  });
})();
