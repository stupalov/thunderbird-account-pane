#!/usr/bin/env python3
"""Generate dist/updates.json (WebExtension update manifest) and dist/release-notes.html
from the built XPI and CHANGELOG.md."""
import hashlib
import html
import json
from pathlib import Path
import re
import sys
import zipfile

REPOSITORY = "stupalov/thunderbird-account-pane"
ADDON_ID = "accountpane@stupalov.github.io"
# The Add-ons Manager shows this many changelog sections, newest first, on the
# Release Notes tab of an add-on updated through updates.json.
RELEASE_NOTES_SECTIONS = 3


def require(condition):
    if not condition:
        raise ValueError("ACCOUNTPANE_UPDATE_INVALID_INPUT")


def changelog_sections(text):
    """Return [(version, body lines)] from CHANGELOG.md, newest first."""
    sections = []
    for line in text.splitlines():
        heading = re.fullmatch(r"## (\S+)\s*", line)
        if heading:
            sections.append((heading.group(1), []))
        elif sections:
            sections[-1][1].append(line)
    return sections


def inline(text):
    """Escape, then render `code`, **bold** and [links](url) (relative links point at GitHub)."""
    parts = re.split(r"(`[^`]+`)", text)
    out = []
    for part in parts:
        if part.startswith("`") and part.endswith("`") and len(part) > 1:
            out.append("<code>" + html.escape(part[1:-1]) + "</code>")
            continue
        part = html.escape(part, quote=False)
        part = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", part)

        def link(match):
            label, url = match.group(1), html.unescape(match.group(2))
            if not re.match(r"https?://", url):
                # Thunderbird opens these links in its own content tab, where GitHub
                # answers a rendered Markdown file with an error page; the plain view
                # of the file and other pages load.
                path, _, fragment = url.partition("#")
                url = f"https://github.com/{REPOSITORY}/blob/main/{path}"
                if path.endswith(".md"):
                    url += "?plain=1"
                if fragment:
                    url += "#" + fragment
            return f'<a href="{html.escape(url)}">{label}</a>'
        out.append(re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", link, part))
    return "".join(out)


def release_notes(changelog, version):
    sections = changelog_sections(changelog)
    # The release being published must be the newest changelog entry.
    require(sections and sections[0][0] == version)
    lines = ['<!DOCTYPE html>', '<html lang="en">', '<head><meta charset="utf-8">',
             f"<title>AccountPane {html.escape(version)}</title></head>", "<body>"]
    for number, body in sections[:RELEASE_NOTES_SECTIONS]:
        lines.append(f"<h2>{html.escape(number)}</h2>")
        items, paragraph = [], []
        def flush():
            if items:
                lines.append("<ul>" + "".join(f"<li>{inline(i)}</li>" for i in items) + "</ul>")
                items.clear()
            if paragraph:
                lines.append(f"<p>{inline(' '.join(paragraph))}</p>")
                paragraph.clear()
        for line in body:
            if line.startswith("- "):
                if paragraph:
                    flush()
                items.append(line[2:].strip())
            elif not line.strip():
                flush()
            elif items:
                items[-1] += " " + line.strip()
            else:
                paragraph.append(line.strip())
        flush()
    lines.append(f'<p><a href="https://github.com/{REPOSITORY}/releases">All releases</a></p>')
    lines += ["</body>", "</html>"]
    return "\n".join(lines) + "\n"


def generate(root, xpi=None):
    dist = root / "dist"
    if xpi is None:
        candidates = sorted(p for p in dist.glob("accountpane-*.xpi") if not p.name.endswith("-atn.xpi"))
        require(len(candidates) == 1)
        xpi = candidates[0]
    require(xpi.is_file() and not xpi.is_symlink())
    data = xpi.read_bytes()
    with zipfile.ZipFile(xpi) as archive:
        manifest = json.loads(archive.read("manifest.json"))
    gecko = manifest["browser_specific_settings"]["gecko"]
    version = manifest["version"]
    require(gecko["id"] == ADDON_ID)
    # The catalogue variant has no update_url and must never be published here.
    require(gecko.get("update_url", "").endswith("/updates.json"))
    require(xpi.name == f"accountpane-{version}.xpi")
    document = {"addons": {ADDON_ID: {"updates": [{
        "version": version,
        "update_link": f"https://github.com/{REPOSITORY}/releases/download/v{version}/{xpi.name}",
        "update_hash": "sha256:" + hashlib.sha256(data).hexdigest(),
        "update_info_url": f"https://github.com/{REPOSITORY}/releases/download/v{version}/release-notes.html",
        "applications": {"gecko": {"strict_min_version": gecko["strict_min_version"],
                                   "strict_max_version": gecko["strict_max_version"]}},
    }]}}}
    notes = release_notes((root / "CHANGELOG.md").read_text(encoding="utf-8"), version)
    output = dist / "updates.json"
    notes_output = dist / "release-notes.html"
    require(not output.is_symlink() and not notes_output.is_symlink())
    notes_output.write_text(notes, encoding="utf-8")
    output.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    return output


if __name__ == "__main__":
    try:
        args = sys.argv[1:]
        require(len(args) <= 1)
        print(generate(Path(__file__).resolve().parents[1], Path(args[0]) if args else None))
    except Exception:
        print("ACCOUNTPANE_UPDATE_INVALID_INPUT", file=sys.stderr)
        sys.exit(1)
