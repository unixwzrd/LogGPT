const interfaceText = window.LogGPTMacText;
document.documentElement.lang = interfaceText.language;

function text(key, value = "") {
    return interfaceText.messages[key].replace(/\$1/g, () => value);
}

for (const element of document.querySelectorAll("[data-message]")) {
    element.textContent = text(element.dataset.message);
}
for (const element of document.querySelectorAll("[data-alt-message]")) {
    element.setAttribute("alt", text(element.dataset.altMessage));
}
for (const element of document.querySelectorAll("[data-label-message]")) {
    element.setAttribute("aria-label", text(element.dataset.labelMessage));
}

function show(enabled, useSettingsInsteadOfPreferences) {
    if (useSettingsInsteadOfPreferences) {
        document.getElementsByClassName('state-on')[0].innerText = text("settings_active");
        document.getElementsByClassName('state-off')[0].innerText = text("settings_inactive");
        document.getElementsByClassName('state-unknown')[0].innerText = text("settings_hint");
        document.getElementsByClassName('open-preferences')[0].innerText = text("open_settings");
    } else {
        document.getElementsByClassName('state-on')[0].innerText = text("preferences_active");
        document.getElementsByClassName('state-off')[0].innerText = text("preferences_hint");
        document.getElementsByClassName('state-unknown')[0].innerText = text("preferences_hint");
        document.getElementsByClassName('open-preferences')[0].innerText = text("open_preferences");
    }

    if (typeof enabled === "boolean") {
        document.body.classList.toggle(`state-on`, enabled);
        document.body.classList.toggle(`state-off`, !enabled);
    } else {
        document.body.classList.remove(`state-on`);
        document.body.classList.remove(`state-off`);
    }
}

function openPreferences() {
    webkit.messageHandlers.controller.postMessage("open-preferences");
}

function updatePlusPurchase(status) {
    const purchaseButton = document.getElementById("purchase-plus");
    const restoreButton = document.getElementById("restore-purchases");
    const statusText = document.getElementById("plus-status");
    const heading = document.getElementById("plus-heading");
    const eyebrow = document.getElementById("plus-eyebrow");
    const sourceText = document.getElementById("plus-source");
    const debugControls = document.getElementById("debug-plus-controls");
    if (!purchaseButton || !restoreButton || !statusText) return;

    statusText.innerText = status.message || "";
    purchaseButton.disabled = Boolean(status.isLoading || status.hasPlus || !status.displayPrice);
    restoreButton.disabled = Boolean(status.isLoading);
    purchaseButton.hidden = Boolean(status.hasPlus);
    restoreButton.hidden = Boolean(status.hasPlus);
    heading.innerText = status.hasPlus ? text("plus_active") : text("get_plus");
    eyebrow.innerText = status.hasPlus ? text("plus_unlocked") : text("one_time");
    sourceText.innerText = status.entitlementSource ? text("entitlement_status", status.entitlementSource) : "";
    debugControls.hidden = !status.showDebugControls;
    if (status.displayPrice) {
        purchaseButton.innerText = text("upgrade_price", status.displayPrice);
    }
}

function sendAction(action) {
    webkit.messageHandlers.controller.postMessage({ action });
}

document.querySelector("button.open-preferences").addEventListener("click", openPreferences);
document.getElementById("purchase-plus").addEventListener("click", () => sendAction("purchase-plus"));
document.getElementById("restore-purchases").addEventListener("click", () => sendAction("restore-purchases"));
document.getElementById("reset-plus-development-cache").addEventListener("click", () => sendAction("reset-plus-development-cache"));
