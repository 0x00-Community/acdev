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

from installed import SDK, verify_sdk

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
        project = self.tmp / "acdev/npm"
        project.mkdir(parents=True)
        (project / "package.json").write_bytes((NPM / "package.json").read_bytes())
        sdk = project / ".acde-pm/libacde/acde-api"
        sdk.mkdir(parents=True)
        (sdk / "package.json").write_bytes((SDK / "package.json").read_bytes())
        expected = json.loads((NPM / "acde.lock").read_text())
        subprocess.run([ACDE, "pm", "lock", project, "--registry", expected["registry"]], check=True)
        self.assertEqual(json.loads((project / "acde.lock").read_text()), expected)

    def test_pack_guard_and_tampering(self):
        built = self.tmp / "built"
        built.mkdir()
        archive(built / f"acdevrt-{TARGET}.tar.gz", ["acde.exe", "acdev.exe"])
        archive(built / f"acdev-guest-{VERSION}.tar.gz", [
            f"guest/{arch}/acdev" for arch in ["x86_64", "aarch64"]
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
            self.assertFalse(any(name.startswith(prefix + "bin/") for name in files))
            self.assertIn(prefix + "lib/acde-api/src/index.d.ts", files)
            self.assertFalse(any(Path(name).name in {"bun.lock", "bunfig.toml"} for name in files))
        with tempfile.TemporaryDirectory(dir=self.tmp) as extracted:
            with tarfile.open(out / VERSION / f"acde-api-{VERSION}.tar.gz") as tar:
                tar.extractall(extracted, filter="data")
            verify_sdk(Path(extracted) / "package", VERSION)

        sums = cli.parent / "SHA256SUMS"
        original_sums = sums.read_text()
        for line in original_sums.splitlines():
            digest, name = line.split("  ", 1)
            self.assertEqual(hashlib.sha256((cli.parent / name).read_bytes()).hexdigest(), digest)

        def reject(reason):
            result = subprocess.run(guard, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(reason, result.stderr)

        latest = out / "latest.json"
        manifest = json.loads(latest.read_text())
        for field, value, reason in [("tag", VERSION, "tag"), ("commit", "abc", "full sha"),
                                      ("base", "https://example.invalid/", "base"), ("files", [], "list")]:
            with self.subTest(field=field):
                latest.write_text(json.dumps({**manifest, field: value}))
                reject(reason)
        installers = manifest["installers"]
        self.assertEqual(set(installers), {"install.sh", "install.ps1"})
        for name, digest in installers.items():
            self.assertEqual(hashlib.sha256((out / name).read_bytes()).hexdigest(), digest)
        for value, reason in [({}, "installers must give"), ({**installers, "install.md": "0" * 64}, "installers must give"),
                              ({**installers, "install.sh": "0" * 64}, "not the file's")]:
            with self.subTest(installers=value):
                latest.write_text(json.dumps({**manifest, "installers": value}))
                reject(reason)
        latest.write_text(json.dumps(manifest))
        script = out / "install.sh"
        saved = script.read_bytes()
        script.write_bytes(saved + b"\n")
        reject("not the file's")
        script.write_bytes(saved)
        stray = out / VERSION / "notes.txt"
        stray.touch()
        reject("not on the allow-list")
        stray.unlink()
        mandatory = out / "install.md"
        saved = mandatory.read_bytes()
        mandatory.unlink()
        reject("missing from the release")
        mandatory.write_bytes(saved)
        original = cli.read_bytes()
        cli.write_bytes(original + b"!")
        reject("not the checksum")

        def checksum(path):
            lines = []
            for line in original_sums.splitlines():
                digest, name = line.split("  ", 1)
                if name == path.name:
                    digest = hashlib.sha256(path.read_bytes()).hexdigest()
                lines.append(f"{digest}  {name}\n")
            sums.write_text("".join(lines))

        cli.write_bytes(original)
        runtime = cli.parent / f"acdevrt-{TARGET}.tar.gz"
        saved = runtime.read_bytes()
        archive(runtime, ["wrong.exe"])
        checksum(runtime)
        reject("not exactly the files")
        runtime.write_bytes(saved)
        for name, payload, reason in [
            (".env", b"", "dotfile"), ("dist/test/log", b"", "test, fixture or log"),
            ("dist/app.js.map", b"", "source map"), ("dist/app.ts", b"", "TypeScript source"),
            ("dist/app.js", b"//# sourceMappingURL=app.js.map", "source map reference"),
            ("dist/app.js", b"sourcesContent", "sourcesContent"),
            ("dist/app.js", b"//# sourceURL=../source", "sourceURL"),
            ("dist/app.js", b"ghp_" + b"a" * 24, "GitHub token"),
            ("dist/app.js", b"home/runner/work/source", "local build path"),
            ("dist/bin.pdb", b"", "symbol"), ("dist/log.log", b"", "log file"),
            ("link", None, "symbolic link"),
        ]:
            with self.subTest(entry=name, problem=reason):
                with tarfile.open(cli, "w:gz") as tar:
                    member = tarfile.TarInfo(prefix + name)
                    if payload is None:
                        member.type = tarfile.SYMTYPE
                        member.linkname = "../outside"
                        tar.addfile(member)
                    else:
                        member.size = len(payload)
                        tar.addfile(member, io.BytesIO(payload))
                checksum(cli)
                reject(reason)

    def test_explicit_sdk_version_and_missing_input(self):
        out = self.tmp / "different sdk"
        args = [ACDE, "run", ROOT / "npm/scripts/dist.ts", "--out", out, "--version", VERSION, "--sdk", "9.9.9"]
        before = (SDK / "package.json").read_bytes()
        subprocess.run(args, cwd=ROOT, check=True)
        for filename, member in [(f"acdev-{VERSION}.tar.gz", f"acdev-{VERSION}/lib/acde-api/package.json"),
                                 ("acde-api-9.9.9.tar.gz", "package/package.json")]:
            with tarfile.open(out / VERSION / filename) as tar:
                self.assertEqual(json.load(tar.extractfile(member))["version"], "9.9.9")
        self.assertEqual((SDK / "package.json").read_bytes(), before)
        result = subprocess.run([*args, "--api", self.tmp / "missing"], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not the @acde/api package", result.stderr)


if __name__ == "__main__":
    ACDE = Path(sys.argv.pop(1)).resolve(strict=True)
    unittest.main()
