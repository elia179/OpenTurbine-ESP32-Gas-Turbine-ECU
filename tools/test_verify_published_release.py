import hashlib
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

from tools.verify_published_release import PACKAGE, SETUP_TOOL, expected_downloads, verify_checksum, verify_manifest


class PublishedReleaseTests(unittest.TestCase):
    def test_checksum_is_for_the_downloaded_asset(self):
        digest = hashlib.sha256(b"test download").hexdigest()
        verify_checksum(f"{digest}  file.zip\n", "file.zip", digest)
        for sidecar in (f"{digest}  wrong.zip", f"{'0' * 64}  file.zip", "bad checksum"):
            with self.subTest(sidecar=sidecar), self.assertRaises(ValueError):
                verify_checksum(sidecar, "file.zip", digest)

    def test_manifest_matches_tag_commit_and_supported_targets(self):
        clean = dict(version="2.7.10", source_commit="example-commit", source_dirty=False,
                     targets={"esp32dev": {}, "esp32s3dev": {}, "esp32s3n8r2": {}})
        variants = [
            (clean, None),
            ({**clean, "version": "2.7.9"}, "version"),
            ({**clean, "source_commit": "other"}, "commit"),
            ({**clean, "source_dirty": True}, "commit"),
            ({**clean, "targets": {"esp32dev": {}}}, "target"),
        ]
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory) / "recommended.zip"
            for manifest, error in variants:
                with self.subTest(manifest=manifest):
                    with zipfile.ZipFile(bundle, "w") as archive:
                        archive.writestr("manifest.json", json.dumps(manifest))
                    if error:
                        with self.assertRaisesRegex(ValueError, error):
                            verify_manifest(bundle, "v2.7.10", "example-commit")
                    else:
                        verify_manifest(bundle, "v2.7.10", "example-commit")

    def test_only_a_signed_setup_tool_is_published(self):
        package = {PACKAGE, PACKAGE + ".sha256"}
        both = package | {SETUP_TOOL, SETUP_TOOL + ".sha256"}
        self.assertEqual(expected_downloads(package, False), (PACKAGE,))
        self.assertEqual(expected_downloads(both, True), (PACKAGE, SETUP_TOOL))
        for assets, signed in ((both, False), (package, True), ({PACKAGE}, False)):
            with self.subTest(assets=assets, signed=signed), self.assertRaises(ValueError):
                expected_downloads(assets, signed)


if __name__ == "__main__":
    unittest.main()
