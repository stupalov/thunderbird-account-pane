import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { loadScript } from "./load-script.mjs";
const path = fileURLToPath(new URL("../addon/experiment/header-line.js", import.meta.url));
const factory = (logs = []) => loadScript(path, "AccountPaneHeaderLine", { console: { error: code => logs.push(code) } });

// Minimal synthetic DOM: enough tree operations for the header date labels.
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
    const messageHeader = new Node("header", "messageHeader"), toRow = new Node("div", "expandedtoRow");
    const grow = new Node("div"), buttons = new Node("div", "expandedButtonsBox"), box = new Node("div", "buttonsBox");
    const date = new Node("time", "dateLabel"), subjectDate = new Node("time", "dateLabelSubject");
    subjectDate.hidden = true;
    toRow.append(grow, date); buttons.append(subjectDate, box); messageHeader.append(toRow, buttons); body.append(messageHeader);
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
const lines = doc => doc.find("accountpane-folder-line");
const state = doc => lines(doc).map(node => [node.hidden, node.textContent]);

test("describe joins the account and folder names and returns null without a folder", () => {
  const { describe } = factory();
  assert.equal(describe({ folder: folder("Work") }), "Work - Inbox");
  assert.equal(describe({ folder: folder("Work", { localizedName: "Входящие" }) }), "Work - Входящие");
  assert.equal(describe({ folder: folder("Work", { localizedName: "" }) }), "Work - Inbox");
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

test("a loaded message gets the line under both date labels, updated on every message", () => {
  const f = fixture(), top = makeTop(), { preview } = addThreePane(top);
  f.line.start(); f.load(top);
  const doc = preview.document;
  assert.deepEqual(state(doc), [[true, ""], [true, ""]], "hidden until a message is displayed");
  top.fire("MsgLoading", preview, { folder: folder("Work") });
  assert.deepEqual(state(doc), [[false, "Work - Inbox"], [false, "Work - Inbox"]]);
  const stacks = doc.find("accountpane-date-stack");
  assert.deepEqual(stacks.map(stack => stack.children.map(node => node.id ?? node.className)),
    [["dateLabel", "accountpane-folder-line"], ["dateLabelSubject", "accountpane-folder-line"]]);
  assert.equal(stacks[0].parentNode.id, "expandedtoRow"); assert.equal(stacks[1].parentNode.id, "expandedButtonsBox");
  assert.equal(doc.head.children.length, 1, "one style element");
  top.fire("MsgLoaded", preview, { folder: folder("Home", { name: "Travel & Taxi" }) });
  assert.deepEqual(state(doc)[0], [false, "Home - Travel & Taxi"]);
  assert.equal(lines(doc)[0].title, "Home - Travel & Taxi");
  assert.equal(doc.head.children.length, 1, "installed once per document");
  top.fire("MsgLoading", preview, { folder: null });
  assert.deepEqual(state(doc), [[true, ""], [true, ""]], ".eml files show no line");
  assert.deepEqual(f.logs, []);
});

test("conversation view and non-message windows are left untouched", () => {
  const f = fixture(), top = makeTop(), { pane } = addThreePane(top);
  f.line.start(); f.load(top);
  const conversation = makeMessageWindow(top, { parent: pane, embedderId: null });
  top.fire("MsgLoaded", conversation, { folder: folder("Work") });
  assert.equal(lines(conversation.document).length, 0);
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
  assert.equal(state(tab.document)[0][1], "Work - Sent");
  assert.equal(state(preview.document)[0][1], "Home - Inbox");
});

test("a standalone message window is found through its #messageBrowser", () => {
  const f = fixture(), top = makeTop(), standalone = makeMessageWindow(top, { embedderId: "messageBrowser" });
  standalone.gMessage = { folder: folder("Work") };
  top.document = { getElementById: id => id === "messageBrowser" ? { contentWindow: standalone } : null };
  f.line.start(); f.load(top);
  assert.equal(state(standalone.document)[0][1], "Work - Inbox");
});

test("dispose restores the native header and stops listening", () => {
  const f = fixture(), top = makeTop(), { preview } = addThreePane(top);
  f.line.start(); f.line.start(); f.load(top);
  const doc = preview.document, date = doc.getElementById("dateLabel");
  top.fire("MsgLoading", preview, { folder: folder("Work") });
  f.line.dispose(); f.line.dispose();
  assert.equal(f.stopped(), 1); assert.equal(top.listeners.size, 0);
  assert.equal(doc.find("accountpane-date-stack").length, 0); assert.equal(lines(doc).length, 0);
  assert.equal(doc.head.children.length, 0);
  assert.equal(date.parentNode.id, "expandedtoRow"); assert.equal(date.parentNode.children.at(-1), date);
  assert.equal(doc.getElementById("dateLabelSubject").parentNode.children[0].id, "dateLabelSubject");
  assert.equal(preview.listeners.has("unload"), false);
  top.fire("MsgLoading", preview, { folder: folder("Work") });
  assert.equal(lines(doc).length, 0, "no late install");
});

test("a closed window and an unloaded message view are forgotten", () => {
  const f = fixture(), top = makeTop(), { preview } = addThreePane(top);
  f.line.start(); f.load(top);
  top.fire("MsgLoading", preview, { folder: folder("Work") });
  preview.unload();
  f.line.dispose();
  assert.equal(lines(preview.document).length, 1 * 2, "an unloaded document is not touched again");
  const g = fixture(), other = makeTop(); g.line.start(); g.load(other); g.unload(other);
  assert.equal(other.listeners.size, 0);
});

test("a failing window watch disposes quietly", () => {
  const line = factory().create({ hooks: { watchWindows() { throw Error("private"); } } });
  line.start(); line.dispose();
});
