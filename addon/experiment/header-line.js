// Optional Postbox-style "account - folder" line under the date in the message
// header (about:message). Native windows are injected; helper exports stay in
// the extension scope.
var AccountPaneHeaderLine = (() => {
  const XHTML = "http://www.w3.org/1999/xhtml";
  // Tangaroa's secondary text colour when the theme is active, otherwise the
  // colour Thunderbird gives header labels (inherited colour at label opacity).
  const CSS = `
.accountpane-date-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  min-inline-size: 0;
}
/* With its date hidden the stack takes no part in layout, as the hidden
 * native date does not (#expandedButtonsBox spaces its children apart). */
.accountpane-date-stack:has(> .message-header-datetime[hidden]) {
  display: none;
}
#expandedtoRow > .accountpane-date-stack {
  align-self: flex-start;
  flex-shrink: 0;
}
/* The row grows by the line; keep the recipients level with the time
 * instead of centred in the taller row. */
#expandedtoRow:has(> .accountpane-date-stack) > .header-row-grow {
  align-self: flex-start;
}
:is(#expandedtoRow, #expandedButtonsBox) .accountpane-date-stack > .message-header-datetime {
  align-self: flex-end;
}
.accountpane-folder-line {
  margin: 0 6px;
  /* cqi falls back to the about:message viewport: a narrow message pane
   * keeps room for the recipients. */
  max-inline-size: min(40ch, 40cqi);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: text;
  color: var(--tg-font-secondary,
    color-mix(in srgb, currentColor calc(var(--message-header-label-opacity, 0.7) * 100%), transparent));
}
.accountpane-folder-line[hidden] {
  display: none;
}`;

  // The line for a displayed message, or null when the message has no folder
  // (an opened .eml file or attachment).
  function describe(message) {
    const folder = message?.folder;
    if (!folder) return null;
    // Thunderbird 140 ESR has no nsIMsgFolder.localizedName; name is localized there.
    const name = typeof folder.localizedName === "string" && folder.localizedName ?
      folder.localizedName : folder.name;
    const account = folder.server?.prettyName;
    return typeof name === "string" && name && typeof account === "string" && account ?
      `${account} - ${name}` : null;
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
      if (!document?.getElementById("messageHeader")) return null;
      const style = document.createElementNS(XHTML, "style");
      style.textContent = CSS;
      (document.head ?? document.documentElement).append(style);
      const record = { lines: [], restores: [() => style.remove()] };
      for (const id of ["dateLabel", "dateLabelSubject"]) {
        const time = document.getElementById(id);
        if (!time?.parentNode) continue;
        const stack = document.createElementNS(XHTML, "div");
        stack.className = "accountpane-date-stack";
        const line = document.createElementNS(XHTML, "div");
        line.className = "accountpane-folder-line";
        line.hidden = true;
        time.before(stack);
        stack.append(time, line);
        record.lines.push(line);
        record.restores.push(() => {
          if (time.parentNode === stack) stack.replaceWith(time);
          else stack.remove();
        });
      }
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
        const text = describe(message);
        for (const line of record.lines) {
          line.textContent = text ?? "";
          line.title = text ?? "";
          line.hidden = text === null;
        }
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
