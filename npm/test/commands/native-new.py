"""Run with python3 native-new.py <native acdev> <paired acde-api directory>."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory


def check(stage, binary, sdk):
    npm = Path(__file__).resolve().parents[2]
    windows = os.name == "nt"
    root = stage / "install prefix"
    runtime = root / "bin" / ("acde.exe" if windows else "acde")
    cli = root / "bin" / ("acdev.exe" if windows else "acdev")
    runtime.parent.mkdir(parents=True)
    shutil.copy2(binary, runtime)
    shutil.copy2(binary.with_name(cli.name), cli)
    cli.chmod(0o755)
    shutil.copytree(npm / "templates", root / "lib/acdev/templates")
    shutil.copytree(sdk, root / "lib/acde-api")
    if not (root / "lib/acde-api/LICENSE").is_file():
        shutil.copy2(sdk.parent / "LICENSE", root / "lib/acde-api/LICENSE")
    tools = stage / "tools"
    tools.mkdir()
    if windows:
        path = str(Path(os.environ["SystemRoot"]) / "System32")
    else:
        commands = ["dirname", "readlink", "uname", "git", "cp"]
        if sys.platform.startswith("linux"):
            commands.append("ldd")
        for name in commands:
            (tools / name).symlink_to(shutil.which(name))
        path = str(tools)
    env = {**os.environ, "PATH": path, "ACDE_PACKAGE_CACHE": str(stage / "cache"),
           "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
    for key in ["ACDEV_RUNTIME", "ACDEV_SDK", "ACDEV_HOST_RUNTIME", "npm_config_user_agent"]:
        env.pop(key, None)
    project = stage / "work"
    project.mkdir()

    def invoke(*args, code=0, extra=None, cwd=project):
        result = subprocess.run([str(cli), *args], env={**env, **(extra or {})}, cwd=cwd,
                                text=True, capture_output=True, stdin=subprocess.DEVNULL)
        assert result.returncode == code, (args, result)
        return result

    def new(*args, **kwargs):
        return invoke("new", *args, **kwargs)

    def read(path):
        return json.loads(path.read_text(encoding="utf-8"))

    assert invoke("--version").stdout.startswith("acdev ")
    assert invoke("runtime", "--version").stdout.startswith("acde ")
    assert "acdev build" in invoke("help", "build").stdout
    assert "not implemented" in invoke("dev", code=1).stderr
    assert "not implemented" in new("unsupported", "--template=react", code=1).stderr
    assert not (project / "unsupported").exists()
    assert new("--help").stdout == invoke("help", "new").stdout
    assert "new: a directory" in new(code=1).stderr
    for args in [["bad", "--template=angular"], ["bad", "--id=../x"], ["bad", "--template=desktop", "--backend"],
                 ["bad", "--pm=nope"], ["bad", "--bogus"], ["bad", "--label"], ["bad", "other"]]:
        new(*args, code=1)
        assert not (project / "bad").exists()

    for name in ["应用", "x" * 70]:
        new(name, "--yes", "--no-install", "--id", "valid-id")
        assert read(project / name / "package.json")["name"] == "valid-id"

    for name, template in [("My first", "html"), ("desk", "desktop")]:
        dest = project / name
        dest.mkdir()
        (dest / ".git").mkdir()
        keep = dest / ".git/keep"
        keep.write_text("mine")
        label = '用户 "A" & B'
        options = ["--backend"] if template == "html" else []
        new(name, "--yes", "--git", "--template", template, "--label", label, *options, extra={"npm_config_user_agent": "bun/1.4.4"})
        assert keep.read_text() == "mine"
        pkg = read(dest / "package.json")
        mode = "app" if template == "html" else "desktop"
        assert pkg["scripts"] == {"build": "acdev build", "check": "acdev check",
                                  "dev": f"acdev build && acdev runtime {mode} ./.acde"}
        assert "packageManager" not in pkg
        assert pkg["devDependencies"] == {"@acde/api": "file:./.acde-sdk"}
        assert (dest / "server.ts").exists() == bool(options)
        assert (dest / "acde.config.schema.json").read_bytes() == (npm / "templates/config.schema.json").read_bytes()
        assert json.dumps(label, ensure_ascii=False) in (dest / "acde.config.jsonc").read_text()
        assert '用户 "A" &amp; B' in (dest / "index.html").read_text()
        lock = read(dest / "acde.lock")
        loc = lock["dependencies"]["@acde/api"]
        store = dest / ".acde-pm"
        graph = store / "graphs" / (store / "current").read_text().strip()
        assert not (dest / ".acde/current").exists()
        assert not (dest / ".acde/graphs").exists()
        assert read(graph / loc / "package.json") == read(sdk / "package.json")
        assert (graph / loc / "src/index.d.ts").read_bytes() == (sdk / "src/index.d.ts").read_bytes()
        before = (dest / "acde.lock").read_bytes()
        assert "not empty" in new(name, code=1).stderr
        assert (dest / "acde.lock").read_bytes() == before

    static = project / "static"
    new("static", "--yes")
    invoke("check", cwd=static, extra={"ACDEV_BUNDLER": "bun"})
    invoke("build", cwd=static)
    output = static / ".acde/web/index.html"
    original = output.read_bytes()
    assert original == (static / "index.html").read_bytes()
    (static / "index.html").unlink()
    assert "index.html" in invoke("check", cwd=static, code=1).stderr
    invoke("build", cwd=static, code=1)
    assert output.read_bytes() == original

    script = project / "My first/check argv.mjs"
    script.write_text("acde_sys.stdout(JSON.stringify(acde_sys.argv))", encoding="utf-8")
    argv = ["two words", "", "--", "测"]
    assert json.loads(invoke("run", str(script), *argv).stdout) == argv
    script.rename(script.with_name("-h"))
    assert json.loads(invoke("run", "--", "-h", *argv, cwd=script.parent).stdout) == argv

    if not windows:
        path_only = tools / "runtime-choice"
        path_only.write_text("#!/bin/sh\nprintf 'selected from PATH\\n'\n")
        path_only.chmod(0o755)
        rejected = invoke("--version", code=1, extra={"ACDEV_RUNTIME": "runtime-choice"})
        assert not rejected.stdout and "could not start acde" in rejected.stderr
        (project / "runtime-choice").symlink_to(runtime)
        assert invoke("--version", extra={"ACDEV_RUNTIME": "runtime-choice"}).stdout.startswith("acdev ")

    empty = project / "here"
    empty.mkdir()
    new(".", "--pm=yarn", "--no-install", "--install", "--id=my-id", cwd=empty)
    assert read(empty / "package.json")["devDependencies"]["vite"] == "^8"
    assert read(empty / "package.json")["name"] == "my-id"
    assert (empty / ".yarnrc.yml").is_file()
    assert not (empty / "acde.lock").exists()
    if not windows:
        new("git-app", "--git", extra={
            "GIT_AUTHOR_NAME": "Example", "GIT_AUTHOR_EMAIL": "example@invalid",
            "GIT_COMMITTER_NAME": "Example", "GIT_COMMITTER_EMAIL": "example@invalid"})
        git = project / "git-app"
        assert subprocess.check_output(["git", "log", "-1", "--format=%s"], cwd=git).strip() == b"Initial commit (acdev new)"
        tracked = subprocess.check_output(["git", "ls-files"], cwd=git, text=True).splitlines()
        assert "acde.lock" in tracked and ".acde-sdk/package.json" in tracked
        assert not any(path.startswith(".acde-pm/") for path in tracked)
        subprocess.run(["git", "check-ignore", "-q", ".acde-pm/current"], cwd=git, check=True)
        broken = new("recoverable", "--pm=npm", code=1)
        assert "acdev pm lock failed" in broken.stderr
        assert (project / "recoverable/package.json").is_file()
    new("unfinished", extra={"ACDEV_SDK": str(stage / "missing")}, code=1)
    assert not (project / "unfinished").exists()


if __name__ == "__main__":
    with TemporaryDirectory(prefix="acdev-new-") as tmp:
        check(Path(tmp).resolve(), Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).resolve(strict=True))
    print("native new launcher checks passed")
