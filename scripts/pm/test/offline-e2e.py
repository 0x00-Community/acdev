#!/usr/bin/env python3
"""Run with python3 scripts/pm/test/offline-e2e.py /absolute/path/to/acde."""

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tarfile
import tempfile
from threading import Barrier
import unittest


REGISTRY = "https://registry.npmjs.org"
VERSION = "1.0.0"


def write_json(path, value):
    path.write_text(json.dumps(value), encoding="utf-8")


def fixture_curl(args):
    # Both the Rust resolver and the embedded installer use curl. Serve only
    # files in this test's registry, even when an unexpected URL is requested.
    registry = Path(os.environ["PM_FIXTURES"])
    if os.environ.get("PM_OFFLINE"):
        (registry / "unexpected-request").touch()
        sys.exit("curl invoked during offline installation")
    url = args[-1]
    expected = os.environ.get("PM_REGISTRY", REGISTRY)
    if not url.startswith(expected + "/"):
        sys.exit("unexpected fixture URL " + url)
    if any("authorization" in arg.lower() or "fixture-token" in arg for arg in args):
        (registry / "unexpected-request").touch()
        sys.exit("fixture observed credentials")
    with (registry / "requests").open("a") as output:
        output.write(url + "\n")
    resource = url[len(expected) + 1:]
    if "--output" in args:
        archive = registry / resource.split("/")[-1]
        Path(args[args.index("--output") + 1]).write_bytes(archive.read_bytes())
    else:
        sys.stdout.write((registry / resource).read_text() + "\n200")


class PackageManager(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.registry = self.root / "registry"
        self.registry.mkdir()
        self.project = self.root / "project"
        self.project.mkdir()
        self.lock = self.project / "acde.lock"
        self.active = self.project / ".acde-pm/current"
        tools = self.root / "bin"
        tools.mkdir()
        self.home = self.root / "home"
        self.home.mkdir()
        curl = tools / "curl"
        command = [sys.executable, str(Path(__file__).resolve()), "--fixture-curl"]
        curl.write_text("#!/bin/sh\nexec " + " ".join(map(shlex.quote, command)) + ' "$@"\n')
        curl.chmod(0o755)
        self.env = dict(os.environ, PATH=str(tools) + os.pathsep + os.environ["PATH"], HOME=str(self.home), USERPROFILE=str(self.home),
                        ACDE_PACKAGE_CACHE=str(self.root / "cache"), PM_FIXTURES=str(self.registry))
        for name in ["PM_OFFLINE", "PM_REGISTRY", "npm_config_registry", "NPM_CONFIG_REGISTRY", "npm_config_userconfig", "NPM_CONFIG_USERCONFIG"]:
            self.env.pop(name, None)

    def package(self, name, source, version=VERSION, **fields):
        manifest = dict(name=name, version=version, type="module", main="./index.mjs", **fields)
        archive = self.registry / f"{name}-{version}.tgz"
        with tarfile.open(archive, "w:gz") as tar:
            for filename, contents in [("package.json", json.dumps(manifest)), ("index.mjs", source)]:
                data = contents.encode()
                entry = tarfile.TarInfo("package/" + filename)
                entry.size = len(data)
                tar.addfile(entry, io.BytesIO(data))
        data = archive.read_bytes()
        integrity = "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()
        metadata = self.registry / name
        package = json.loads(metadata.read_text()) if metadata.exists() else {
            "name": name, "versions": {}, "dist-tags": {}}
        package["versions"][version] = dict(manifest, dist={
            "tarball": f"{REGISTRY}/{name}/-/{archive.name}", "integrity": integrity,
            "shasum": hashlib.sha1(data).hexdigest()})
        package["dist-tags"]["latest"] = version
        write_json(metadata, package)
        return integrity

    def cli(self, *args, offline=False, success=True):
        env = dict(self.env)
        if offline:
            env["PM_OFFLINE"] = "1"
        result = subprocess.run([BINARY, *args], cwd=self.project, env=env, text=True,
                                capture_output=True, timeout=120)
        self.assertEqual(result.returncode == 0, success,
                         f"{args} exited {result.returncode}\n{result.stdout}\n{result.stderr}")
        self.assertFalse((self.registry / "unexpected-request").exists(), "offline operation called curl")
        return result

    def resolve(self, **deps):
        write_json(self.project / "package.json", {"name": "fixture", "version": VERSION, "dependencies": deps})
        self.cli("pm", "lock", ".")
        lock = json.loads(self.lock.read_text())
        self.assertEqual(lock["version"], 2)
        return lock

    def install(self, *args, success=True):
        return self.cli("pm", "install", ".", "--offline", *args, offline=True, success=success)

    def output(self, imports, expression, expected):
        entry = self.project / "check.mjs"
        entry.write_text(f"{imports}\nacde_sys.stdout(JSON.stringify({expression}) + '\\n')\n")
        result = self.cli("run", str(entry), offline=True)
        self.assertEqual(result.stdout.strip(), json.dumps(expected, separators=(",", ":")), result.stderr)

    def two_versions(self):
        for version in (VERSION, "2.0.0"):
            self.package("shared", f"export default '{version}'", version)

    def test_invalid_target_does_not_create_a_lock(self):
        write_json(self.project / "package.json", {"name": "fixture", "version": VERSION})
        for value in ["--offline", "linux-amd64", "arm64", ""]:
            failure = self.cli("pm", "install", "--target", value, offline=True, success=False)
            self.assertEqual(failure.returncode, 2)
            self.assertFalse(self.lock.exists())
            self.assertFalse(self.active.exists())

    def test_registry_settings_and_frozen_downloads(self):
        self.package("mirror-test", "export default 'mirror-ok'")
        npmrc = self.home / ".npmrc"
        account = "https://user-registry.example/npm"
        project = "https://project-registry.example"
        environment = "https://env-registry.example"
        explicit = "https://cli-registry.example/path"
        write_json(self.project / "package.json", {"name": "fixture", "version": VERSION, "dependencies": {"mirror-test": VERSION}})
        self.cli("pm", "lock")
        self.assertEqual(json.loads(self.lock.read_text())["registry"], REGISTRY)

        npmrc.write_text(f'; user settings\nregistry = "{account}/"\n//user-registry.example/:_authToken=fixture-token\n')
        self.env["PM_REGISTRY"] = account
        self.cli("pm", "install")
        self.assertEqual(json.loads(self.lock.read_text())["registry"], account)
        self.assertIn(f"{account}/mirror-test/-/mirror-test-{VERSION}.tgz", (self.registry / "requests").read_text())

        (self.project / ".npmrc").write_text(f"registry={project}/\n")
        self.env["PM_REGISTRY"] = project
        self.cli("pm", "lock")
        self.assertEqual(json.loads(self.lock.read_text())["registry"], project)
        self.env.update(PM_REGISTRY=environment, npm_config_registry=environment)
        self.cli("pm", "lock")
        self.assertEqual(json.loads(self.lock.read_text())["registry"], environment)
        self.env["PM_REGISTRY"] = explicit
        self.cli("pm", "lock", f"--registry={explicit}/")
        frozen = self.lock.read_bytes()
        self.assertEqual(json.loads(frozen)["registry"], explicit)
        bad = self.cli("pm", "install", "--frozen-lockfile", "--registry", project, success=False)
        self.assertIn("differs from acde.lock", bad.stderr)
        self.env["ACDE_PACKAGE_CACHE"] = str(self.root / "frozen-cache")
        self.cli("pm", "fetch", "--frozen-lockfile")
        self.assertEqual(self.lock.read_bytes(), frozen)
        self.assertIn(f"{explicit}/mirror-test/-/mirror-test-{VERSION}.tgz", (self.registry / "requests").read_text())
        self.cli("pm", "install", "--offline", "--frozen-lockfile", offline=True)
        self.output('import value from "mirror-test";', "value", "mirror-ok")
        bad = self.cli("pm", "lock", "--registry", "https://fixture-token@external.example", success=False)
        self.assertNotIn("fixture-token", bad.stderr)

    def test_importer_selects_version(self):
        self.two_versions()
        for parent, version in [("left", VERSION), ("right", "2.0.0")]:
            self.package(parent, "export { default } from 'shared'", dependencies={"shared": version})
        self.resolve(left=VERSION, right=VERSION)
        self.cli("pm", "fetch")
        self.install()
        self.output("import l from 'left'; import r from 'right'", "[l,r]", [VERSION, "2.0.0"])

    def test_peer_contexts_share_archive(self):
        self.two_versions()
        integrity = self.package("plugin", "export { default } from 'shared'", peerDependencies={"shared": "*"})
        for parent, version in [("left", VERSION), ("right", "2.0.0")]:
            self.package(parent, "export { default } from 'plugin'", dependencies={"shared": version, "plugin": VERSION})
        lock = self.resolve(left=VERSION, right=VERSION)
        plugins = [p for p in lock["packages"].values() if p["name"] == "plugin"]
        self.assertEqual([p["integrity"] for p in plugins], [integrity, integrity])
        self.assertEqual(len({p["dependencies"]["shared"] for p in plugins}), 2)
        self.cli("pm", "fetch")
        self.install()
        self.output("import l from 'left'; import r from 'right'", "[l,r]", [VERSION, "2.0.0"])

    def test_failed_switch_preserves_running_graph(self):
        self.two_versions()
        self.resolve(shared=VERSION)
        self.cli("pm", "fetch")
        self.install()
        old = self.active.read_bytes()
        self.resolve(shared="2.0.0")
        failure = self.install(success=False)
        self.assertIn("shared@2.0.0", failure.stderr)
        self.assertEqual(self.active.read_bytes(), old)
        self.output("import value from 'shared'", "value", VERSION)
        self.cli("pm", "fetch")
        # Fail the copy into the new graph after writing a partial package.
        # All copy strategies must fail, including the hardlink fallback.
        copy = self.root / "bin/cp"
        copy.write_text('#!/bin/sh\nfor dest do :; done\nmkdir -p "$dest"\n'
                        'touch "$dest/partial" "$PM_FIXTURES/copy-failed"\nexit 1\n')
        copy.chmod(0o755)
        self.install(success=False)
        self.assertTrue((self.registry / "copy-failed").is_file())
        self.assertEqual(self.active.read_bytes(), old)
        graphs = self.active.parent / "graphs"
        self.assertEqual([p.name for p in graphs.iterdir()], [old.decode().strip()])
        self.output("import value from 'shared'", "value", VERSION)
        copy.unlink()
        self.install()
        self.assertNotEqual(self.active.read_bytes(), old)
        self.output("import value from 'shared'", "value", "2.0.0")

    def test_concurrent_install(self):
        self.package("leaf", "export default 'complete'")
        self.package("parent", "export { default } from 'leaf'", dependencies={"leaf": VERSION})
        self.resolve(parent=VERSION)
        self.cli("pm", "fetch")
        self.assertFalse(self.active.exists())
        start = Barrier(4)

        def install_concurrently():
            start.wait(timeout=15)
            self.install()

        with ThreadPoolExecutor(max_workers=start.parties) as pool:
            jobs = [pool.submit(install_concurrently) for _ in range(start.parties)]
            for job in jobs:
                job.result()
        self.output("import value from 'parent'", "value", "complete")
        graphs = self.active.parent / "graphs"
        self.assertEqual([p.name for p in graphs.iterdir()], [self.active.read_text().strip()])
        self.assertFalse(list(self.active.parent.glob(".current-*")))

    def test_optional_platform_filter(self):
        self.package("arm", "export default 'arm'", os=["linux"], cpu=["arm64"])
        self.package("intel", "export default 'intel'", os=["linux"], cpu=["x64"])
        self.package("mac", "export default 'mac'", os=["darwin"], cpu=["arm64"])
        self.package("parent", "export { default } from 'arm'",
                     optionalDependencies=dict(arm=VERSION, intel=VERSION, mac=VERSION))
        lock = self.resolve(parent=VERSION)
        self.assertEqual({p["name"] for p in lock["packages"].values()}, {"parent", "arm", "intel", "mac"})
        for excluded in ["intel", "mac"]:
            (self.registry / f"{excluded}-{VERSION}.tgz").unlink()
        target = ("--target", "linux-arm64")
        self.cli("pm", "fetch", ".", *target)
        self.install(*target)
        self.output("import value from 'parent'", "value", "arm")
        graph = self.active.parent / "graphs" / self.active.read_text().strip()
        selected = json.loads((graph / "graph.json").read_text())["packages"]
        self.assertEqual({p["name"] for p in selected.values()}, {"parent", "arm"})
        parent = next(p for p in selected.values() if p["name"] == "parent")
        self.assertEqual(set(parent["dependencies"]), {"arm"})

    def test_v1_lock(self):
        integrity = self.package("legacy", "export default 'v1'")
        write_json(self.lock, {"version": 1, "registry": REGISTRY, "packages": {
            "legacy": {"version": VERSION, "integrity": integrity}}})
        self.cli("pm", "fetch")
        self.install()
        self.install()
        self.output("import value from 'legacy'", "value", "v1")


if __name__ == "__main__":
    if sys.argv[1:2] == ["--fixture-curl"]:
        fixture_curl(sys.argv[2:])
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("acde", type=Path, help="native acde runtime executable under test")
        args = parser.parse_args()
        BINARY = args.acde.resolve()
        if not BINARY.is_file() or not os.access(BINARY, os.X_OK):
            parser.error(f"not an executable file: {BINARY}")
        unittest.main(argv=[sys.argv[0]], verbosity=2)
