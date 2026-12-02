"""Translate the CLI's pinned Bun tree to acde's locator graph, offline."""
import argparse
import json
from pathlib import Path
import re
import subprocess


ROOT = Path(__file__).resolve().parents[2]
SDK = "../vendor/libacde-next/acde-api"
# Skip entire JSON strings before removing trailing commas.
JSON_TOKEN = re.compile(r'"(?:\\.|[^"\\])*"|,(?=\s*[}\]])')
PACKAGE = r"(?:@[\w.-]+/)?[\w.-]+"
LOCATION = re.compile(rf"{PACKAGE}(?:/{PACKAGE})*")


def read_bun(path):
    def unique(items):
        result = dict(items)
        if len(result) != len(items):
            raise ValueError("duplicate JSON key")
        return result

    source = JSON_TOKEN.sub(lambda m: "" if m[0] == "," else m[0], path.read_text())
    return json.loads(source, object_pairs_hook=unique)


def sdk_manifest():
    path = ROOT / "npm" / SDK / "package.json"
    if path.exists():
        return json.loads(path.read_text())
    # A linked worktree can share the git objects without a submodule checkout.
    def git(*args):
        return subprocess.check_output(["git", "-C", ROOT, *args], text=True).strip()

    commit = git("rev-parse", "HEAD:vendor/libacde-next")
    common = Path(git("rev-parse", "--path-format=absolute", "--git-common-dir"))
    return json.loads(git("--git-dir", common / "modules/vendor/libacde-next",
                          "show", f"{commit}:acde-api/package.json"))


def convert(source, manifest, sdk):
    if source["lockfileVersion"] != 2 or set(source["workspaces"]) != {""}:
        raise ValueError("expected Bun v2 with one root workspace")
    workspace = source["workspaces"][""]
    roots = {}
    for field in ("devDependencies", "dependencies", "optionalDependencies"):
        if manifest.get(field, {}) != workspace.get(field, {}):
            raise ValueError(f"root {field} differs between package.json and bun.lock")
        roots.update(workspace.get(field, {}))

    records = source["packages"]
    ids = {path: f"p{i}" for i, path in enumerate(sorted(records))}
    packages = {}
    for path, row in records.items():
        if not LOCATION.fullmatch(path):
            raise ValueError(f"unsupported Bun package path: {path}")
        parents = re.findall(PACKAGE, path)
        name, version = row[0].rsplit("@", 1)
        edges = {}
        pin = {"name": name, "version": version, "dependencies": edges}
        packages[ids[path]] = pin
        if version.startswith("file:"):
            if (path != "@acde/api" or name != path or roots.get(path) != version
                    or version != "file:" + SDK or row[1:] != [{}]
                    or sdk["name"] != path or any(sdk.get(k) for k in
                        ("dependencies", "optionalDependencies", "peerDependencies"))):
                raise ValueError(f"unsupported local dependency: {path}")
            pin.update(version=sdk["version"], local=SDK)
            continue

        _, registry, meta, integrity = row
        if registry or not re.fullmatch(r"sha512-[a-zA-Z0-9+/]{86}==", integrity):
            raise ValueError(f"unsupported distribution: {path}")
        pin["integrity"] = integrity
        optional = set(meta.get("optionalDependencies", {})) | set(meta.get("optionalPeers", []))
        for field in ("peerDependencies", "dependencies", "optionalDependencies"):
            for alias in meta.get(field, {}):
                for depth in range(len(parents), -1, -1):
                    candidate = "/".join([*parents[:depth], alias])
                    if candidate in ids:
                        edges[alias] = ids[candidate]
                        break
                else:
                    if field != "peerDependencies" or alias not in optional:
                        raise ValueError(f"{path}: unresolved {field} {alias}")
        pin["optional"] = sorted(optional.intersection(edges))
        for field in ("os", "cpu", "libc"):
            value = meta.get(field, [])
            pin[field] = [value] if isinstance(value, str) else value
        for field in ("bundled", "bin", "hasInstallScript"):
            if field in meta:
                pin[field] = meta[field]
    return {"version": 2, "registry": "https://registry.npmjs.org",
            "specifiers": roots, "dependencies": {alias: ids[alias] for alias in roots}, "packages": packages}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    npm = ROOT / "npm"
    lock = convert(read_bun(npm / "bun.lock"), json.loads((npm / "package.json").read_text()), sdk_manifest())
    data = (json.dumps(lock, indent=2, sort_keys=True) + "\n").encode()
    output = npm / "acde.lock"
    if args.check:
        if data != output.read_bytes():
            raise SystemExit("acde.lock differs from the migrated lock")
    else:
        output.write_bytes(data)


if __name__ == "__main__":
    main()
