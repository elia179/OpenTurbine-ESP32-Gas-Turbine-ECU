"""CI splits the release gate into parallel jobs. Prove that nothing falls out."""
from pathlib import Path
import re
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]
CI = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")


def listed(*args: str) -> list[str]:
    out = subprocess.run([shutil.which("node"), "tools/run_ui_audits.cjs", "--list", *args],
                         cwd=ROOT, check=True, capture_output=True, text=True).stdout
    return out.split()


class ReleaseParts(unittest.TestCase):
    def test_every_page_audit_runs_in_exactly_one_shard(self):
        count = int(re.search(r"--shard \$\{\{ matrix\.shard \}\}/(\d+)", CI)[1])
        shards = [int(n) for n in re.search(r"shard: \[([\d, ]+)\]", CI)[1].split(",")]
        self.assertEqual(shards, list(range(1, count + 1)))
        everything = sorted(p.name for p in (ROOT / "tools").glob("ui_*.cjs"))
        self.assertEqual(sorted(sum((listed("--shard", f"{n}/{count}") for n in shards), [])), everything)
        self.assertEqual(listed(), everything)

    def test_ci_runs_every_part_and_the_gate_waits_for_every_job(self):
        source = (ROOT / "tools/run_release_checks.py").read_text(encoding="utf-8")
        parts = re.findall(r'"(\w+)"', re.search(r"PARTS = \((.*?)\)", source)[1])
        self.assertEqual(sorted(set(re.findall(r"--part (\w+)", CI))), sorted(parts))
        jobs = re.findall(r"^  ([\w-]+):$", CI.split("\njobs:\n")[1], re.M)
        needs = re.search(r"needs: \[(.*?)\]", CI)[1].replace(" ", "").split(",")
        self.assertEqual(sorted(needs), sorted(set(jobs) - {"required-safety-gate"}))


if __name__ == "__main__":
    unittest.main()
