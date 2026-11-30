// User options, kept apart from the pane state in its own storage key ("options").
// Shared by the background page, the options page and the Node tests.
var AccountPaneOptions = {
  // The header line is on unless the stored value is exactly false.
  DEFAULTS: Object.freeze({ headerFolderLine: true }),

  // Never throws; unknown fields and non-boolean values are dropped.
  normalize(value) {
    const v = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return { headerFolderLine: v.headerFolderLine !== false };
  }
};
