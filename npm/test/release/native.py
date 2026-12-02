"""Exercise the native lock, distribution and guard without a registry or JS package manager."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
NPM = ROOT / "npm"
TARGET = "x86_64-pc-windows-msvc"
VERSION = json.loads((NPM / "package.json").read_text())["version"]


def archive(path, names):
    with tarfile.open(path, "w:gz") as tar:
        for name in names:
            info = tarfile.TarInfo(name)
            info.size = 1
            tar.addfile(info, io.BytesIO(b"x"))


class NativeRelease(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)

    def test_lock_matches_manifest_and_paired_sdk(self):
        project = self.tmp / "npm"
        project.mkdir()
        (project / "package.json").write_bytes((NPM / "package.json").read_bytes())
        sdk = self.tmp / "vendor/libacde-next/acde-api"
        sdk.mkdir(parents=True)
        (sdk / "package.json").write_bytes((ROOT / "vendor/libacde-next/acde-api/package.json").read_bytes())
        subprocess.run([ACDE, "pm", "lock", project], check=True)
        self.assertEqual(json.loads((project / "acde.lock").read_text()), json.loads((NPM / "acde.lock").read_text()))

    def test_pack_guard_and_tampering(self):
        built = self.tmp / "built"
        built.mkdir()
        archive(built / f"acdevrt-{TARGET}.tar.gz", ["acde.exe"])
        archive(built / f"acdevtools-{TARGET}.tar.gz", ["acdevtool.exe"])
        archive(built / f"acdev-guest-{VERSION}.tar.gz", [
            f"{name}-{arch}" for name in ["acdevd", "acdev-agent"] for arch in ["x86_64", "aarch64"]
        ])
        out = self.tmp / "release"
        subprocess.run([ACDE, "run", ROOT / "npm/scripts/dist.ts", "--sdk", VERSION,
                        "--runtime", built, "--out", out], cwd=ROOT, check=True)
        guard = [ACDE, "run", ROOT / "scripts/release/release-guard.ts", "--dir", out,
                 "--version", VERSION, "--targets", TARGET]
        subprocess.run(guard, check=True)
        cli = out / VERSION / f"acdev-{VERSION}.tar.gz"
        with tarfile.open(cli) as tar:
            files = set(tar.getnames())
            prefix = f"acdev-{VERSION}/"
            self.assertIn(prefix + "bin/acdev", files)
            self.assertIn(prefix + "lib/acde-api/src/index.d.ts", files)
            self.assertFalse(any(Path(name).name in {"bun.lock", "bunfig.toml"} for name in files))
        original = cli.read_bytes()
        cli.write_bytes(original + b"!")
        result = subprocess.run(guard, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not the checksum", result.stderr)
        archive(cli, [f"acdev-{VERSION}/.env"])
        sums = cli.parent / "SHA256SUMS"
        sums.write_text(sums.read_text().replace(hashlib.sha256(original).hexdigest(), hashlib.sha256(cli.read_bytes()).hexdigest()))
        result = subprocess.run(guard, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("dotfile", result.stderr)


if __name__ == "__main__":
    ACDE = Path(sys.argv.pop(1)).resolve(strict=True)
    unittest.main()
