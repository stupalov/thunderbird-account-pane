import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const SCRIPT = new URL("../scripts/check-thunderbird.py", import.meta.url).pathname;
const INTERNALS = JSON.parse(readFileSync(new URL("../scripts/thunderbird-internals.json", import.meta.url)));
const REPOS = { release: "comm-release", beta: "comm-beta" };
const tagFor = version => `THUNDERBIRD_${version.replaceAll(".", "_")}_RELEASE`;

// A local stand-in for product-details and hg: versions.json plus src/<repo>/<tag>/<path>.
function fixture({ max = "162.*", release = "161.0", beta = "162.0b2", drop = {}, rename = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "accountpane-compat-fixture-"));
  const manifest = join(root, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ browser_specific_settings: { gecko: { strict_min_version: "140.0", strict_max_version: max } } }));
  writeFileSync(join(root, "versions.json"), JSON.stringify({ LATEST_THUNDERBIRD_VERSION: release, LATEST_THUNDERBIRD_DEVEL_VERSION: beta }));
  for (const [channel, version] of [["release", release], ["beta", beta]]) {
    for (const check of INTERNALS.checks) {
      const path = rename && check.files.length > 1 ? check.files[1] : check.files[0];
      const text = check.contains.filter(needle => !(drop[channel] ?? []).includes(needle)).join("\n");
      const file = join(root, "src", REPOS[channel], tagFor(version), path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
  }
  const output = join(root, "github-output");
  const run = (extra = {}) => {
    writeFileSync(output, "");
    const result = spawnSync("python3", ["-I", SCRIPT, "--manifest", manifest,
      "--versions-url", extra.versionsUrl ?? pathToFileURL(join(root, "versions.json")).href,
      "--source-url", pathToFileURL(root).href + "/src/{repo}/{tag}/{path}",
      "--report", join(root, "report.md")], { encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: output } });
    const outputs = Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").filter(Boolean).map(line => line.split("=")));
    return { ...result, outputs, report: () => readFileSync(join(root, "report.md"), "utf8") };
  };
  return { run, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

test("the internals list is well formed", () => {
  assert.ok(INTERNALS.checks.length > 0);
  for (const check of INTERNALS.checks) {
    assert.ok(Array.isArray(check.files) && check.files.length > 0);
    assert.ok(Array.isArray(check.contains) && check.contains.length > 0);
  }
});

test("release and beta within the maximum, all internals found: nothing to do", () => {
  const f = fixture();
  try {
    const r = f.run();
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.outputs, { attention: "false", target: "", released: "false" });
    assert.match(r.report(), /Nothing to do/);
  } finally { f.dispose(); }
});

test("a beta beyond the maximum asks for an update before the release", () => {
  const f = fixture({ max: "161.*" });
  try {
    const r = f.run();
    assert.equal(r.status, 1, r.stderr);
    assert.deepEqual(r.outputs, { attention: "true", target: "162", released: "false" });
    assert.match(r.report(), /\| beta \| 162\.0b2 \(`THUNDERBIRD_162_0b2_RELEASE`\) \| \*\*no\*\* \| all \|/);
    assert.doesNotMatch(r.report(), /already out/);
  } finally { f.dispose(); }
});

test("a release beyond the maximum is reported as already disabling the add-on", () => {
  const f = fixture({ max: "159.*", release: "161.0.1" });
  try {
    const r = f.run();
    assert.equal(r.status, 1, r.stderr);
    assert.deepEqual(r.outputs, { attention: "true", target: "162", released: "true" });
    assert.match(r.report(), /THUNDERBIRD_161_0_1_RELEASE/);
    assert.match(r.report(), /already out/);
  } finally { f.dispose(); }
});

test("an internal missing from a covered beta is listed and needs attention", () => {
  const f = fixture({ drop: { beta: ["swapSelection(rows)"] } });
  try {
    const r = f.run();
    assert.equal(r.status, 1, r.stderr);
    assert.deepEqual(r.outputs, { attention: "true", target: "162", released: "false" });
    assert.match(r.report(), /1 missing/);
    assert.match(r.report(), /- `swapSelection\(rows\)` in mail\/base\/content\/widgets\/listbox\/tree-listbox-mixin\.mjs/);
  } finally { f.dispose(); }
});

test("a check accepts any of its alternative file paths", () => {
  const f = fixture({ rename: true });
  try {
    const r = f.run();
    assert.equal(r.status, 0, r.report());
  } finally { f.dispose(); }
});

test("an unreachable version list is unknown, not a pass", () => {
  const f = fixture();
  try {
    const r = f.run({ versionsUrl: "file:///nonexistent/accountpane/versions.json" });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /ACCOUNTPANE_COMPAT_UNKNOWN/);
  } finally { f.dispose(); }
});

test("a malformed version list is unknown, not a pass", () => {
  const f = fixture();
  try {
    const garbage = join(tmpdir(), `accountpane-garbage-${process.pid}.json`);
    writeFileSync(garbage, "<html>maintenance</html>");
    try {
      const r = f.run({ versionsUrl: pathToFileURL(garbage).href });
      assert.equal(r.status, 2);
      assert.match(r.stderr, /ACCOUNTPANE_COMPAT_UNKNOWN/);
      assert.deepEqual(r.outputs, {});
    } finally { rmSync(garbage, { force: true }); }
  } finally { f.dispose(); }
});

test("a version whose tag has no source at all is unknown, not 'all internals missing'", () => {
  const f = fixture();
  try {
    const versions = join(tmpdir(), `accountpane-versions-${process.pid}.json`);
    writeFileSync(versions, JSON.stringify({ LATEST_THUNDERBIRD_VERSION: "161.0", LATEST_THUNDERBIRD_DEVEL_VERSION: "163.0b1" }));
    try {
      const r = f.run({ versionsUrl: pathToFileURL(versions).href });
      assert.equal(r.status, 2);
      assert.match(r.stderr, /no source files found for comm-beta THUNDERBIRD_163_0b1_RELEASE/);
    } finally { rmSync(versions, { force: true }); }
  } finally { f.dispose(); }
});
