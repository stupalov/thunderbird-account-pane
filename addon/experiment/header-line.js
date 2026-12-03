// Optional Postbox-style folder label at the right end of the subject row in
// the message header (about:message). Native windows are injected; helper exports stay in
// the extension scope.
var AccountPaneHeaderLine = (() => {
  const XHTML = "http://www.w3.org/1999/xhtml";
  // Tangaroa's secondary text colour when the theme is active, otherwise the
  // colour Thunderbird gives header labels (inherited colour at label opacity).
  const CSS = `
/* The subject and the label share the first line's baseline. The subject box
 * is the row's tallest item, so its own position does not change. */
#expandedsubjectRow:has(> .accountpane-subject-folder:not([hidden])) > #expandedsubjectBox {
  align-self: first baseline;
}
.accountpane-subject-folder {
  flex: 0 0 auto;
  align-self: first baseline;
  margin-inline: auto 6px;
  padding-inline-start: 12px;
  /* The subject shrinks and wraps first; cqi falls back to the about:message
   * viewport, so a narrow pane keeps most of the row for the subject. */
  max-inline-size: min(24ch, 30cqi);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: text;
  color: var(--tg-font-secondary,
    color-mix(in srgb, currentColor calc(var(--message-header-label-opacity, 0.7) * 100%), transparent));
}
.accountpane-subject-folder[hidden] {
  display: none;
}`;

  // The label for a displayed message: the folder name, with "account - folder"
  // as its tooltip. Null when the message has no folder (an opened .eml file
  // or attachment).
  function describe(message) {
    const folder = message?.folder;
    if (!folder) return null;
    // Thunderbird 140 ESR has no nsIMsgFolder.localizedName; name is localized there.
    const name = typeof folder.localizedName === "string" && folder.localizedName ?
      folder.localizedName : folder.name;
    const account = folder.server?.prettyName;
    return typeof name === "string" && name && typeof account === "string" && account ?
      { text: name, title: `${account} - ${name}` } : null;
  }

  // Only views that show one message: a message tab or window (about:message
  // directly under the top window) and the 3-pane preview (#messageBrowser).
  // The conversation view embeds about:message browsers without an id.
  function isMessageView(win) {
    try {
      if (!String(win?.document?.documentURI ?? "").startsWith("about:message")) return false;
      if (win.parent === win.top && win.parent !== win) return true;
      const embedder = win.browsingContext?.embedderElement ?? win.frameElement;
      return embedder?.id === "messageBrowser";
    } catch {
      return false;
    }
  }

  // about:message windows already open in a messenger or message window.
  function messageViews(top) {
    const found = [];
    const add = browser => {
      try {
        const win = browser?.contentWindow;
        if (win) found.push(win);
      } catch {}
    };
    const tabmail = top.document?.getElementById("tabmail");
    for (const tab of tabmail?.tabInfo ?? []) {
      if (tab.mode?.name === "mail3PaneTab") {
        add(tab.chromeBrowser?.contentDocument?.getElementById("messageBrowser"));
      } else if (tab.mode?.name === "mailMessageTab") {
        add(tab.chromeBrowser);
      }
    }
    add(top.document?.getElementById("messageBrowser"));
    return found.filter(isMessageView);
  }

  function create({ hooks }) {
    let started = false;
    let disposed = false;
    let stopWindows;
    const windows = new Map();
    const records = new Map();

    function cleanup(action) {
      try { action?.(); } catch { console.error("ACCOUNTPANE_CLEANUP_FAILED"); }
    }
    function install(win) {
      const document = win.document;
      // The subject row: the subject box, then (140 ESR) the crypto box and the
      // subject-row date, or (157+) the button column holding that date.
      const row = document?.getElementById("expandedsubjectRow");
      if (!row || !document.getElementById("messageHeader")) return null;
      const style = document.createElementNS(XHTML, "style");
      style.textContent = CSS;
      (document.head ?? document.documentElement).append(style);
      const label = document.createElementNS(XHTML, "span");
      label.className = "accountpane-subject-folder";
      label.hidden = true;
      row.append(label);
      const record = { label, restores: [() => style.remove(), () => label.remove()] };
      const forget = () => records.delete(document);
      win.addEventListener("unload", forget, { once: true });
      record.restores.push(() => win.removeEventListener("unload", forget));
      records.set(document, record);
      return record;
    }
    function uninstall(document) {
      const record = records.get(document);
      if (!record) return;
      records.delete(document);
      for (const restore of record.restores.reverse()) cleanup(restore);
    }
    function update(win, message) {
      if (disposed || !isMessageView(win)) return;
      try {
        const record = records.get(win.document) ?? install(win);
        if (!record) return;
        const label = describe(message);
        record.label.textContent = label?.text ?? "";
        record.label.title = label?.title ?? "";
        record.label.hidden = label === null;
      } catch {
        console.error("ACCOUNTPANE_HEADER_LINE_FAILED");
      }
    }
    // MsgLoading follows the headers; MsgLoaded (after the body) is the fallback.
    const onMessage = event => update(event.target, event.detail);
    function openWindow(top) {
      if (disposed || windows.has(top)) return;
      windows.set(top, onMessage);
      top.addEventListener("MsgLoading", onMessage, true);
      top.addEventListener("MsgLoaded", onMessage, true);
      for (const win of messageViews(top)) {
        if (win.document?.readyState === "complete") update(win, win.gMessage ?? null);
      }
    }
    function closeWindow(top) {
      if (!windows.delete(top)) return;
      cleanup(() => top.removeEventListener("MsgLoading", onMessage, true));
      cleanup(() => top.removeEventListener("MsgLoaded", onMessage, true));
    }
    function start() {
      if (started || disposed) return;
      started = true;
      try {
        stopWindows = hooks.watchWindows(openWindow, closeWindow);
      } catch {
        dispose();
      }
    }
    function dispose() {
      if (disposed) return;
      disposed = true;
      cleanup(stopWindows);
      for (const top of [...windows.keys()]) closeWindow(top);
      for (const document of [...records.keys()]) uninstall(document);
    }
    return { start, dispose };
  }
  return { create, describe, isMessageView, messageViews };
})();
