"""Exercise the installed launcher. Run with python3 native-sdk.py <libexec/acde>."""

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
    npm = Path(__file__).resolve().parents[2]
    install = stage / "installation with spaces"
    root = install / "versions" / "1.0.0"
    (root / "bin").mkdir(parents=True)
    (root / "libexec").mkdir()
    (root / "lib/acdev").mkdir(parents=True)
    sdk = root / "lib/acde-api"
    package(sdk, version="1.0.0")
    exe = root / "libexec" / ("acde.exe" if windows else "acde")
    shutil.copy2(binary, exe)
    launcher = root / "bin" / ("acdev.cmd" if windows else "acdev")
    shutil.copy2(npm / "bin" / ("acdev.cmd" if windows else "acdev.sh"), launcher)
    launcher.chmod(0o755)
    if not windows:
        (install / "current").symlink_to(root, target_is_directory=True)
        entry = stage / "acdev"
        entry.symlink_to(install / "current/bin/acdev")
    else:
        entry = launcher
    tools = stage / "tools"
    tools.mkdir()
    for command in ([] if windows else ["dirname", "readlink"]):
        (tools / command).symlink_to(shutil.which(command))
    env = {**os.environ, "PATH": str(tools), "ACDEV_INSTALL": str(install)}
    for key in ["ACDEV_RUNTIME", "ACDEV_SDK", "ACDEV_HOST_RUNTIME", "npm_config_user_agent"]:
        env.pop(key, None)
    project = stage / "my app"
    project.mkdir()

    def run(*args, code=0):
        result = subprocess.run([str(entry), *args], cwd=project, env=env,
                                text=True, capture_output=True, check=False)
        assert result.returncode == code, (args, result)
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
    assert "not implemented" in run("sdk", "update", code=1)
    assert "Usage: acdev sdk" in run("sdk", "--help")
    assert "not a subcommand or a directory" in run("sdk", "--", "update", code=1)


if __name__ == "__main__":
    with TemporaryDirectory(prefix="acdev-sdk-") as temp:
        exercise(Path(temp).resolve(), Path(sys.argv[1]).resolve(strict=True))
    print("native SDK launcher checks passed")
