"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const { LogGPTSources: sources } = vm.runInNewContext(
    `${fs.readFileSync("conversation-sources.js", "utf8")}\n;globalThis`,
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

test("Claude preserves ordered rendered turns and code without making network requests", async () => {
    const code = "  print('synthetic fixture')\n";
    const pre = node({ selects: { code: node({ text: code }) } });
    const visible = node({ text: "Answer from Claude", groups: { pre: [pre] } });
    const hidden = node({ text: "Hidden tool output", hidden: true });
    const title = 'header[data-testid="chat-header"] h2';
    const turns = '[data-testid="user-message"], [data-testid="assistant-message"]';
    const file = '[data-testid="file-card-block"]';
    const open = '[data-testid="file-card-open"]';
    const card = name => node({ selects: { [open]: node({ text: name }) } });
    const user = node({ id: "user-message", text: "Prompt with an upload" });
    const upload = { ...node({ text: "input.csv" }), compareDocumentPosition: () => 4 };
    const unrelatedLaterControl = { ...node({ text: "not-an-attachment.pdf" }), compareDocumentPosition: () => 2 };
    user.closest = selector => selector === "article" ? {
        querySelectorAll: () => [upload, unrelatedLaterControl],
    } : null;
    const assistant = node({
        id: "assistant-message", text: "Answer plus unrelated toolbar text",
        groups: { ".standard-markdown": [visible, hidden], [file]: [card("report.pdf")] },
    });
    const column = node({ selects: { [title]: node({ text: "Fixture chat" }) }, groups: { [turns]: [user, assistant] } });
    const document = node({ selects: { 'main[data-testid="chat-column"]': column } });
    const result = await sources.load(source, { document, requestJSON() { assert.fail("Claude should only read the rendered page"); } });
    const data = JSON.parse(JSON.stringify(result));
    assert.equal(data.format, "loggpt.claude-visible");
    assert.equal(data.source.history_complete, null);
    assert.equal(data.source.rendered_history_complete, null);
    assert.equal(data.title, "Fixture chat");
    assert.equal(sources.origin(result), "claude");
    assert.deepEqual(data.messages.map(({ role, text }) => [role, text]), [
        ["user", "Prompt with an upload"], ["assistant", "Answer from Claude"],
    ]);
    assert.deepEqual(data.messages[1].code_blocks, [{ text: code }]);
    assert.deepEqual(data.messages[0].files, [{ visible_label: "input.csv", kind: "uploaded", status: "reference-only" }]);
    assert.deepEqual(data.messages[1].files, [{ visible_label: "report.pdf", kind: "generated", status: "reference-only" }]);
    assert.deepEqual(data.artifact_counts, { generated_references: 1, uploaded_references: 1, files_saved: 0 });
    await assert.rejects(sources.load(source, { document: node() }), /isn't visible/);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(sources.load(source, { document, signal: controller.signal }), { name: "AbortError" });
});

test("Claude joins overlapping virtualized windows without pretending missing turns were captured", async () => {
    const turns = '[data-testid="user-message"], [data-testid="assistant-message"]';
    const documentFor = (first, last, { branchAt, total = 12 } = {}) => {
        const entries = [];
        for (let position = first; position <= last; position++) {
            const id = position % 2 ? "user-message" : "assistant-message";
            const answer = node({ text: `Fixture message ${position}` });
            const turn = node({ id, text: answer.innerText, groups: { ".standard-markdown": [answer] } });
            const metadata = {
                "data-message-position": String(position), "data-message-count": String(total),
                "data-of": position === branchAt ? "different-branch" : `fixture-${position}`,
            };
            turn.closest = selector => selector === "article[data-transcript-row]"
                ? { getAttribute: name => metadata[name] || null } : null;
            entries.push(turn);
        }
        return node({ selects: { 'main[data-testid="chat-column"]': node({ groups: { [turns]: entries } }) } });
    };
    const snapshot = (first, last, options) => sources.load(source, { document: documentFor(first, last, options) });
    const lower = await snapshot(6, 12);
    assert.equal(lower.source.reported_message_count, 12);
    assert.equal(lower.source.captured_message_count, 7);
    assert.equal(lower.source.rendered_history_complete, false);
    const disjoint = await snapshot(1, 5);
    assert.strictEqual(sources.mergeClaudeSnapshots(lower, disjoint), lower);

    const partial = sources.mergeClaudeSnapshots(lower, await snapshot(3, 9));
    assert.equal(partial.source.rendered_history_complete, false);
    assert.equal(partial.source.captured_message_count, 10);
    const full = sources.mergeClaudeSnapshots(partial, await snapshot(1, 7));
    assert.equal(full.source.rendered_history_complete, true);
    assert.equal(full.source.history_complete, null, "A full rendered branch isn't the native server history");
    assert.equal(full.artifact_counts.files_saved, 0);
    assert.deepEqual(Array.from(full.messages, message => message.position), Array.from({ length: 12 }, (_, i) => i + 1));

    const fileRef = { visible_label: "same-name.pdf", kind: "generated", status: "reference-only" };
    const overlappingFiles = await snapshot(3, 9);
    overlappingFiles.messages.find(message => message.position === 6).files = [fileRef, fileRef];
    const withFiles = sources.mergeClaudeSnapshots(lower, overlappingFiles);
    const repeatedView = sources.mergeClaudeSnapshots(withFiles, overlappingFiles);
    assert.equal(repeatedView.artifact_counts.generated_references, 2, "Keep same-name cards without double-counting overlapping observations");

    const changedBranch = await snapshot(3, 9, { branchAt: 7 });
    assert.throws(() => sources.mergeClaudeSnapshots(lower, changedBranch), /branch changed/);
    const changedCount = await snapshot(3, 9, { total: 13 });
    assert.throws(() => sources.mergeClaudeSnapshots(lower, changedCount), /conversation changed/);
    assert.equal(await sources.load(source, { document: node(), allowPending: true }), null);
});

test("Claude inserts before the first visible right-side action, or leaves it to the toolbar", () => {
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
    assert.equal(sources.findClaudeButtonHost(document)?.container, header);
    assert.equal(sources.findClaudeButtonHost(document)?.before, files);
    actions.splice(0, actions.length, hidden);
    assert.equal(sources.findClaudeButtonHost(document), null);
});

test("the Claude proof is enabled only in the two Mac App Store extension manifests", () => {
    const permission = "https://claude.ai/*";
    for (const path of ["manifest-v3.json", "LogGPT/LogGPT Plus Extension/Resources/manifest.json"]) {
        const manifest = JSON.parse(fs.readFileSync(path, "utf8"));
        assert(manifest.host_permissions.includes(permission), path);
        assert(manifest.content_scripts.some(script => script.matches.includes(permission) && script.js.includes("LogGPT-conv-export.js")), path);
    }
    const mobile = JSON.parse(fs.readFileSync("LogGPT/Mobile/Resources/manifest.json", "utf8"));
    assert(!mobile.host_permissions.includes(permission));
});
