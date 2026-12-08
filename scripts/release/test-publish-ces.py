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
import sys
from urllib.parse import urlsplit

args = sys.argv[1:]
url = urlsplit(args[-1] if "-T" in args else args[args.index("-o") - 1])
destination = Path(args[args.index("-o") + 1])
parts = url.path.strip("/").split("/")
assert "latest" not in parts and "latest.json" not in parts
assert parts[:-1] == (["dl-0x00"] if "-T" in args else []) + ["ces", "acdev", "ces-1"]
stored = Path(os.environ["OBJECTS"]) / parts[-1]
if "-T" in args:
    assert url.hostname == "fixture.r2.cloudflarestorage.com"
    assert "If-None-Match: *" in args
    source = Path(args[args.index("-T") + 1])
    try:
        with stored.open("xb") as output:
            output.write(source.read_bytes())
    except FileExistsError:
        print("412", end="")
    else:
        print("200", end="")
else:
    assert url.hostname == "dl.0x00.community"
    destination.write_bytes(stored.read_bytes())
"""


class PublishCes(unittest.TestCase):
    def test_only_ces_keys_are_written_and_existing_objects_stay_immutable(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            objects = root / "objects"
            objects.mkdir()
            (root / "curl").write_text(CURL)
            (root / "curl").chmod(0o755)

            release = root / "release"
            version = "1.2.3-ces.1"
            output = release / version
            output.mkdir(parents=True)
            archive = "acdevrt-x86_64-unknown-linux-gnu.tar.zst"
            content = b"archive fixture"
            (output / archive).write_bytes(content)
            (output / "SHA256SUMS").write_text(f"{hashlib.sha256(content).hexdigest()}  {archive}\n")
            for name in ("install.sh", "install.ps1"):
                (release / name).write_text(name)
            (release / "latest.json").write_text(json.dumps({
                "tag": "ces-1", "version": version, "commit": "a" * 40,
                "base": "https://dl.0x00.community/ces/acdev/ces-1/",
                "installers": {name: hashlib.sha256(name.encode()).hexdigest() for name in ("install.sh", "install.ps1")},
                "libacde": {
                    "name": "libacde", "version": "1.1.1-ces.3", "checksum": "b" * 64,
                    "source": "registry+https://github.com/rust-lang/crates.io-index", "sdkCommit": "c" * 40,
                    "artifacts": {archive: hashlib.sha256(content).hexdigest()},
                },
            }))
            env = {
                **os.environ,
                "PATH": f"{root}:{os.environ['PATH']}",
                "OBJECTS": str(objects),
                "R2_BUCKET": "dl-0x00",
                "R2_ACCOUNT_ID": "fixture",
                "R2_ACCESS_KEY_ID": "fixture",
                "R2_SECRET_ACCESS_KEY": "fixture",
            }

            def publish(tag="ces-1"):
                return subprocess.run(["sh", SCRIPT, release, tag], env=env, capture_output=True, text=True)

            first = publish()
            self.assertEqual(first.returncode, 0, first.stderr)
            self.assertEqual(set(p.name for p in objects.iterdir()),
                             {archive, "install.sh", "install.ps1", "SHA256SUMS", "release.json"})
            retry = publish()
            self.assertEqual(retry.returncode, 0, retry.stderr)
            self.assertNotEqual(publish("v1.2.3").returncode, 0)
            (objects / archive).write_bytes(b"existing object")
            self.assertNotEqual(publish().returncode, 0)
            self.assertEqual((objects / archive).read_bytes(), b"existing object")

            # an installer that is not the one the manifest names stops the publish before anything is written
            (objects / archive).unlink()
            (release / "install.sh").write_text("changed after the manifest")
            changed = publish()
            self.assertNotEqual(changed.returncode, 0)
            self.assertIn("installers checksum does not match install.sh", changed.stderr)
            self.assertFalse((objects / archive).exists())


if __name__ == "__main__":
    unittest.main()
