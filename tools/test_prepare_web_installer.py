"""The browser installer may only serve images that match the published package."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.prepare_web_installer import CHIPS, choose, prepare, prepare_all


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class PrepareWebInstallerTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.files = {}
        self.manifest = {"project": "OpenTurbine", "version": "1.2.3", "package_schema": 5, "targets": {}}
        for chip in ("esp32", "esp32-s3"):
            self.files[f"pcb_profiles/targets/{chip}.json"] = json.dumps({"chip": chip, "gpio": [1, 2]}).encode()
        profiles = []
        for name, target in (("V1", "esp32s3n8r2"), ("V2", "esp32s3dev")):
            data = name.encode()
            profiles.append({"id": f"id-{name}", "name": name, "revision": "1", "file": f"pcb_profiles/{name}.bin",
                             "sha256": digest(data), "firmware_target": target})
        for target, chip in CHIPS.items():
            data = target.encode()
            self.files[f"{target}/firmware.bin"] = data
            s3 = chip == "ESP32-S3"
            for profile in profiles if s3 else []:
                self.files[f"{target}/{profile['file']}"] = profile["name"].encode()
            self.manifest["targets"][target] = {
                "chip": chip,
                "usb_flash": [{"address": "0x10000", "file": "firmware.bin", "bytes": len(data), "sha256": digest(data)}],
                "pcb_profile": {"address": "0x610000", "size": 65536, "official_profiles": profiles if s3 else []}}

    def run_prepare(self, checksum=None):
        package = self.root / "OpenTurbine_Recommended.zip"
        with zipfile.ZipFile(package, "w") as archive:
            archive.writestr("manifest.json", json.dumps(self.manifest))
            for name, data in self.files.items():
                archive.writestr(name, data)
        Path(f"{package}.sha256").write_text(f"{checksum or digest(package.read_bytes())}  {package.name}\n")
        return prepare(package, self.root / "site")

    def test_copies_each_image_and_pairs_each_pcb_with_its_firmware(self):
        result = self.run_prepare()
        self.assertEqual(result["version"], "1.2.3")
        self.assertEqual(result["targets"]["esp32dev"]["images"][0]["address"], 0x10000)
        self.assertEqual((self.root / "site/1.2.3/esp32dev/firmware.bin").read_bytes(), b"esp32dev")
        names = {target: [p["name"] for p in entry["profiles"]] for target, entry in result["targets"].items()}
        self.assertEqual(result["targets"]["esp32s3dev"]["profiles"][0]["id"], "id-V2")
        self.assertEqual(result["targets"]["esp32dev"]["profile_partition"], {"address": 0x610000, "size": 65536})
        self.assertEqual(result["pins"]["esp32-s3"]["gpio"], [1, 2])
        self.assertEqual(names, {"esp32dev": [], "esp32s3dev": ["V2"], "esp32s3n8r2": ["V1"]})

    def assert_refused(self, message, **options):
        with self.assertRaisesRegex(ValueError, message):
            self.run_prepare(**options)
        self.assertFalse((self.root / "site").exists(), "nothing is published after a failed check")

    def test_offers_the_last_release_of_each_recent_series(self):
        tags = "v3.0.0 ui-dev-1 v2.8.0 v2.7.16 v2.7.9 v2.7.17 v2.6.0 setup-tool-v0.5.24".split()
        self.assertEqual(choose(tags), ["v3.0.0", "v2.8.0", "v2.7.17"])
        self.assertEqual(choose(["v3.1.0", "v3.0.0", "v2.8.0", "v2.7.16"]), ["v3.1.0", "v3.0.0", "v2.8.0"])
        self.assertEqual(choose(["v2.7.15"]), [])

    def test_lists_the_versions_newest_first(self):
        packages = []
        for version in ("2.9.0", "2.10.0"):
            self.manifest["version"] = version
            self.run_prepare()
            folder = self.root / version
            folder.mkdir()
            for name in ("OpenTurbine_Recommended.zip", "OpenTurbine_Recommended.zip.sha256"):
                (self.root / name).rename(folder / name)
            packages.append(folder / "OpenTurbine_Recommended.zip")
        self.assertEqual(prepare_all(packages, self.root / "all"), ["2.10.0", "2.9.0"])
        self.assertEqual(json.loads((self.root / "all/versions.json").read_text()), ["2.10.0", "2.9.0"])
        self.assertTrue((self.root / "all/2.9.0/package.json").is_file())
        with self.assertRaisesRegex(ValueError, "given twice"):
            prepare_all([packages[0], packages[0]], self.root / "twice")

    def test_refuses_a_package_of_an_older_schema(self):
        self.manifest["package_schema"] = 4
        self.assert_refused("too old")

    def test_refuses_a_changed_package(self):
        self.assert_refused("published checksum", checksum="0" * 64)

    def test_refuses_a_changed_image(self):
        self.files["esp32s3dev/firmware.bin"] = b"changed"
        self.assert_refused("does not match the package manifest")

    def test_refuses_a_file_outside_the_package(self):
        self.manifest["targets"]["esp32dev"]["usb_flash"][0]["file"] = "../secret"
        self.assert_refused("unsafe file name")

    def test_refuses_a_pin_list_for_another_chip(self):
        self.files["pcb_profiles/targets/esp32.json"] = json.dumps({"chip": "esp32-s3"}).encode()
        self.assert_refused("pin list of esp32")

    def test_refuses_an_image_for_another_chip(self):
        self.manifest["targets"]["esp32dev"]["chip"] = "ESP32-C3"
        self.assert_refused("expected ESP32")


if __name__ == "__main__":
    unittest.main()
