"""Validate and build static projects, including inputs shared with the 1.x suite."""
import json
import os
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
        missing = self.cli("build", "--out", "--web-root", success=False)
        self.assertIn("--out needs a directory", missing.stderr)
        self.assertFalse((self.project / "--web-root").exists())
        self.assertTrue((self.project / "src/logo.svg").is_file())

        frontend = self.project / "built frontend"
        frontend.mkdir()
        (frontend / "index.html").write_text("prebuilt")
        self.config(framework="vite")
        self.cli("build", "--out", "output dir", success=False)
        self.cli("build", "--web-root", "built frontend", "--out", "output dir")
        self.assertEqual((out / "web/index.html").read_text(), "prebuilt")
        self.assertFalse((out / "web/src/logo.svg").exists())

    def test_fallback_document_is_a_built_html_page(self):
        (self.project / "public").mkdir()
        (self.project / "public/404.html").write_text("<!doctype html><title>Not found</title>")
        self.config(fallback="404.html")
        self.cli("build", "--out", "out")
        app, = json.loads((self.project / "out/package.json").read_text())["acde"]["apps"]
        self.assertEqual(app["fallback"], "/app/demo/404.html")
        for bad in ["gone.html", "public/404.html", "src/app.js"]:
            with self.subTest(fallback=bad):
                self.config(fallback=bad)
                self.assertIn("fallback", self.cli("build", "--out", "out", success=False).stderr)
        self.config()
        self.cli("build", "--out", "out")
        app, = json.loads((self.project / "out/package.json").read_text())["acde"]["apps"]
        self.assertNotIn("fallback", app)

    def test_desktop_and_handwritten_package(self):
        self.config(type="desktop", label="Desktop")
        self.cli("check")
        self.cli("build")
        output = self.project / ".acde"
        manifest = json.loads((output / "package.json").read_text())["acde"]
        desktop, = manifest["desktops"]
        self.assertEqual(desktop["entry"], "desktop/index.html")
        self.assertEqual(manifest["assets"]["/"], ["desktop"])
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

    def test_known_addons_get_advice_that_builds(self):
        self.config(backend={"entry": "server.js"})
        (self.project / "server.js").write_text("")
        names = ["better-sqlite3", "sqlite3", "@louislam/sqlite3", "bcrypt"]
        (self.project / "package.json").write_text(json.dumps({"dependencies": {name: "1" for name in names}}))
        for name in names:
            addon = self.project / "node_modules" / name
            addon.mkdir(parents=True)
            (addon / "package.json").write_text(json.dumps({"name": name, "version": "1.0.0"}))
        error = self.cli("check", success=False).stderr
        for name in names:
            self.assertIn(f"backend dependency {name} is a native addon, which acde backends cannot load", error)
        self.assertEqual(error.count("acde backends have no SQLite module yet"), 3)
        for advice in ["bun:sqlite", "node:sqlite", "bcryptjs"]:
            self.assertNotIn(advice, error)

    def test_unknown_backend_fields_are_rejected_in_sources_and_packages(self):
        (self.project / "server.mjs").write_text("export default { fetch: () => new Response('ok') }")
        backend = {"entry": "server.mjs"}
        self.config(backend=backend)
        self.cli("check")
        self.cli("build")
        out = self.project / ".acde"
        original = (out / "package.json").read_text()
        self.assertNotIn("runtime", json.loads(original)["acde"]["apps"][0]["backend"])
        for field, value in [("runtime", "acde"), ("runtime", "bun"), ("runtime", "node"), ("runtime", "deno"),
                             ("runtime", None), ("runtime", False), ("typo", "value")]:
            with self.subTest(field=field, value=value):
                diagnostic = f'unknown backend field "{field}"'
                self.config(backend={**backend, field: value})
                for command in ["check", "build"]:
                    error = self.cli(command, success=False).stderr
                    self.assertIn(diagnostic, error)
                self.assertEqual((out / "package.json").read_text(), original)
                package = json.loads(original)
                package["acde"]["apps"][0]["backend"][field] = value
                (out / "package.json").write_text(json.dumps(package))
                error = self.cli("check", str(out), success=False).stderr
                self.assertIn(diagnostic, error)
                (out / "package.json").write_text(original)

    def test_check_refuses_the_backend_files_that_build_refuses(self):
        (self.project / "server.mjs").write_text("export default { fetch: () => new Response('ok') }")
        outside = tempfile.TemporaryDirectory(prefix="acdev outside ")
        self.addCleanup(outside.cleanup)
        (Path(outside.name) / "data.txt").write_text("outside\n")
        files = self.project / "files"

        def link(path, target):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.symlink_to(target)

        cases = [
            ("plain directory", ["files"], lambda: None, None),
            ("dangling link", ["files"], lambda: link(files / "broken-link", "/nonexistent/target/xyz"), "files/broken-link"),
            ("link outside", ["files"], lambda: link(files / "outside", outside.name), "files/outside"),
            ("link inside", ["files"], lambda: link(files / "page.html", "../index.html"), "files/page.html"),
            ("listed link", ["files/listed"], lambda: link(files / "listed", "../index.html"), "files/listed"),
            ("linked parent", ["linked/data.txt"], lambda: link(self.project / "linked", outside.name), "linked/data.txt"),
            ("hidden entry", [".env"], lambda: (self.project / ".env").write_text("A=1\n"), '".env"'),
            ("parent entry", ["../data.txt"], lambda: None, '"../data.txt"'),
            ("skipped names", ["files"], lambda: [link(files / name, "/nonexistent/target/xyz")
                                                  for name in [".cache", "node_modules", "package.json", "trace.map"]], None),
        ]
        for name, listed, arrange, path in cases:
            with self.subTest(name):
                for extra in [files, self.project / "linked", self.project / ".env", self.project / ".acde"]:
                    if extra.is_symlink() or extra.is_file():
                        extra.unlink()
                    elif extra.exists():
                        shutil.rmtree(extra)
                files.mkdir()
                (files / "data.txt").write_text("data\n")
                arrange()
                self.config(backend={"entry": "server.mjs", "files": listed})
                check = self.cli("check", success=path is None)
                build = self.cli("build", success=path is None)
                if path is None:
                    self.assertEqual((self.project / ".acde/backend/files/data.txt").read_text(), "data\n")
                else:
                    self.assertIn(path, check.stderr)
                    self.assertIn("backend.files", check.stderr)
                    self.assertIn("acdev build:", build.stderr)

    def test_check_refuses_the_backend_ports_that_build_refuses(self):
        (self.project / "server.mjs").write_text("export default { fetch: () => new Response('ok') }")
        out = self.project / ".acde"
        for port in [1, 3000, 65535]:
            with self.subTest(port=port):
                self.config(backend={"entry": "server.mjs", "port": port})
                self.cli("check")
                self.cli("build")
                app, = json.loads((out / "package.json").read_text())["acde"]["apps"]
                self.assertEqual(app["backend"]["port"], port)
        built = (out / "package.json").read_text()
        for port in [0, -1, 65536, 99999, 3.5, "3000", None, True]:
            with self.subTest(port=port):
                self.config(backend={"entry": "server.mjs", "port": port})
                for command in ["check", "build"]:
                    error = self.cli(command, success=False).stderr
                    self.assertIn(f"backend.port {json.dumps(port)}", error)
                    self.assertIn("a port number is an integer from 1 to 65535", error)
                self.assertEqual((out / "package.json").read_text(), built)
        self.config(type="desktop", apps=[{"id": "notes", "entry": "index.html", "backend": {"entry": "server.mjs", "port": 0}}])
        self.assertIn("apps notes: backend.port 0", self.cli("check", success=False).stderr)

    def test_icon_image_is_a_file_inside_the_project(self):
        svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>'
        project = self.project / "app"
        project.mkdir()
        (project / "index.html").write_text("<!doctype html><title>Fixture</title>")
        (project / "inside.svg").write_text(svg)
        (project / "img").mkdir()
        (project / "img/inside.jpg").write_bytes(b"\xff\xd8\xff")
        (self.project / "outside.svg").write_text(svg)
        (self.project / "outside.jpg").write_bytes(b"\xff\xd8\xff")
        (self.project / "outdir").mkdir()
        (self.project / "outdir/logo.svg").write_text(svg)
        (project / "linked.svg").symlink_to("../outside.svg")
        (project / "inner-link.svg").symlink_to("inside.svg")
        (project / "assets").symlink_to("../outdir", target_is_directory=True)
        (project / ".hidden").mkdir()
        (project / ".hidden/logo.svg").write_text(svg)
        out = project / ".acde"

        def config(icon):
            (project / "acde.config.jsonc").write_text(json.dumps({"type": "app", "id": "demo", "icon": icon}))

        for icon, written in [("inside.svg", "/app/demo/inside.svg"), ("./inside.svg", "/app/demo/inside.svg"),
                              ("application-x-executable", "application-x-executable")]:
            with self.subTest(icon=icon):
                config(icon)
                self.cli("check", "app")
                self.cli("build", "app")
                app, = json.loads((out / "package.json").read_text())["acde"]["apps"]
                self.assertEqual(app["icon"], written)
        shutil.rmtree(out)
        outside = "not a path in the project"
        for icon, reason in [("../outside.svg", outside), (str(self.project / "outside.svg"), outside),
                             (".hidden/logo.svg", outside), ("linked.svg", "symbolic link"),
                             ("inner-link.svg", "symbolic link"), ("assets/logo.svg", "resolves outside the project"),
                             (str(self.project / "outside.jpg"), outside), ("../outside", outside), ("a\\b", outside),
                             ("img/inside.jpg", "an icon image is .svg or .png")]:
            with self.subTest(icon=icon):
                config(icon)
                for command in ["check", "build"]:
                    error = self.cli(command, "app", success=False).stderr
                    self.assertIn(f"icon {json.dumps(icon)}", error)
                    self.assertIn(reason, error)
                self.assertFalse(out.exists())

    def test_icon_image_with_a_web_root_is_relative_to_it(self):
        svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>'
        dist = self.project / "dist"
        dist.mkdir()
        (dist / "index.html").write_text("<!doctype html><title>Built</title>")
        (dist / "logo.svg").write_text(svg)
        (self.project / "top.svg").write_text(svg)
        self.config(icon="logo.svg")
        self.cli("check", "--web-root", "dist")
        self.cli("build", "--web-root", "dist")
        app, = json.loads((self.project / ".acde/package.json").read_text())["acde"]["apps"]
        self.assertEqual(app["icon"], "/app/demo/logo.svg")
        for icon, reason in [("top.svg", "no such file in dist (with --web-root"), ("../top.svg", "not a path in the project")]:
            with self.subTest(icon=icon):
                self.config(icon=icon)
                for command in ["check", "build"]:
                    error = self.cli(command, "--web-root", "dist", success=False).stderr
                    self.assertIn(f"icon {json.dumps(icon)}", error)
                    self.assertIn(reason, error)

    def test_heap_below_the_minimum_is_left_out_of_the_package(self):
        for kind in ["app", "desktop"]:
            for value, written in [(-50, None), (31, None), ("abc", None), (None, None), (32, 32), ("64", 64), (512, 512)]:
                with self.subTest(kind=kind, value=value):
                    self.config(type=kind, heapMb=value)
                    self.cli("build")
                    manifest = json.loads((self.project / ".acde/package.json").read_text())["acde"]
                    item, = manifest["apps" if kind == "app" else "desktops"]
                    self.assertEqual(item.get("heapMb"), written)
                    self.assertNotIn("heapMb", self.cli("check", ".acde").stderr)

    def test_schema_icon_examples_build_without_warnings(self):
        schema = json.loads((Path(__file__).resolve().parents[2] / "templates/config.schema.json").read_text())
        icon = schema["$defs"]["icon"]
        (self.project / "icon.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>')
        for example in icon["examples"]:
            with self.subTest(icon=example):
                self.config(icon=example)
                self.cli("check")
                self.cli("build")
                self.assertNotIn("warning:", self.cli("check", ".acde").stderr)
        self.assertNotIn("Dopame icon name", icon["description"])
        self.config(icon="editor")
        self.cli("build")
        self.assertIn("old Dopame icon name", self.cli("check", ".acde").stderr)

    def test_check_warns_about_icon_names_in_sources(self):
        for value, warning in [("editor", 'icon "editor" is an old Dopame icon name'),
                               ("My Icon", 'icon "My Icon" is neither a freedesktop icon name'),
                               ("accessories-calculator", None), ("", None)]:
            with self.subTest(icon=value):
                self.config(icon=value)
                error = self.cli("check").stderr
                if warning is None:
                    self.assertNotIn("warning:", error)
                    self.cli("build")
                else:
                    self.assertIn(warning, error)
        self.config(type="desktop", apps=[{"id": "notes", "label": "Notes", "entry": "index.html", "icon": "term"}])
        self.assertIn('icon "term" is an old Dopame icon name', self.cli("check").stderr)

    def test_prebuilt_frontend_with_typescript_backend_dependency_and_worker(self):
        frontend = self.project / "frontend"
        frontend.mkdir()
        (frontend / "index.html").write_text("<!doctype html><title>Frontend</title>")
        worker = frontend / "bin/linux-arm64/editor-worker"
        worker.parent.mkdir(parents=True)
        worker.write_bytes(b"fixture native worker\n")
        worker.chmod(0o751)
        source = frontend / "src"
        source.mkdir()
        (source / "server.ts").write_text('import { reply } from "./reply";\n'
                                          'export default { fetch(request: Request): Response { return reply(request) } }\n')
        (source / "reply.ts").write_text('import { message } from "@fixture/health";\n'
                                         'export const reply = (request: Request) => new Response(message + request.url);\n')
        for name in ["health", "unused"]:
            dependency = self.project / name
            dependency.mkdir()
            (dependency / "package.json").write_text(json.dumps({"name": f"@fixture/{name}", "version": "1.0.0", "type": "module", "main": "index.js"}))
            (dependency / "index.js").write_text('export const message = "acde:";\n')
        (self.project / "package.json").write_text(json.dumps({"name": "demo", "version": "1.0.0",
            "dependencies": {"@fixture/health": "file:./health"}, "devDependencies": {"@fixture/unused": "file:./unused"}}))
        self.config(backend={"entry": "frontend/src/server.ts", "files": ["frontend/bin/linux-arm64/editor-worker"]})
        (self.project / "index.html").unlink()
        self.cli("check", success=False)
        self.cli("check", "--web-root", "frontend")
        self.cli("pm", "lock")
        self.cli("build", "--web-root", "frontend")
        out = self.project / ".acde"
        package = json.loads((out / "package.json").read_text())["acde"]
        app, = package["apps"]
        self.assertEqual(app["entry"], "/app/demo/index.html")
        self.assertEqual(app["backend"], {"entry": "/app/demo/backend/frontend/src/server.mjs"})
        self.assertEqual(package["assets"], {"/app/demo/": ["web"], "/app/demo/backend/": ["backend"]})
        self.cli("check", str(out))
        installed = out / "backend/frontend/bin/linux-arm64/editor-worker"
        self.assertEqual(installed.read_bytes(), worker.read_bytes())
        if os.name != "nt":
            self.assertEqual(installed.stat().st_mode & 0o777, 0o751)
        self.assertFalse((out / "web/bin/linux-arm64/editor-worker").exists())
        self.assertFalse((out / "web/src/server.ts").exists())
        self.assertFalse((out / "web/src/reply.ts").exists())
        self.assertFalse((out / ".backend-build").exists())
        graph = out / "backend/.acde-pm"
        graph = json.loads((graph / "graphs" / (graph / "current").read_text().strip() / "graph.json").read_text())
        self.assertEqual(list(graph["dependencies"]), ["@fixture/health"])
        self.assertEqual([pkg["name"] for pkg in graph["packages"].values()], ["@fixture/health"])
        probe = out / "backend/probe.mjs"
        probe.write_text('import backend from "./frontend/src/server.mjs";\n'
                         'globalThis.Response ??= class { constructor(text) { this.text = () => text } };\n'
                         'acde_sys.stdout(await backend.fetch({ url: "/health" }).text());\n')
        result = subprocess.run([ACDE, "run", probe], cwd=out, text=True, capture_output=True, check=True)
        self.assertEqual(result.stdout, "acde:/health", result.stderr)
        self.assertNotIn("unhandled rejection", result.stderr)

        (source / "server.ts").write_text('import { info } from "acde:backend";\n'
                                         'export default { fetch() { return Response.json(info) } };\n')
        self.cli("build", "--web-root", "frontend")
        bundle = out / "backend/frontend/src/server.mjs"
        self.assertIn('from "acde:backend"', bundle.read_text())
        self.assertFalse((out / "web/src/server.ts").exists())
        self.assertFalse((out / "backend/.acde-pm").exists())

        for specifier in ["bun:sqlite", "node:fs"]:
            with self.subTest(specifier=specifier):
                (source / "server.ts").write_text(f'import "{specifier}"; export default {{fetch() {{}}}};\n')
                error = self.cli("build", "--web-root", "frontend", success=False).stderr
                self.assertIn(f"backend cannot import {specifier}", error)
                self.assertIn('from "acde:backend"', bundle.read_text())


if __name__ == "__main__":
    ACDE = Path(sys.argv.pop(1)).resolve(strict=True)
    unittest.main()
