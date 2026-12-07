"""Exercise the installed launcher. Run with python3 native-sdk.py <bin/acde>."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory


def package(directory, **fields):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "package.json").write_text(json.dumps(fields), encoding="utf-8")


def exercise(stage, binary):
    windows = os.name == "nt"
    install = stage / "installation with spaces"
    root = install / "versions" / "1.0.0"
    (root / "bin").mkdir(parents=True)
    (root / "lib/acdev").mkdir(parents=True)
    sdk = root / "lib/acde-api"
    package(sdk, version="1.0.0")
    exe = root / "bin" / ("acde.exe" if windows else "acde")
    shutil.copy2(binary, exe)
    launcher = root / "bin" / ("acdev.exe" if windows else "acdev")
    shutil.copy2(binary.with_name(launcher.name), launcher)
    launcher.chmod(0o755)
    if not windows:
        (install / "current").symlink_to(root, target_is_directory=True)
        entry = stage / "acdev"
        entry.symlink_to(install / "current/bin/acdev")
    else:
        entry = launcher
    tools = stage / "tools"
    tools.mkdir()
    for command in ([] if windows else ["dirname", "readlink", "uname", "cp"]):
        (tools / command).symlink_to(shutil.which(command))
    path = str(Path(os.environ["SystemRoot"]) / "System32") if windows else str(tools)
    env = {**os.environ, "PATH": path, "ACDEV_INSTALL": str(install), "HOME": str(stage),
           "USERPROFILE": str(stage), "ACDE_PACKAGE_CACHE": str(stage / "cache")}
    for key in ["ACDEV_RUNTIME", "ACDEV_SDK", "ACDEV_HOST_RUNTIME", "npm_config_user_agent",
                "npm_config_registry", "NPM_CONFIG_REGISTRY", "npm_config_userconfig", "NPM_CONFIG_USERCONFIG"]:
        env.pop(key, None)
    project = stage / "my app"
    project.mkdir()

    def run(*args, code=0, extra=None):
        result = subprocess.run([str(entry), *args], cwd=project, env={**env, **(extra or {})},
                                text=True, capture_output=True, check=False)
        assert result.returncode == code, (args, result)
        if code != 0 or args[:2] != ("sdk", "update"):
            assert not (result.stderr if code == 0 else result.stdout), result
        return result.stderr if code else result.stdout

    package(project)
    paired = sdk if windows else install / "current/lib/acde-api"
    assert run("sdk").splitlines() == [
        "project: none",
        f"this acdev: 1.0.0 ({paired}, copied into the project as file:./.acde-sdk)",
        "run acdev sdk update to add it",
    ]
    spec = "file:./.acde-sdk"
    package(project, devDependencies={"@acde/api": spec}, dependencies={"@acde/api": "ignored"})
    assert "project: unknown version" in run("sdk", str(project))
    package(project / ".acde-sdk", version="1.0.0")
    assert run("sdk").splitlines()[-1] == "up to date"
    package(stage / "node_modules/@acde/api", version="0.8.1")
    (stage / "pnpm-lock.yaml").touch()
    assert run("sdk").endswith("but 0.8.1 is installed: run acdev pm install\n")
    package(project / ".acde-sdk", version="0.7.0")
    assert "but this acdev pairs with 1.0.0" in run("sdk")
    package(project, dependencies={"@acde/api": "https://example.org/acde-api-0.7.0-beta.2.tar.gz"})
    assert run("sdk").startswith("project: 0.7.0-beta.2 (")
    package(project, dependencies={"@acde/api": f"file:{sdk}"})
    assert "a path on this machine only" in run("sdk")
    assert "not a subcommand or a directory" in run("sdk", "missing", code=1)
    assert "no package.json" in run("sdk", str(tools), code=1)
    (project / "package.json").write_text("{")
    assert "package.json" in run("sdk", code=1)
    assert "sdk update:" in run("sdk", "update", code=1)
    assert "Usage: acdev sdk" in run("sdk", "--help")
    assert "--no-install" in run("sdk", "update", "--help")
    assert "not a subcommand or a directory" in run("sdk", "--", "update", code=1)

    project_manifest = project / "package.json"
    local = project / ".acde-sdk"
    project_lock = project / "acde.lock"
    package(project, name="my-app", dependencies={"@acde/api": "0.7.0"}, optionalDependencies={"@acde/api": "0.8.0"}, flags={"keep": True})
    package(sdk, name="@acde/api", version="1.0.0", files=["index.d.ts"])
    (sdk / "index.d.ts").write_text("export declare const exact: 1;")
    assert "run acdev pm lock" in run("sdk", "update", "--no-install")
    updated = json.loads(project_manifest.read_text())
    assert updated["dependencies"] == {"@acde/api": spec}
    assert updated["optionalDependencies"] == {}
    assert updated["flags"] == {"keep": True}
    assert (local / "index.d.ts").read_bytes() == (sdk / "index.d.ts").read_bytes()
    assert not project_lock.exists()

    run("sdk", "update", str(project))
    old_lock = project_lock.read_bytes()
    graph = project / ".acde-pm"
    current = graph / "current"
    old_current = current.read_bytes()
    package(sdk, name="@acde/api", version="1.1.0", files=["index.d.ts"])
    (sdk / "index.d.ts").write_text("export declare const exact: 2;")
    previous = b'{"name":"my-app","devDependencies":{"@acde/api":"0.7.0"}}\n'
    project_manifest.write_bytes(previous)
    failed = run("sdk", "update", code=1, extra={"npm_config_registry": "not-a-url"})
    assert "restored the previous project files" in failed
    assert project_manifest.read_bytes() == previous
    assert project_lock.read_bytes() == old_lock
    assert current.read_bytes() == old_current
    assert json.loads((local / "package.json").read_text())["version"] == "1.0.0"

    graphs = graph / "graphs"
    archived = graph / "saved-graphs"
    graphs.rename(archived)
    graphs.write_text("fixture prevents writing a new graph")
    try:
        failed = run("sdk", "update", code=1)
        assert "dependency installation failed" in failed and "restored the previous project files" in failed
        assert project_manifest.read_bytes() == previous
        assert project_lock.read_bytes() == old_lock
        assert current.read_bytes() == old_current
        assert json.loads((local / "package.json").read_text())["version"] == "1.0.0"
    finally:
        graphs.unlink()
        archived.rename(graphs)

    assert "is 1.1.0" in run("sdk", "update")
    assert json.loads(project_manifest.read_text())["devDependencies"] == {"@acde/api": spec}
    assert project_lock.read_bytes() != old_lock
    assert current.read_bytes() != old_current
    assert (local / "index.d.ts").read_bytes() == (sdk / "index.d.ts").read_bytes()
    assert not list(graph.glob("sdk-update-*"))


if __name__ == "__main__":
    with TemporaryDirectory(prefix="acdev-sdk-") as temp:
        exercise(Path(temp).resolve(), Path(sys.argv[1]).resolve(strict=True))
    print("native SDK launcher checks passed")
