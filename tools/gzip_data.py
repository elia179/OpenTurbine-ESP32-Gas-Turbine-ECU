#!/usr/bin/env python3
"""
Compress web assets from data_src/ into data/ as .gz files.
Run this after editing any HTML/JS/CSS file, then do: pio run -t uploadfs
"""
import hashlib, os, re, subprocess
from zopfli.gzip import compress

from build_web_sources import main as build_web_sources

SRC = os.path.join(os.path.dirname(__file__), "..", "data_src")
DST = os.path.join(os.path.dirname(__file__), "..", "data")

EXTS = {".html", ".js", ".css"}
WEB_ASSETS = [
    "app.js.gz", "calibration.html.gz", "controllers.html.gz", "hardware.html.gz",
    "index.html.gz", "log.html.gz", "sequence.html.gz", "style.css.gz",
    "system.html.gz", "tools.html.gz", "theme.js.gz", "ui_dialog.js.gz",
]


def minify_js(data):
    # Keep injected Node preload hooks and diagnostic output out of flash assets.
    env = os.environ.copy()
    env.pop("NODE_OPTIONS", None)
    result = subprocess.run(
        ["node", os.path.join(os.path.dirname(__file__), "minify_web_js.cjs")],
        input=data, env=env,
        stdout=subprocess.PIPE,
        check=True,
    ).stdout
    subprocess.run(["node", "--check", "-"], input=result, env=env, check=True)
    return result


def minify_inline_scripts(data):
    pattern = re.compile(rb"(<script(?![^>]*\bsrc=)[^>]*>)(.*?)(</script>)",
                         re.DOTALL | re.IGNORECASE)

    def replace(match):
        head, source, tail = match.groups()
        if not source.strip() or b"json" in head.lower():
            return match.group(0)
        return head + minify_js(source) + tail

    return pattern.sub(replace, data)


def trim_html_indent(data):
    # Keep one newline as a word separator. Preserve sections where
    # whitespace is literal, including scripts, styles, and text inputs.
    protected = re.compile(rb"<(script|style|pre|textarea)\b[^>]*>.*?</\1\s*>",
                           re.DOTALL | re.IGNORECASE)
    indent = re.compile(rb"(?<=\n)[ \t]+")
    blank_lines = re.compile(rb"\n{2,}")

    def trim(text):
        return blank_lines.sub(b"\n", indent.sub(b"", text))
    parts = []
    start = 0
    for block in protected.finditer(data):
        parts.append(trim(data[start:block.start()]))
        parts.append(block.group())
        start = block.end()
    parts.append(trim(data[start:]))
    return b"".join(parts)


def minify_css(data):
    # Trim formatting around delimiters, without touching strings or URL tokens.
    tokens = re.compile(rb'''("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\((?:\\.|[^)\\])*\)|\\.)|[ \t\n\f]*(?:;[ \t\n\f]*)?(})[ \t\n\f]*|[ \t\n\f]*([{;,])[ \t\n\f]*|(:)[ \t]+(?=[^ \t\n\f;{}])''',
                        re.DOTALL | re.IGNORECASE)
    return tokens.sub(lambda token: next(part for part in token.groups() if part), data)


def minify_inline_style(data):
    # Strip whole-line developer comments while retaining inline CSS tokens.
    data = re.sub(rb"(?m)^[ \t]*/\*[^\r\n]*?\*/[ \t]*(?=\r?$)", b"", data)
    return minify_css(data).strip()


build_web_sources()


def read_web_source(name):
    with open(os.path.join(SRC, name), "rb") as source:
        return source.read().replace(b"\r\n", b"\n").replace(b"\r", b"\n")


# Asset URLs are cached as immutable, so the token must change whenever the
# packaged web sources change, including between bench builds of one firmware version.
version_digest = hashlib.sha256()
for asset in WEB_ASSETS:
    name = asset.removesuffix(".gz")
    version_digest.update(name.encode("ascii") + b"\0" + read_web_source(name) + b"\0")
web_version = version_digest.hexdigest()[:16].encode("ascii")
bootstrap_version = re.compile(rb"(/theme\.js\?v=|data-ot-version',')[a-zA-Z0-9]+")

# Keep the layout inline for source previews. The installed pages share it
# through the existing style.css request, with its original cascade position.
config_workspace = re.compile(rb"(<style data-ot-config-workspace>)(.*?)(</style>)", re.DOTALL)
workspace_sources = [config_workspace.search(read_web_source(name))
                     for name in ("controllers.html", "system.html")]
if not all(workspace_sources) or workspace_sources[0][2] != workspace_sources[1][2]:
    raise RuntimeError("Controllers and System must share the same workspace stylesheet")
workspace_css = minify_css(re.sub(rb"/\*.*?\*/", b"", workspace_sources[0][2], flags=re.DOTALL)).strip()
if b"*/" in workspace_css:
    raise RuntimeError("Workspace stylesheet contains a CSS comment terminator")

for fname in os.listdir(SRC):
    if os.path.splitext(fname)[1] not in EXTS:
        continue
    # /config.html is a compatibility redirect served by firmware. Keep the
    # generated source for browser/static audits, but do not spend LittleFS on
    # a byte-identical second copy of the Controllers page.
    if fname == "config.html":
        continue
    src_path = os.path.join(SRC, fname)
    dst_path = os.path.join(DST, fname + ".gz")
    tmp_path = dst_path + ".tmp"
    # Normalize line endings to LF so the gzip output is byte-identical
    # regardless of the checkout OS (Windows autocrlf yields CRLF working
    # trees). Text assets only (.html/.js/.css), so this cannot corrupt bytes.
    data = read_web_source(fname)
    # Source-only HTML comments are useful to maintainers but cost scarce
    # Classic LittleFS space. They are not part of the browser contract.
    if os.path.splitext(fname)[1] == ".html":
        data = bootstrap_version.sub(lambda match: match[1] + web_version, data)
        data = re.sub(rb"<!--(?!\[if\b).*?-->", b"", data, flags=re.DOTALL | re.IGNORECASE)
        # Page modules are assembled into inline scripts to keep ECU page loads
        # deterministic. Minify the installed copy just like shared scripts;
        # editable sources remain readable under data_src/pages/.
        data = re.sub(rb"(<style\b[^>]*>)(.*?)(</style>)",
                      lambda block: block[1] + minify_inline_style(block[2]) + block[3],
                      data, flags=re.DOTALL | re.IGNORECASE)
        data = config_workspace.sub(rb"\1\3", data)
        data = trim_html_indent(minify_inline_scripts(data))
    elif os.path.splitext(fname)[1] == ".js":
        # Standalone source comments remain in data_src for maintainers, but
        # are not part of the browser contract and consume scarce Classic
        # LittleFS space. Only remove complete comment lines; inline tokens,
        # strings, regexes, and executable code remain byte-for-byte intact.
        data = re.sub(rb"(?m)^[ \t]*//[^\r\n]*(?:\r?\n|$)", b"", data)
        # Keep editable sources readable while reducing the installed shared
        # scripts enough to preserve the Classic ESP32 working/log reserve.
        # Terser's default non-top-level mangling retains globals referenced by
        # page markup and other scripts.
        data = minify_js(data)
    elif os.path.splitext(fname)[1] == ".css":
        # CSS comments document the editable source but are never observed by
        # the browser. Removing them keeps the approved UI within the Classic
        # ESP32 LittleFS working-space reserve.
        data = minify_css(re.sub(rb"/\*.*?\*/", b"", data, flags=re.DOTALL))
        if fname == "style.css":
            data += b"\n/* OT_CONFIG_WORKSPACE\n" + workspace_css + b"\n*/\n"
    # Zopfli produces ordinary gzip streams with a deterministic header and
    # leaves more LittleFS space for configuration transactions and logs.
    with open(tmp_path, "wb") as raw_out:
        raw_out.write(compress(data, numiterations=80))
    os.replace(tmp_path, dst_path)
    src_kb = os.path.getsize(src_path) / 1024
    dst_kb = os.path.getsize(dst_path) / 1024
    print(f"  {fname}: {src_kb:.0f}KB -> {dst_kb:.0f}KB gz")

digest = hashlib.sha256()
for fname in WEB_ASSETS:
    digest.update(fname.encode("utf-8"))
    with open(os.path.join(DST, fname), "rb") as asset:
        for chunk in iter(lambda: asset.read(65536), b""):
            digest.update(chunk)
marker_tmp = os.path.join(DST, ".assets_complete.tmp")
with open(marker_tmp, "w", encoding="ascii", newline="\n") as marker:
    marker.write(digest.hexdigest() + "\n")
os.replace(marker_tmp, os.path.join(DST, ".assets_complete"))

print("Done. Flash with uploadfs once, or choose all generated data/*.gz files in System > Maintenance > Manual update.")
