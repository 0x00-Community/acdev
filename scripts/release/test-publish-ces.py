#!/usr/bin/env python3
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("publish-ces.sh").absolute()

CURL = """#!/usr/bin/env python3
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

args = sys.argv[1:]
url = urlsplit(next(arg for arg in reversed(args) if arg.startswith("https://")))
destination = Path(args[args.index("-o") + 1])
parts = url.path.strip("/").split("/")
assert "latest" not in parts and "latest.json" not in parts
if "-T" in args:
    assert url.hostname == "fixture.r2.cloudflarestorage.com"
    assert parts[0] == "dl-0x00"
    parts = parts[1:]
else:
    assert url.hostname == "dl.0x00.community"
assert parts[:2] == ["ces", "acdev"]
if len(parts) == 3:
    # the channel's own installers, the only objects ever replaced
    assert parts[2] in ("install.sh", "install.ps1")
    stored = Path(os.environ["OBJECTS"]) / "root" / parts[2]
    if "-T" in args:
        assert "If-None-Match: *" not in args and "Cache-Control: no-cache" in args
        stored.write_bytes(Path(args[args.index("-T") + 1]).read_bytes())
        print("200", end="")
    elif stored.exists():
        destination.write_bytes(stored.read_bytes())
        print("200" if "-w" in args else "", end="")
    elif "-w" in args:
        print("404", end="")
    else:
        sys.exit(22)
    sys.exit(0)
assert len(parts) == 4 and re.fullmatch("ces-[1-9][0-9]*", parts[2])
stored = Path(os.environ["OBJECTS"]) / parts[2] / parts[3]
if "-T" in args:
    assert "If-None-Match: *" in args
    stored.parent.mkdir(exist_ok=True)
    source = Path(args[args.index("-T") + 1])
    try:
        with stored.open("xb") as output:
            output.write(source.read_bytes())
    except FileExistsError:
        print("412", end="")
    else:
        print("200", end="")
else:
    destination.write_bytes(stored.read_bytes())
"""

ARCHIVE = "acdevrt-x86_64-unknown-linux-gnu.tar.zst"


def installer(name, version):
    return f"# {name}\n  version={version}\n"


def release_fixture(root, n, content=b"archive fixture"):
    """The release directory dist.ts and the CES workflow leave for ces-N."""
    release = root / f"release-ces-{n}"
    version = f"1.2.3-ces.{n}"
    output = release / version
    output.mkdir(parents=True)
    (output / ARCHIVE).write_bytes(content)
    (output / "SHA256SUMS").write_text(f"{hashlib.sha256(content).hexdigest()}  {ARCHIVE}\n")
    for name in ("install.sh", "install.ps1"):
        (release / name).write_text(installer(name, version))
    (release / "latest.json").write_text(json.dumps({
        "tag": f"ces-{n}", "version": version, "commit": "a" * 40,
        "base": f"https://dl.0x00.community/ces/acdev/ces-{n}/",
        "installers": {name: hashlib.sha256(installer(name, version).encode()).hexdigest()
                       for name in ("install.sh", "install.ps1")},
        "libacde": {
            "name": "libacde", "version": "1.1.1-ces.3", "checksum": "b" * 64,
            "source": "registry+https://github.com/rust-lang/crates.io-index", "sdkCommit": "c" * 40,
            "artifacts": {ARCHIVE: hashlib.sha256(content).hexdigest()},
        },
    }))
    return release


class PublishCes(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.root = Path(self.scratch.name)
        self.objects = self.root / "objects"
        (self.objects / "root").mkdir(parents=True)
        (self.root / "curl").write_text(CURL)
        (self.root / "curl").chmod(0o755)
        self.env = {
            **os.environ,
            "PATH": f"{self.root}:{os.environ['PATH']}",
            "OBJECTS": str(self.objects),
            "R2_BUCKET": "dl-0x00",
            "R2_ACCOUNT_ID": "fixture",
            "R2_ACCESS_KEY_ID": "fixture",
            "R2_SECRET_ACCESS_KEY": "fixture",
        }

    def tearDown(self):
        self.scratch.cleanup()

    def publish(self, release, tag):
        return subprocess.run(["sh", SCRIPT, release, tag], env=self.env, capture_output=True, text=True)

    def channel(self, name="install.sh"):
        return (self.objects / "root" / name).read_text()

    def test_only_ces_keys_are_written_and_existing_objects_stay_immutable(self):
        release = release_fixture(self.root, 1)
        first = self.publish(release, "ces-1")
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(set(p.name for p in (self.objects / "ces-1").iterdir()),
                         {ARCHIVE, "install.sh", "install.ps1", "SHA256SUMS", "release.json"})
        retry = self.publish(release, "ces-1")
        self.assertEqual(retry.returncode, 0, retry.stderr)
        self.assertNotEqual(self.publish(release, "v1.2.3").returncode, 0)
        stored = self.objects / "ces-1" / ARCHIVE
        stored.write_bytes(b"existing object")
        self.assertNotEqual(self.publish(release, "ces-1").returncode, 0)
        self.assertEqual(stored.read_bytes(), b"existing object")

        # an installer that is not the one the manifest names stops the publish before anything is written
        stored.unlink()
        (self.objects / "root" / "install.sh").unlink()
        (release / "install.sh").write_text("changed after the manifest")
        changed = self.publish(release, "ces-1")
        self.assertNotEqual(changed.returncode, 0)
        self.assertIn("installers checksum does not match install.sh", changed.stderr)
        self.assertFalse(stored.exists())
        self.assertFalse((self.objects / "root" / "install.sh").exists())

    def test_the_channel_installers_follow_the_newest_release_only(self):
        one, two = release_fixture(self.root, 1), release_fixture(self.root, 2)
        self.assertEqual(self.publish(one, "ces-1").returncode, 0)
        self.assertEqual(self.channel(), (one / "install.sh").read_text())
        self.assertEqual(self.channel("install.ps1"), (one / "install.ps1").read_text())

        newer = self.publish(two, "ces-2")
        self.assertEqual(newer.returncode, 0, newer.stderr)
        self.assertEqual(self.channel(), (two / "install.sh").read_text())
        self.assertEqual(self.channel("install.ps1"), (two / "install.ps1").read_text())

        # rerunning an older tag publishes it but leaves the channel at the newer release
        older = self.publish(one, "ces-1")
        self.assertEqual(older.returncode, 0, older.stderr)
        self.assertIn("stays at ces-2", older.stdout)
        self.assertEqual(self.channel(), (two / "install.sh").read_text())
        self.assertEqual(self.channel("install.ps1"), (two / "install.ps1").read_text())

    def test_a_channel_installer_that_names_no_release_stops_the_publish(self):
        (self.objects / "root" / "install.sh").write_text("#!/bin/sh\n")
        result = self.publish(release_fixture(self.root, 1), "ces-1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("names no CES release", result.stderr)
        self.assertEqual(self.channel(), "#!/bin/sh\n")


if __name__ == "__main__":
    unittest.main()
