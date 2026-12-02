"""Validate and build static projects, including inputs shared with the 1.x suite."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"


class Build(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="acdev build ")
        self.addCleanup(temp.cleanup)
        self.project = Path(temp.name)
        (self.project / "index.html").write_text("<!doctype html><title>Fixture</title>")

    def config(self, **keys):
        config = {"type": "app", "id": "demo", **keys}
        (self.project / "acde.config.jsonc").write_text(json.dumps(config))

    def cli(self, *args, success=True):
        proc = subprocess.run([ACDE, "cli", *args], cwd=self.project, text=True, capture_output=True)
        self.assertEqual(proc.returncode == 0, success, (args, proc.stdout, proc.stderr))
        return proc

    def test_manifest_limits_and_capabilities(self):
        self.config(id="a" * 48)
        self.cli("check")
        self.config(id="a" * 49)
        self.assertIn("48", self.cli("check", success=False).stderr)
        self.config(capabilities={"fs": {"roots": ["/srv"]}, "bogus": True, "windows": True})
        error = self.cli("check", success=False).stderr
        for reason in ["not a shared place", '"bogus"', "shell module"]:
            self.assertIn(reason, error)
        self.config(capabilities={"fs": {"roots": ["documents"]}}, requests=["edit"], schemes=["web+demo"])
        self.cli("check", "--platform", "linux")
        self.config(services=["fs"])
        self.assertIn("reserved", self.cli("check", success=False).stderr)

    def test_static_package_and_prebuilt_output(self):
        fixtures = FIXTURES / "app"
        shutil.copytree(fixtures / "public", self.project / "public")
        (self.project / "src").mkdir()
        shutil.copyfile(fixtures / "src/logo.svg", self.project / "src/logo.svg")
        self.config(icon="src/logo.svg", optional=["camera"], schemes=["web+demo"], requests=["edit"])
        self.cli("build", "--out", "output dir")
        out = self.project / "output dir"
        pkg = json.loads((out / "package.json").read_text())["acde"]
        app, = pkg["apps"]
        self.assertGreater(pkg["apiLevel"], 0)
        self.assertEqual(pkg["assets"], {"/app/demo/": ["web"]})
        for key, value in {"entry": "/app/demo/index.html", "icon": "/app/demo/src/logo.svg",
                           "optional": ["camera"], "schemes": ["web+demo"], "requests": ["edit"]}.items():
            self.assertEqual(app[key], value)
        for path in ["favicon.svg", "fonts/fixture.woff2"]:
            self.assertEqual((out / "web" / path).read_bytes(), (fixtures / "public" / path).read_bytes())
        self.assertEqual((out / "web/src/logo.svg").read_bytes(), (fixtures / "src/logo.svg").read_bytes())
        self.cli("build", "--out", "src", success=False)
        self.assertTrue((self.project / "src/logo.svg").is_file())

        frontend = self.project / "built frontend"
        frontend.mkdir()
        (frontend / "index.html").write_text("prebuilt")
        self.config(framework="vite")
        self.cli("build", "--out", "output dir", success=False)
        self.cli("build", "--web-root", "built frontend", "--out", "output dir")
        self.assertEqual((out / "web/index.html").read_text(), "prebuilt")
        self.assertFalse((out / "web/src/logo.svg").exists())

    def test_desktop_and_handwritten_package(self):
        self.config(type="desktop", label="Desktop")
        self.cli("check")
        self.cli("build")
        output = self.project / ".acde"
        desktop, = json.loads((output / "package.json").read_text())["acde"]["desktops"]
        self.assertEqual(desktop["entry"], "desktop/index.html")
        self.assertTrue((output / desktop["entry"]).is_file())
        package = self.project / "handwritten"
        shutil.copytree(FIXTURES / "host/lockdesk", package)
        self.cli("check", str(package))
        manifest = json.loads((package / "package.json").read_text())
        del manifest["acde"]["apiLevel"]
        (package / "package.json").write_text(json.dumps(manifest))
        self.assertIn("apiLevel", self.cli("check", str(package), success=False).stderr)

    def test_addon_abi_validation(self):
        self.config(backend={"entry": "server.js"})
        (self.project / "server.js").write_text("")
        (self.project / "package.json").write_text('{"dependencies":{"native":"1"}}')
        addon = self.project / "node_modules/native"
        addon.mkdir(parents=True)
        (addon / "package.json").write_text('{"name":"native","version":"1.0.0"}')
        binary = addon / "native.node"
        shutil.copyfile(FIXTURES / "addons/linux-x64-napi.node", binary)
        self.cli("check")
        shutil.copyfile(FIXTURES / "addons/linux-x64-legacy.node", binary)
        self.assertIn("V8 ABI", self.cli("check", success=False).stderr)


if __name__ == "__main__":
    ACDE = Path(sys.argv.pop(1)).resolve(strict=True)
    unittest.main()
