import importlib.util
import tempfile
import struct
import re
import unittest
from pathlib import Path
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("build_setup_package", ROOT / "tools" / "build_setup_package.py")
build_setup_package = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(build_setup_package)


class BuildSetupPackageTests(unittest.TestCase):
    def test_release_tool_and_package_versions_agree(self):
        source = (ROOT / "tools/setup_tool/main.go").read_text(encoding="utf-8")
        app = re.search(r'appVersion\s*=\s*"([^"]+)"', source).group(1)
        minimum = re.search(r'packageCompatibilityVersion\s*=\s*"([^"]+)"', source).group(1)
        self.assertEqual(app, build_setup_package.SETUP_TOOL_VERSION)
        self.assertEqual(minimum, build_setup_package.MINIMUM_SETUP_TOOL_VERSION)

    def test_stage_package_uses_schema_and_compliance_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            build_root = tmp / "build"
            for env in build_setup_package.TARGETS:
                env_dir = build_root / env
                env_dir.mkdir(parents=True)
                for name in ("bootloader.bin", "partitions.bin", "firmware.bin", "littlefs.bin"):
                    data = bytearray(256 if name == "firmware.bin" else 32)
                    if name == "firmware.bin":
                        struct.pack_into("<I", data, 32, 0xABCD5432)
                        data[176:184] = b"BUILD123"
                    (env_dir / name).write_bytes(data)
            boot_app0 = tmp / "boot_app0.bin"
            boot_app0.write_bytes(b"\x00" * 32)
            esptool = tmp / "esptool.exe"
            esptool.write_bytes(b"exe")
            esptool_license = tmp / "esptool-LICENSE"
            esptool_license.write_text("GPL test license", encoding="utf-8")
            stage = tmp / "stage"
            with mock.patch.object(build_setup_package, "BUILD_ROOTS", [build_root]), \
                mock.patch.object(build_setup_package, "find_boot_app0", return_value=boot_app0), \
                mock.patch.object(build_setup_package, "read_version", return_value="9.9.9"):
                manifest = build_setup_package.stage_package(stage, esptool, esptool_license)
            self.assertEqual(manifest["package_schema"], 5)
            self.assertEqual(manifest["pcb_profile_max_format_major"],2)
            self.assertTrue(manifest["pcb_profile_drv8353s"])
            self.assertEqual(manifest["setup_tool_version"], "0.8.0")
            self.assertEqual(manifest["minimum_setup_tool_version"], "0.8.0")
            self.assertTrue((stage / "LICENSE").exists())
            self.assertTrue((stage / "THIRD_PARTY_NOTICES.md").exists())
            self.assertEqual(
                __import__("json").loads((stage / "SBOM.spdx.json").read_text())["spdxVersion"],
                "SPDX-2.3",
            )
            self.assertEqual((stage / "tools" / "esptool-LICENSE").read_text(), "GPL test license")
            self.assertEqual(manifest["bundled_tools"]["esptool"]["version"], "5.3.0")
            self.assertTrue(any((stage / "pcb_profiles" / "targets").glob("*.json")))
            self.assertEqual(manifest["targets"]["esp32dev"]["pcb_profile"]["official_profiles"], [])
            shipped = manifest["targets"]["esp32s3dev"]["pcb_profile"]["official_profiles"]
            self.assertEqual([p["id"] for p in shipped], ["openturbine-s3-20261102", "openturbine-s3-20261125"])
            self.assertEqual(shipped[0]["revision"], "1.0-20261108")
            self.assertEqual(shipped[0]["name"], "OpenTurbine PCB v1.0")
            self.assertEqual(shipped[0]["firmware_target"], "esp32s3n8r2")
            self.assertEqual(shipped[1]["firmware_target"], "esp32s3dev")
            self.assertEqual(shipped[1]["revision"], "2.0-20261125")
            self.assertEqual(manifest["targets"]["esp32s3n8r2"]["pcb_profile"]["official_profiles"], shipped)
            source = __import__("json").loads((ROOT / "pcb_profiles/official/openturbine-s3-20261102.otpcb.json").read_text(encoding="utf-8"))
            labels = {p["label"] for p in source["ports"]}
            expected = {"Start Connector", "Stop Connector", "Status LED Connector", "Fault LED Connector", "GPIO 46", "GPIO 47"} | {f"Thermocouple {n} Connector" for n in range(1,3)}
            for prefix, count in [("IN",6),("OUT",6),("PWM",6),("ADC",8)]:
                expected |= {f"{prefix} {n} Connector" for n in range(1,count+1)}
            self.assertTrue(expected <= labels)
            self.assertFalse(any("openturbine-ecu-s3-v1" in str(p) for p in stage.rglob("*")))
            for target in manifest["targets"].values():
                self.assertRegex(target["build_id"], r"^[0-9a-f]{16}$")
                for image in target["usb_flash"]:
                    self.assertEqual(len(image["sha256"]), 64)
                    self.assertGreater(image["bytes"], 0)
                    self.assertTrue(image["source_commit"])
                    self.assertIsInstance(image["source_dirty"], bool)
                profile = target["pcb_profile"]
                self.assertGreater(int(profile["address"], 0), 0)
                self.assertGreater(profile["size"], 0)
                self.assertIsInstance(profile["official_profiles"], list)

if __name__ == "__main__":
    unittest.main()
