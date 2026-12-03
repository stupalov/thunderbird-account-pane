import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { loadScript } from "./load-script.mjs";
const path = fileURLToPath(new URL("../addon/experiment/header-line.js", import.meta.url));
const factory = (logs = []) => loadScript(path, "AccountPaneHeaderLine", { console: { error: code => logs.push(code) } });

// Minimal synthetic DOM: enough tree operations for the subject row.
class Node {
  constructor(name, id = null) { this.localName = name; this.id = id; this.children = []; this.parentNode = null;
    this.hidden = false; this.textContent = ""; this.title = ""; this.className = ""; }
  append(...nodes) { for (const node of nodes) { node.parentNode?._drop(node); node.parentNode = this; this.children.push(node); } }
  before(node) { node.parentNode?._drop(node); const list = this.parentNode.children;
    list.splice(list.indexOf(this), 0, node); node.parentNode = this.parentNode; }
  replaceWith(node) { this.before(node); this.remove(); }
  remove() { this.parentNode?._drop(this); this.parentNode = null; }
  _drop(node) { this.children.splice(this.children.indexOf(node), 1); }
  *walk() { yield this; for (const child of this.children) yield* child.walk(); }
}
function makeDocument({ header = true, uri = "about:message" } = {}) {
  const root = new Node("html"), head = new Node("head"), body = new Node("body");
  root.append(head, body);
  if (header) {
    const messageHeader = new Node("header", "messageHeader"), container = new Node("div", "headerSubjectSecurityContainer");
    const row = new Node("div", "expandedsubjectRow"), buttons = new Node("div", "expandedButtonsBox");
    const subjectDate = new Node("time", "dateLabelSubject");
    row.append(new Node("label", "expandedsubjectLabel"), new Node("div", "expandedsubjectBox"));
    buttons.append(subjectDate, new Node("div", "buttonsBox"));
    container.append(row, buttons); messageHeader.append(container); body.append(messageHeader);
  }
  return { documentURI: uri, readyState: "complete", head, documentElement: root,
    getElementById(id) { for (const node of root.walk()) if (node.id === id) return node; return null; },
    createElementNS(ns, name) { assert.equal(ns, "http://www.w3.org/1999/xhtml"); return new Node(name); },
    find(cls) { return [...root.walk()].filter(node => node.className === cls); } };
}
function makeMessageWindow(top, { embedderId = null, parent = top, ...docOptions } = {}) {
  const listeners = new Map();
  const win = { document: makeDocument(docOptions), parent, top, gMessage: null,
    browsingContext: { embedderElement: embedderId === undefined ? null : { id: embedderId } },
    addEventListener(type, cb) { listeners.set(type, cb); },
    removeEventListener(type, cb) { if (listeners.get(type) === cb) listeners.delete(type); },
    unload() { listeners.get("unload")?.(); }, listeners };
  return win;
}
function makeTop() {
  const listeners = new Map(), tabs = [];
  const top = { tabs, listeners, document: { getElementById: id => id === "tabmail" ? { tabInfo: tabs } : null },
    addEventListener(type, cb, capture) { assert.equal(capture, true); listeners.set(type, cb); },
    removeEventListener(type, cb) { if (listeners.get(type) === cb) listeners.delete(type); },
    fire(type, target, detail) { listeners.get(type)?.({ target, detail }); } };
  top.top = top;
  return top;
}
// about:3pane window holding #messageBrowser, as a mail3PaneTab.
function addThreePane(top) {
  const pane = { top };
  const preview = makeMessageWindow(top, { embedderId: "messageBrowser", parent: pane });
  top.tabs.push({ mode: { name: "mail3PaneTab" }, chromeBrowser: { contentDocument: {
    getElementById: id => id === "messageBrowser" ? { contentWindow: preview } : null } } });
  return { pane, preview };
}
const folder = (account, extra = {}) => ({ name: "Inbox", server: { prettyName: account }, ...extra });
function fixture() {
  let load, unload, stopped = 0;
  const hooks = { watchWindows(onLoad, onUnload) { load = onLoad; unload = onUnload; return () => { stopped++; }; } };
  const logs = [], line = factory(logs).create({ hooks });
  return { line, logs, load: win => load(win), unload: win => unload(win), stopped: () => stopped };
}
const labels = doc => doc.find("accountpane-subject-folder");
const state = doc => labels(doc).map(node => [node.hidden, node.textContent, node.title]);
const rowIds = doc => doc.getElementById("expandedsubjectRow").children.map(node => node.id ?? node.className);

test("describe gives the folder name with account and folder as the tooltip, and null without a folder", () => {
  const { describe } = factory(), plain = value => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(describe({ folder: folder("Work") })), { text: "Inbox", title: "Work - Inbox" });
  assert.deepEqual(plain(describe({ folder: folder("Work", { localizedName: "Входящие" }) })),
    { text: "Входящие", title: "Work - Входящие" });
  assert.deepEqual(plain(describe({ folder: folder("Work", { localizedName: "" }) })), { text: "Inbox", title: "Work - Inbox" });
  for (const message of [null, undefined, {}, { folder: null }, { folder: { name: "Inbox" } },
    { folder: { name: "", server: { prettyName: "Work" } } }]) {
    assert.equal(describe(message), null);
  }
});

test("only single-message views qualify, not the conversation view", () => {
  const { isMessageView } = factory(), top = makeTop();
  const { pane, preview } = addThreePane(top);
  assert.equal(isMessageView(preview), true);
  assert.equal(isMessageView(makeMessageWindow(top)), true, "message tab or window");
  assert.equal(isMessageView(makeMessageWindow(top, { parent: pane, embedderId: null })), false, "conversation view");
  assert.equal(isMessageView(makeMessageWindow(top, { uri: "about:3pane" })), false);
  assert.equal(isMessageView(null), false);
});

test("a loaded message gets the folder label at the end of the subject row, updated on every message", () => {
  const f = fixture(), top = makeTop(), { preview } = addThreePane(top);
  f.line.start(); f.load(top);
  const doc = preview.document;
  assert.deepEqual(state(doc), [[true, "", ""]], "hidden until a message is displayed");
  top.fire("MsgLoading", preview, { folder: folder("Work") });
  assert.deepEqual(state(doc), [[false, "Inbox", "Work - Inbox"]]);
  assert.deepEqual(rowIds(doc), ["expandedsubjectLabel", "expandedsubjectBox", "accountpane-subject-folder"],
    "after the subject, before the button column and its subject-row date");
  assert.equal(doc.getElementById("dateLabelSubject").parentNode.id, "expandedButtonsBox");
  assert.equal(doc.head.children.length, 1, "one style element");
  top.fire("MsgLoaded", preview, { folder: folder("Home", { name: "Travel & Taxi" }) });
  assert.deepEqual(state(doc), [[false, "Travel & Taxi", "Home - Travel & Taxi"]]);
  assert.equal(doc.head.children.length, 1, "installed once per document");
  top.fire("MsgLoading", preview, { folder: null });
  assert.deepEqual(state(doc), [[true, "", ""]], ".eml files show no label");
  assert.deepEqual(f.logs, []);
});

test("conversation view and non-message windows are left untouched", () => {
  const f = fixture(), top = makeTop(), { pane } = addThreePane(top);
  f.line.start(); f.load(top);
  const conversation = makeMessageWindow(top, { parent: pane, embedderId: null });
  top.fire("MsgLoaded", conversation, { folder: folder("Work") });
  assert.equal(labels(conversation.document).length, 0);
  const noHeader = makeMessageWindow(top, { header: false });
  top.fire("MsgLoaded", noHeader, { folder: folder("Work") });
  assert.equal(noHeader.document.head.children.length, 0);
});

test("enabling with messages already open fills the open views", () => {
  const f = fixture(), top = makeTop(), { preview } = addThreePane(top);
  const tab = makeMessageWindow(top); tab.gMessage = { folder: folder("Work", { name: "Sent" }) };
  top.tabs.push({ mode: { name: "mailMessageTab" }, chromeBrowser: { contentWindow: tab } });
  preview.gMessage = { folder: folder("Home") };
  f.line.start(); f.load(top);
  assert.deepEqual(state(tab.document), [[false, "Sent", "Work - Sent"]]);
  assert.deepEqual(state(preview.document), [[false, "Inbox", "Home - Inbox"]]);
});

test("a standalone message window is found through its #messageBrowser", () => {
  const f = fixture(), top = makeTop(), standalone = makeMessageWindow(top, { embedderId: "messageBrowser" });
  standalone.gMessage = { folder: folder("Work") };
  top.document = { getElementById: id => id === "messageBrowser" ? { contentWindow: standalone } : null };
  f.line.start(); f.load(top);
  assert.deepEqual(state(standalone.document), [[false, "Inbox", "Work - Inbox"]]);
});

test("dispose restores the native header and stops listening", () => {
  const f = fixture(), top = makeTop(), { preview } = addThreePane(top);
  f.line.start(); f.line.start(); f.load(top);
  const doc = preview.document;
  top.fire("MsgLoading", preview, { folder: folder("Work") });
  f.line.dispose(); f.line.dispose();
  assert.equal(f.stopped(), 1); assert.equal(top.listeners.size, 0);
  assert.equal(labels(doc).length, 0); assert.equal(doc.head.children.length, 0);
  assert.deepEqual(rowIds(doc), ["expandedsubjectLabel", "expandedsubjectBox"]);
  assert.equal(preview.listeners.has("unload"), false);
  top.fire("MsgLoading", preview, { folder: folder("Work") });
  assert.equal(labels(doc).length, 0, "no late install");
});

test("a closed window and an unloaded message view are forgotten", () => {
  const f = fixture(), top = makeTop(), { preview } = addThreePane(top);
  f.line.start(); f.load(top);
  top.fire("MsgLoading", preview, { folder: folder("Work") });
  preview.unload();
  f.line.dispose();
  assert.equal(labels(preview.document).length, 1, "an unloaded document is not touched again");
  const g = fixture(), other = makeTop(); g.line.start(); g.load(other); g.unload(other);
  assert.equal(other.listeners.size, 0);
});

test("a failing window watch disposes quietly", () => {
  const line = factory().create({ hooks: { watchWindows() { throw Error("private"); } } });
  line.start(); line.dispose();
});
