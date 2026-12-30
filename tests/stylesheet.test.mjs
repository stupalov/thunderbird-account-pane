import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../addon/experiment/account-pane.css", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
  selectors: selectors.split(",").map(s => s.trim().replace(/\s+/g, " ")), body
}));
// Only ids, classes and attributes occur in the selectors compared here.
const specificity = selector => [(selector.match(/#[\w-]+/g) ?? []).length,
  (selector.match(/\.[\w-]+|\[[^\]]+\]/g) ?? []).length];
const wins = (a, b) => a[0] - b[0] || a[1] - b[1];
const colour = selector => {
  const index = rules.findIndex(r => r.selectors.includes(selector) && /(?:^|[\s;])color\s*:/.test(r.body));
  assert.notEqual(index, -1, `no colour rule for ${selector}`);
  return { index, rank: specificity(selector), value: rules[index].body.match(/(?:^|[\s;])color\s*:\s*([^;]+)/)[1].trim() };
};

test("a selected row's name and icon take the selection's text colour", () => {
  const selected = '#accountpane-list [role="treeitem"][aria-selected="true"] > .accountpane-row';
  assert.equal(colour(selected).value, "var(--treeitem-text-active, HighlightText)");
  for (const [part, other] of [
    [".accountpane-name", "#accountpane-list .accountpane-new-messages > .accountpane-row .accountpane-name"],
    [".accountpane-icon", "#accountpane-list .accountpane-icon"]
  ]) {
    const own = colour(`${selected} ${part}`), base = colour(other);
    assert.equal(own.value, "inherit", part);
    const order = wins(own.rank, base.rank);
    assert.ok(order > 0 || order === 0 && own.index > base.index, `${part}: the selected rule must win over "${other}"`);
  }
});
