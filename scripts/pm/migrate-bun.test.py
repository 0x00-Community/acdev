"""Check the delivered graph against Bun's node_modules layout."""
import json
from pathlib import Path
import runpy
import unittest

migration = runpy.run_path(str(Path(__file__).with_name("migrate-bun.py")))
npm = migration["ROOT"] / "npm"


class MigrationTest(unittest.TestCase):
    def test_repository_lock(self):
        bun = migration["read_bun"](npm / "bun.lock")
        lock = json.loads((npm / "acde.lock").read_text())
        packages = lock["packages"]
        layout = {}
        # Expand Bun paths into physical node_modules locations independently.
        for i, key in enumerate(sorted(bun["packages"])):
            location = Path(".")
            parts = iter(key.split("/"))
            for part in parts:
                alias = part + "/" + next(parts) if part.startswith("@") else part
                location = location / "node_modules" / alias
            layout[location] = (f"p{i}", bun["packages"][key])
        self.assertEqual(set(packages), {id_ for id_, _ in layout.values()})
        root = bun["workspaces"][""]
        specifiers = {**root.get("devDependencies", {}), **root.get("dependencies", {}), **root.get("optionalDependencies", {})}
        self.assertEqual(lock["specifiers"], specifiers)
        aliases = set(specifiers)
        self.assertEqual(lock["dependencies"], {a: layout[Path("node_modules", a)][0] for a in aliases})

        for location, (id_, row) in layout.items():
            pin = packages[id_]
            if "local" in pin:
                self.assertEqual(pin, {"name": "@acde/api", "local": root["dependencies"]["@acde/api"][5:],
                                       "version": migration["sdk_manifest"]()["version"], "dependencies": {}})
                self.assertEqual(row[0], pin["name"] + "@file:" + pin["local"])
                continue
            self.assertEqual((pin["name"] + "@" + pin["version"], pin["integrity"]), (row[0], row[3]))
            meta = row[2]
            for field in ("os", "cpu", "libc"):
                expected = meta.get(field, [])
                self.assertEqual(pin[field], [expected] if isinstance(expected, str) else expected)
            expected = {}
            optional = set(meta.get("optionalPeers", [])) | set(meta.get("optionalDependencies", {}))
            for field in ("dependencies", "optionalDependencies", "peerDependencies"):
                for alias in meta.get(field, {}):
                    for base in (location, *location.parents):
                        candidate = base / "node_modules" / alias
                        if candidate in layout:
                            expected[alias] = layout[candidate][0]
                            break
                    else:
                        self.assertIn(alias, meta.get("optionalPeers", []))
            self.assertEqual(pin["dependencies"], expected, location)
            self.assertEqual(set(pin["optional"]), optional.intersection(expected))

    def test_aliased_peers_with_identical_archives(self):
        def record(spec, **meta):
            return [spec, "", meta, "sha512-" + "A" * 86 + "=="]

        roots = {"left": "1", "right": "1"}
        records = {}
        for i, parent in enumerate(roots, 1):
            records[parent] = record(f"{parent}@1.0.0", dependencies={"plugin-alias": "npm:plugin@1"})
            records[parent + "/plugin-alias"] = record("plugin@1.0.0", peerDependencies={"@org/core": "*"})
            records[parent + "/@org/core"] = record(f"@org/core@{i}.0.0")
        workspace = {"devDependencies": {"left": "~0.9"}, "dependencies": roots,
                     "optionalDependencies": {"right": "^1.0.0"}}
        graph = migration["convert"]({"lockfileVersion": 2, "workspaces": {"": workspace},
                                      "packages": records}, workspace, {})
        self.assertEqual(graph["specifiers"], {"left": "1", "right": "^1.0.0"})
        plugins = []
        pins = graph["packages"]
        for i, parent in enumerate(roots, 1):
            alias = pins[graph["dependencies"][parent]]["dependencies"]["plugin-alias"]
            plugins.append(alias)
            self.assertEqual(pins[alias]["name"], "plugin")
            core = pins[alias]["dependencies"]["@org/core"]
            self.assertEqual(pins[core]["version"], f"{i}.0.0")
        self.assertNotEqual(*plugins)


if __name__ == "__main__":
    unittest.main()
