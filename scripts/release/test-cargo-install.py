"""Install both packaged crates locally and exercise the binaries after removing their sources."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory


def test(stage, archives):
    prefix = stage / "prefix"
    with TemporaryDirectory(dir=stage) as temp:
        src = Path(temp)
        for crate in archives:
            with tarfile.open(crate) as archive:
                archive.extractall(src, filter="data")
        app, = src.glob("acdev-*")
        host, = src.glob("acde-hostwin-*")
        with tarfile.open(app / "scripts/cli/assets.tar.gz") as assets:
            expected_sdk = {
                item.name.removeprefix("lib/acde-api/"): assets.extractfile(item).read()
                for item in assets.getmembers() if item.isfile() and item.name.startswith("lib/acde-api/")
            }
            schema = assets.extractfile("lib/acdev/templates/config.schema.json").read()
        subprocess.run([
            "cargo", "install", "--debug", "--root", prefix, "--path", app,
            "--config", f"patch.crates-io.acde-hostwin.path={json.dumps(str(host))}",
        ], cwd=src, check=True)

    env = {k: v for k, v in os.environ.items() if not k.startswith("ACDEV_")}
    env["PATH"] = str(prefix / "bin")
    project = stage / "sample"
    suffix = ".exe" if os.name == "nt" else ""

    def run(command, *args, cwd=stage):
        return subprocess.check_output([prefix / "bin" / (command + suffix), *args], cwd=cwd, env=env, text=True)

    assert "Usage: acdev <command>" in run("acdev", "--help")
    assert "usage: acde app" in run("acde", "--help")
    assert "HTML in" in run("acdev", "new", "sample", "--yes", "--no-install")
    assert "ok: sample" in run("acdev", "check", cwd=project)
    assert "up to date" in run("acdev", "sdk", "show", cwd=project)
    sdk = project / ".acde-sdk"
    assert "src/index.d.ts" in expected_sdk and "LICENSE" in expected_sdk
    actual = {f.relative_to(sdk).as_posix(): f.read_bytes() for f in sdk.rglob("*") if f.is_file()}
    assert actual.keys() == expected_sdk.keys(), actual.keys() ^ expected_sdk.keys()
    for name, content in expected_sdk.items():
        assert actual[name] == content, name
    assert (project / "acde.config.schema.json").read_bytes() == schema
    assert "built app sample" in run("acdev", "build", cwd=project)
    assert (project / ".acde/web/index.html").is_file()
    script = stage / "runtime.mjs"
    script.write_text("acde_sys.stdout('runtime-ok')")
    assert run("acde", "run", script) == "runtime-ok"
    assert run("acdev", "run", script) == "runtime-ok"


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: test-cargo-install.py <acdev.crate> <acde-hostwin.crate>")
    with TemporaryDirectory(prefix="acdev cargo install ") as directory:
        test(Path(directory), sys.argv[1:])
    print("Standalone Cargo installation passed")
