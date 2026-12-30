"""Verify what a clean setup-tool download receives after publishing."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import tempfile
import time
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener
import zipfile

from tools.build_setup_package import TARGETS


PACKAGE = "OpenTurbine_Recommended.zip"
SETUP_TOOL = "OpenTurbineSetupTool.exe"


class ReleaseRedirects(HTTPRedirectHandler):
    def __init__(self) -> None:
        self.destinations: list[str] = []

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        self.destinations.append(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def request(url: str) -> Request:
    return Request(url, headers={"Cache-Control": "no-cache", "User-Agent": "OpenTurbine-release-check"})


def download_asset(repository: str, tag: str, name: str, destination: Path) -> str:
    redirects = ReleaseRedirects()
    base = f"https://github.com/{repository}/releases"
    digest = hashlib.sha256()
    with build_opener(redirects).open(request(f"{base}/latest/download/{name}"), timeout=30) as reply:
        if f"{base}/download/{tag}/{name}" not in redirects.destinations:
            raise ValueError(f"The public default download for {name} has not switched to {tag}.")
        with destination.open("wb") as stream:
            for chunk in iter(lambda: reply.read(128 * 1024), b""):
                stream.write(chunk)
                digest.update(chunk)
    return digest.hexdigest()


def verify_checksum(sidecar: str, name: str, digest: str) -> None:
    fields = sidecar.split()
    if len(fields) != 2 or not re.fullmatch(r"[a-fA-F0-9]{64}", fields[0]) or fields[1] != name:
        raise ValueError(f"Invalid checksum file for {name}.")
    if fields[0].lower() != digest:
        raise ValueError(f"Downloaded {name} does not match its published checksum.")


def verify_manifest(bundle: Path, tag: str, commit: str) -> None:
    with zipfile.ZipFile(bundle) as archive:
        manifest = json.loads(archive.read("manifest.json"))
    if manifest.get("version") != tag.removeprefix("v"):
        raise ValueError("The published firmware version does not match the tag.")
    if manifest.get("source_commit") != commit or manifest.get("source_dirty") is not False:
        raise ValueError("The published package does not match the clean release commit.")
    if set(manifest.get("targets", {})) != set(TARGETS):
        raise ValueError("The published package does not contain every supported board target.")


def expected_downloads(assets: set[str], setup_tool: bool) -> tuple[str, ...]:
    if not setup_tool and SETUP_TOOL in assets:
        raise ValueError("An unsigned Windows Setup Tool must not be published.")
    names = (PACKAGE, SETUP_TOOL) if setup_tool else (PACKAGE,)
    for name in names:
        if not {name, name + ".sha256"}.issubset(assets):
            raise ValueError(f"GitHub has not listed {name} and its checksum.")
    return names


def verify_release(repository: str, tag: str, commit: str, setup_tool: bool) -> None:
    opener = build_opener()
    with opener.open(request(f"https://api.github.com/repos/{repository}/releases/latest"),
                     timeout=30) as reply:
        release = json.load(reply)
    if release.get("tag_name") != tag or release.get("draft") or release.get("prerelease"):
        raise ValueError(f"GitHub reports {release.get('tag_name')} as latest. Expected {tag}.")
    assets = {asset["name"] for asset in release.get("assets", [])}
    with tempfile.TemporaryDirectory(prefix="openturbine-release-") as directory:
        folder = Path(directory)
        for name in expected_downloads(assets, setup_tool):
            checksum_name = name + ".sha256"
            checksum = folder / checksum_name
            download_asset(repository, tag, checksum_name, checksum)
            digest = download_asset(repository, tag, name, folder / name)
            verify_checksum(checksum.read_text(encoding="utf-8-sig"), name, digest)
        verify_manifest(folder / PACKAGE, tag, commit)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository", help="GitHub repository in owner/name form")
    parser.add_argument("tag")
    parser.add_argument("commit", help="Expected source commit from the tagged checkout")
    parser.add_argument("--setup-tool", action="store_true", help="The release includes a signed Setup Tool")
    args = parser.parse_args()
    for attempt in range(1, 7):
        try:
            verify_release(args.repository, args.tag, args.commit, args.setup_tool)
            print(f"{args.tag}: public flasher downloads, checksums and firmware manifest verified.")
            return
        except (URLError, OSError, ValueError, zipfile.BadZipFile, KeyError) as error:
            if attempt == 6:
                raise SystemExit(f"Published release verification failed: {error}") from error
            print(f"Published release verification {attempt}/6: {error}", flush=True)
            time.sleep(20)


if __name__ == "__main__":
    main()
