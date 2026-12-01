// Options page: one checkbox per option, stored under the "options" key. The
// background page applies every stored change to open windows without a restart.
(() => {
  for (const element of document.querySelectorAll("[data-i18n]")) {
    element.textContent = browser.i18n.getMessage(element.dataset.i18n);
  }
  const box = document.getElementById("headerFolderLine");
  const show = value => {
    box.checked = AccountPaneOptions.normalize(value).headerFolderLine;
    box.disabled = false;
  };
  browser.storage.local.get("options").then(stored => show(stored.options),
    () => console.error("ACCOUNTPANE_OPTIONS_READ_FAILED"));
  // Another open options page may change the value too.
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && Object.hasOwn(changes, "options")) show(changes.options.newValue);
  });
  box.addEventListener("change", () => {
    const options = { ...AccountPaneOptions.DEFAULTS, headerFolderLine: box.checked };
    browser.storage.local.set({ options }).catch(() => console.error("ACCOUNTPANE_OPTIONS_WRITE_FAILED"));
  });
})();
