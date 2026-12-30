#!/usr/bin/env python3
"""Put the files of published OpenTurbine packages next to the browser installer.

GitHub does not let another web page read its release downloads, so the public
site serves the same images itself. Nothing is rebuilt: every image is checked
against the package manifest and copied unchanged.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path, PurePosixPath

OLDEST = (2, 7, 16)  # Earlier packages have no N8R2 image and an older PCB profile format.
SERIES = 3
CHIPS = {"esp32dev": "ESP32", "esp32s3dev": "ESP32-S3", "esp32s3n8r2": "ESP32-S3"}


def choose(tags: list[str]) -> list[str]:
    """The newest release and the last release of the series before it, newest first."""
    series: dict[tuple[int, int], tuple[int, int, int]] = {}
    for tag in tags:
        if match := re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", tag.strip()):
            version = tuple(int(part) for part in match.groups())
            if version >= OLDEST:
                series[version[:2]] = max(version, series.get(version[:2], version))
    return ["v%d.%d.%d" % version for version in sorted(series.values(), reverse=True)[:SERIES]]


def safe_name(name: str) -> str:
    path = PurePosixPath(name)
    if not name or path.is_absolute() or ".." in path.parts or not re.fullmatch(r"[A-Za-z0-9_./-]+", name):
        raise ValueError(f"unsafe file name in the package manifest: {name!r}")
    return str(path)


def prepare(package: Path, output: Path) -> dict:
    """Check one package and write it to output/VERSION."""
    checksum = package.with_name(package.name + ".sha256")
    expected = checksum.read_text(encoding="utf-8-sig").split()[0].lower()
    if hashlib.sha256(package.read_bytes()).hexdigest() != expected:
        raise ValueError(f"{package.name} does not match its published checksum")

    result: dict = {"version": "", "pins": {}, "targets": {}}
    files: dict[str, bytes] = {}
    with zipfile.ZipFile(package) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        if manifest.get("project") != "OpenTurbine" or not re.fullmatch(r"\d+\.\d+\.\d+[A-Za-z0-9.-]*", manifest.get("version", "")):
            raise ValueError("this is not an OpenTurbine package")
        if manifest.get("package_schema", 0) < 5:
            raise ValueError(f"the package of version {manifest['version']} is too old for the browser installer")
        result["version"] = manifest["version"]

        # The pin lists let the page check a person's own PCB profile.
        for chip in sorted({name.lower() for name in CHIPS.values()}):
            pins = json.loads(archive.read(f"pcb_profiles/targets/{chip}.json"))
            if pins["chip"] != chip:
                raise ValueError(f"the pin list of {chip} is for {pins['chip']}")
            result["pins"][chip] = pins

        def take(target: str, name: str, sha256: str) -> str:
            route = f"{target}/{safe_name(name)}"
            data = archive.read(route)
            if hashlib.sha256(data).hexdigest() != sha256.lower():
                raise ValueError(f"{route} does not match the package manifest")
            files[route] = data
            return route

        for target, chip in CHIPS.items():
            source = manifest["targets"][target]
            if source["chip"] != chip:
                raise ValueError(f"{target} is for {source['chip']}, expected {chip}")
            images = []
            for entry in source["usb_flash"]:
                route = take(target, entry["file"], entry["sha256"])
                if len(files[route]) != entry["bytes"]:
                    raise ValueError(f"{route} has the wrong size")
                images.append({"address": int(entry["address"], 16), "file": route,
                               "bytes": entry["bytes"], "sha256": entry["sha256"].lower()})
            partition = source["pcb_profile"]
            address = int(partition["address"], 16)
            profiles = []
            for profile in partition.get("official_profiles", []):
                # Each profile names the only image it may be installed with.
                if profile.get("firmware_target", target) != target:
                    continue
                route = take(target, profile["file"], profile["sha256"])
                if len(files[route]) > partition["size"]:
                    raise ValueError(f"{route} is larger than its partition")
                profiles.append({"id": profile["id"], "name": profile["name"], "revision": profile["revision"], "image": {
                    "address": address, "file": route, "bytes": len(files[route]),
                    "sha256": profile["sha256"].lower()}})
            result["targets"][target] = {"chip": chip, "images": images, "profiles": profiles,
                                         "profile_partition": {"address": address, "size": partition["size"]}}

    output = output / result["version"]
    for route, data in files.items():
        path = output / route
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    (output / "package.json").write_text(json.dumps(result, indent=1) + "\n", encoding="utf-8")
    return result


def prepare_all(packages: list[Path], output: Path) -> list[str]:
    """Write every package and the list of versions, newest first."""
    versions = [prepare(package, output)["version"] for package in packages]
    versions.sort(key=lambda version: [int(part) for part in re.findall(r"\d+", version)[:3]], reverse=True)
    if len(set(versions)) != len(versions):
        raise ValueError("a version is given twice")
    (output / "versions.json").write_text(json.dumps(versions) + "\n", encoding="utf-8")
    return versions


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packages", type=Path, nargs="+", help="OpenTurbine_Recommended.zip, with its .sha256 file beside it")
    parser.add_argument("output", type=Path, help="the built site's install/package directory")
    if sys.argv[1:] == ["--choose"]:  # Release tags on standard input, the versions to offer on standard output.
        print("\n".join(choose(sys.stdin.read().split())))
        return 0
    args = parser.parse_args()
    try:
        versions = prepare_all(args.packages, args.output)
    except (OSError, KeyError, ValueError, zipfile.BadZipFile) as error:
        print(f"Browser installer files were not prepared: {error}", file=sys.stderr)
        return 1
    print(f"Browser installer files ready: OpenTurbine {', '.join(versions)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
