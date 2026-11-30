#!/usr/bin/env python3
"""Compare AccountPane's strict_max_version with the current Thunderbird release and
beta, and check that the internals AccountPane uses still exist in their source.

Exit status: 0 nothing to do, 1 an update is needed, 2 the check could not finish.
Writes a Markdown report (--report) and, under GitHub Actions, step outputs.
"""
import argparse
import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
VERSIONS_URL = "https://product-details.mozilla.org/1.0/thunderbird_versions.json"
SOURCE_URL = "https://hg.mozilla.org/releases/{repo}/raw-file/{tag}/{path}"
CHANNELS = (("release", "LATEST_THUNDERBIRD_VERSION", "comm-release"),
            ("beta", "LATEST_THUNDERBIRD_DEVEL_VERSION", "comm-beta"))


class Unavailable(Exception):
    pass


def fetch(url):
    request = urllib.request.Request(url, headers={"User-Agent": "version-check"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise Unavailable(f"{url}: HTTP {error.code}") from error
    except (urllib.error.URLError, OSError) as error:
        # A missing local fixture file (file:// in tests) means "not found".
        if url.startswith("file:") and isinstance(getattr(error, "reason", error), FileNotFoundError):
            return None
        raise Unavailable(f"{url}: {error}") from error


def major(version):
    match = re.match(r"(\d+)", version)
    if not match:
        raise Unavailable(f"unrecognised version {version!r}")
    return int(match.group(1))


def release_tag(version):
    # 161.0 -> THUNDERBIRD_161_0_RELEASE, 161.0.1 -> ..._161_0_1_..., 162.0b2 -> ..._162_0b2_...
    if not re.fullmatch(r"\d+\.\d+(\.\d+)?(b\d+)?", version):
        raise Unavailable(f"unrecognised version {version!r}")
    return "THUNDERBIRD_" + version.replace(".", "_") + "_RELEASE"


def missing_internals(checks, repo, tag, source_url):
    missing = []
    found_any = False
    for check in checks:
        texts = []
        for path in check["files"]:
            text = fetch(source_url.format(repo=repo, tag=tag, path=path))
            if text is not None:
                texts.append(text)
        if not texts:
            missing.append(f"{' or '.join(check['files'])} (file not found)")
            continue
        found_any = True
        missing += [f"`{needle}` in {check['files'][0]}" for needle in check["contains"]
                    if not any(needle in text for text in texts)]
    if not found_any:
        # No file at all: the tag or the repository layout is wrong, not every internal gone.
        raise Unavailable(f"no source files found for {repo} {tag}")
    return missing


def run(manifest_path, internals_path, versions_url, source_url):
    gecko = json.loads(Path(manifest_path).read_text())["browser_specific_settings"]["gecko"]
    max_version = gecko["strict_max_version"]
    max_major = major(max_version)
    checks = json.loads(Path(internals_path).read_text())["checks"]
    versions_text = fetch(versions_url)
    if versions_text is None:
        raise Unavailable(f"{versions_url}: not found")
    versions = json.loads(versions_text)
    results = []
    for channel, key, repo in CHANNELS:
        version = versions.get(key)
        if not version:
            raise Unavailable(f"{key} missing from {versions_url}")
        tag = release_tag(version)
        results.append({"channel": channel, "version": version, "major": major(version), "tag": tag,
                        "covered": major(version) <= max_major,
                        "missing": missing_internals(checks, repo, tag, source_url)})
    return max_version, results


def report(max_version, results):
    attention = [r for r in results if not r["covered"] or r["missing"]]
    lines = [f"AccountPane `strict_max_version` is `{max_version}`.", "",
             "| Channel | Thunderbird | Within the maximum | Internals found |",
             "|---|---|---|---|"]
    for r in results:
        found = "all" if not r["missing"] else f"{len(r['missing'])} missing"
        lines.append(f"| {r['channel']} | {r['version']} (`{r['tag']}`) | {'yes' if r['covered'] else '**no**'} | {found} |")
    for r in results:
        if r["missing"]:
            lines += ["", f"Not found in Thunderbird {r['version']}:", ""] + [f"- {item}" for item in r["missing"]]
    lines.append("")
    if attention:
        lines += ["To do: compare the folder-pane source with the last supported version, run the add-on on the new "
                  "version, then raise `strict_max_version` and release (checklist in `docs/development.md`). "
                  "A missing internal needs a code change first."]
        if any(r["channel"] == "release" and not r["covered"] for r in results):
            lines += ["", "**The release is already out: Thunderbird disables AccountPane for its users until a new "
                      "version is published.**"]
    else:
        lines.append("Nothing to do.")
    lines += ["", "Found names are not proof of compatibility; this check reads source text only "
              "(`scripts/check-thunderbird.py`, list in `scripts/thunderbird-internals.json`)."]
    return "\n".join(lines) + "\n", attention


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", default=ROOT / "addon" / "manifest.json")
    parser.add_argument("--internals", default=ROOT / "scripts" / "thunderbird-internals.json")
    parser.add_argument("--versions-url", default=VERSIONS_URL)
    parser.add_argument("--source-url", default=SOURCE_URL)
    parser.add_argument("--report")
    args = parser.parse_args(argv)
    try:
        max_version, results = run(args.manifest, args.internals, args.versions_url, args.source_url)
        text, attention = report(max_version, results)
        if args.report:
            Path(args.report).write_text(text, encoding="utf-8")
        print(text, end="")
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                output.write(f"attention={'true' if attention else 'false'}\n")
                output.write(f"target={max(r['major'] for r in attention) if attention else ''}\n")
                released = any(r["channel"] == "release" for r in attention)
                output.write(f"released={'true' if released else 'false'}\n")
    except Exception as error:
        # Anything unexpected (malformed JSON, a changed feed) is "unknown", never "fine".
        print(f"ACCOUNTPANE_COMPAT_UNKNOWN: {type(error).__name__}: {error}", file=sys.stderr)
        return 2
    return 1 if attention else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
