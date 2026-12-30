#!/usr/bin/env python3
"""Put the files of a published OpenTurbine package next to the browser installer.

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

CHIPS = {"esp32dev": "ESP32", "esp32s3dev": "ESP32-S3", "esp32s3n8r2": "ESP32-S3"}


def safe_name(name: str) -> str:
    path = PurePosixPath(name)
    if not name or path.is_absolute() or ".." in path.parts or not re.fullmatch(r"[A-Za-z0-9_./-]+", name):
        raise ValueError(f"unsafe file name in the package manifest: {name!r}")
    return str(path)


def prepare(package: Path, output: Path) -> dict:
    checksum = package.with_name(package.name + ".sha256")
    expected = checksum.read_text(encoding="utf-8-sig").split()[0].lower()
    if hashlib.sha256(package.read_bytes()).hexdigest() != expected:
        raise ValueError(f"{package.name} does not match its published checksum")

    result: dict = {"version": "", "pins": {}, "targets": {}}
    files: dict[str, bytes] = {}
    with zipfile.ZipFile(package) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        if manifest.get("project") != "OpenTurbine" or not manifest.get("version"):
            raise ValueError("this is not an OpenTurbine package")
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

    for route, data in files.items():
        path = output / route
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    (output / "package.json").write_text(json.dumps(result, indent=1) + "\n", encoding="utf-8")
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path, help="OpenTurbine_Recommended.zip, with its .sha256 file beside it")
    parser.add_argument("output", type=Path, help="the built site's install/package directory")
    args = parser.parse_args()
    try:
        result = prepare(args.package, args.output)
    except (OSError, KeyError, ValueError, zipfile.BadZipFile) as error:
        print(f"Browser installer files were not prepared: {error}", file=sys.stderr)
        return 1
    print(f"Browser installer files ready: OpenTurbine {result['version']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
