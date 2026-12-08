import hashlib
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
from urllib.parse import parse_qs, urlparse
from xml.sax.saxutils import escape

PREFIX = "agentcomputer/acdev"


def fake_curl():
    args = sys.argv[2:]
    parsed = urlparse(args[-1])
    store = Path(os.environ["TEST_R2"])
    path = store / parsed.path.removeprefix("/test-bucket/")
    response = Path(args[args.index("-o") + 1])
    if "-T" in args:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(Path(args[args.index("-T") + 1]).read_bytes())
    elif "-X" in args:
        assert args[args.index("-X") + 1] == "DELETE"
        path.unlink()
    elif parsed.query:
        prefix = parse_qs(parsed.query)["prefix"][0]
        keys = sorted(escape(str(path.relative_to(store))) for path in (store / prefix).iterdir())
        body = "".join(f"<Contents><Key>{key}</Key></Contents>" for key in keys)
        response.write_text(f"<ListBucketResult><IsTruncated>false</IsTruncated>{body}</ListBucketResult>")
    elif path.is_file():
        response.write_bytes(path.read_bytes())
        print(200, end="")
    else:
        print(404, end="")


def test_publish():
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        bin_dir = work / "bin"
        bin_dir.mkdir()
        curl = bin_dir / "curl"
        curl.write_text(f'#!/bin/sh\nexec {shlex.quote(sys.executable)} {shlex.quote(__file__)} --curl "$@"\n')
        curl.chmod(0o755)
        store = work / "bucket"
        remote = store / PREFIX
        partial = remote / "2.0.1"
        partial.mkdir(parents=True)
        (remote / "latest").write_text("2.0.0\n")
        (partial / "stale.tar.gz").write_text("partial upload")
        release = work / "release"
        version = release / "2.0.1"
        version.mkdir(parents=True)
        archives = {"acdev-2.0.1.tar.gz": b"cli", "acdev-guest-2.0.1.tar.gz": b"guest"}
        for name, data in archives.items():
            (version / name).write_bytes(data)
        (version / "SHA256SUMS").write_text("".join(f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in archives.items()))
        for name in ("latest", "install.sh", "install.ps1", "install.md"):
            (release / name).write_text("2.0.1\n" if name == "latest" else name)
        installers = {name: hashlib.sha256(name.encode()).hexdigest() for name in ("install.sh", "install.ps1")}
        (release / "latest.json").write_text(json.dumps({"version": "2.0.1", "installers": installers}))

        env = dict(os.environ, PATH=f"{bin_dir}{os.pathsep}{os.environ['PATH']}", TEST_R2=str(store), R2_BUCKET="test-bucket",
                   R2_ACCOUNT_ID="test", R2_ACCESS_KEY_ID="test", R2_SECRET_ACCESS_KEY="test")
        script = Path(__file__).with_name("publish.sh")
        (release / "install.sh").write_text("changed after dist")
        refused = subprocess.run(["sh", script, release], env=env, capture_output=True, text=True)
        assert refused.returncode == 1 and "SHA-256 of install.sh and install.ps1" in refused.stderr, refused.stderr
        assert {path.name for path in partial.iterdir()} == {"stale.tar.gz"}
        assert (remote / "latest").read_text() == "2.0.0\n"
        (release / "install.sh").write_text("install.sh")
        subprocess.run(["sh", script, release], env=env, check=True)

        assert {path.name for path in partial.iterdir()} == {"SHA256SUMS", *archives}
        for name, data in archives.items():
            assert (partial / name).read_bytes() == data
        assert (partial / "SHA256SUMS").read_bytes() == (version / "SHA256SUMS").read_bytes()
        assert (remote / "latest").read_text() == "2.0.1\n"


if __name__ == "__main__":
    if sys.argv[1:] and sys.argv[1] == "--curl":
        fake_curl()
    else:
        test_publish()
