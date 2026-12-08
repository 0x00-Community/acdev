"""Run the installer against a local distribution and verify its SDK, templates and rollback."""
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
from threading import Thread

ROOT = Path(__file__).resolve().parents[3]
SDK = Path(os.environ["ACDEV_LIBACDE_SDK"])


def verify_sdk(installed, version):
    manifest = json.loads((SDK / "package.json").read_text())
    assert json.loads((installed / "package.json").read_text()) == {**manifest, "version": version}
    for name in manifest["files"]:
        source = SDK / name
        for path in (source.rglob("*") if source.is_dir() else [source]):
            if path.is_file():
                relative = path.relative_to(SDK)
                assert (installed / relative).read_bytes() == path.read_bytes(), relative
    assert (installed / "LICENSE").read_bytes() == (SDK.parent / "LICENSE").read_bytes()


def host_archive(binary, directory):
    system = platform.system()
    machine = platform.machine().lower()
    arch = {"arm64": "aarch64", "amd64": "x86_64"}.get(machine, machine)
    if system == "Windows":
        target, ext, mode = "x86_64-pc-windows-msvc", ".tar.gz", "w:gz"
    elif system == "Darwin":
        target, ext, mode = arch + "-apple-darwin", ".tar.xz", "w:xz"
    else:
        libc = "musl" if list(Path("/lib").glob("ld-musl-*")) else "gnu"
        target, ext, mode = f"{arch}-unknown-linux-{libc}", ".tar.zst", "w"
    dest = directory / ("acdevrt-" + target + ext)
    plain = dest.with_suffix("") if mode == "w" else dest
    options = {"preset": 0} if mode == "w:xz" else {"compresslevel": 1} if mode == "w:gz" else {}
    with tarfile.open(plain, mode, **options) as archive:
        exe = ".exe" if system == "Windows" else ""
        archive.add(binary, arcname=f"acde{exe}")
        archive.add(binary.with_name(f"acdev{exe}"), arcname=f"acdev{exe}")
    if mode == "w":
        subprocess.run(["zstd", "-q", "-1", "--rm", plain, "-o", dest], check=True)
    return dest.name


@contextmanager
def mirror(directory):
    if os.name != "nt":
        yield directory.as_uri()
        return
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=directory)) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


def exercise(stage, binary):
    home = stage / "home"
    home.mkdir()
    prefix, built, dist = home / "acdev install", stage / "built", stage / "dist"
    built.mkdir()
    dist.mkdir()
    runtime = host_archive(binary, built)

    def pack(version):
        subprocess.run([binary, "run", ROOT / "npm/scripts/dist.ts", "--version", version, "--sdk",
                        version, "--out", dist, "--runtime", built], cwd=stage, check=True)

    first, next_version, last = "1.8.1", "1.8.2", "1.8.3"
    pack(first)
    env = {k: v for k, v in os.environ.items() if not k.startswith("ACDEV_")}
    env.update(HOME=str(home), ZDOTDIR=str(home), XDG_CONFIG_HOME=str(home / ".config"),
               SHELL="/bin/zsh", ACDEV_INSTALL=str(prefix))
    with mirror(dist) as url:
        env["ACDEV_DIST"] = url
        if os.name == "nt":
            command = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", dist / "install.ps1", "-NoModifyPath"]
        else:
            command = ["sh", dist / "install.sh"]

        def install(success=True):
            proc = subprocess.run(command, cwd=stage, env=env, text=True, capture_output=True)
            assert (proc.returncode == 0) == success, (proc.stdout, proc.stderr)
            return proc.stdout + proc.stderr

        install()
        current = prefix / "current"
        assert current.resolve() == (prefix / "versions" / first).resolve()
        verify_sdk(current / "lib/acde-api", first)
        cli = current / "bin" / ("acdev.exe" if os.name == "nt" else "acdev")
        subprocess.run([str(cli), "new", "sample", "--yes", "--no-install"], cwd=stage, env=env, check=True)
        sample = stage / "sample"
        verify_sdk(sample / ".acde-sdk", first)
        assert (sample / "acde.config.schema.json").read_bytes() == (ROOT / "npm/templates/config.schema.json").read_bytes()
        for cmd in ["check", "build"]:
            subprocess.run([str(cli), cmd], cwd=sample, env=env, check=True)
        assert (sample / ".acde/web/index.html").read_bytes() == (sample / "index.html").read_bytes()

        pack(next_version)
        new_archive = dist / next_version / runtime
        new_archive.unlink()
        install(False)
        assert current.resolve() == (prefix / "versions" / first).resolve()
        new_archive.write_bytes(b"incorrect checksum")
        assert "checksum" in install(False).lower()
        assert current.resolve() == (prefix / "versions" / first).resolve()
        assert not (prefix / "versions" / next_version).exists()
        shutil.copyfile(built / runtime, new_archive)
        install()
        assert current.resolve() == (prefix / "versions" / next_version).resolve()
        assert (prefix / "versions" / first).is_dir()
        pack(last)
        install()
        assert current.resolve() == (prefix / "versions" / last).resolve()
        assert (prefix / "versions" / next_version).is_dir()
        assert not (prefix / "versions" / first).exists()
        if os.name != "nt":
            assert (home / ".profile").read_text().count("# acdev") == 1
            assert not (current / "libexec/acde").exists()
            assert all(path.is_file() and not path.is_symlink() for path in (current / "bin").iterdir())
            exercise_update(stage, cli, current, prefix, env, pack, dist, last)


def exercise_update(stage, cli, current, prefix, env, pack, dist, last):
    plain = {k: v for k, v in env.items() if k not in {"ACDEV_INSTALL", "CI", "ACDEV_NO_UPDATE_CHECK"}}

    def update(*args, code=0):
        proc = subprocess.run([str(cli), "update", *args], cwd=stage, env=plain, text=True, capture_output=True,
                              stdin=subprocess.DEVNULL)
        assert proc.returncode == code, (proc.returncode, proc.stdout, proc.stderr)
        return proc.stdout + proc.stderr

    def at(version):
        return current.resolve() == (prefix / "versions" / version).resolve()

    assert "is the newest" in update("--check")
    pack("1.8.4")
    pack("99.0.0")
    assert "no terminal to ask on" in update("1.8.4", code=3)
    assert at(last)
    script = dist / "install.sh"
    saved = script.read_bytes()
    script.write_bytes(saved + b"\n")
    assert "not running it" in update("1.8.4", "--yes", code=1)
    assert at(last)
    script.write_bytes(saved)
    assert "no acdev 1.9.0 at" in update("1.9.0", "--yes", code=1)
    update("1.8.4", "--yes")
    assert at("1.8.4")
    assert "acdev 99.0.0 is out" in update("--check", code=4)
    update("--yes")
    assert at("99.0.0")
    assert not (Path(env["HOME"]) / ".acdev").exists()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="installed acdev ") as temp:
        exercise(Path(temp).resolve(), Path(sys.argv[1]).resolve())
    print("Installed SDK, upgrade, rollback and acdev update checks passed")
