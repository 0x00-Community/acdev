"""Check libacde's engine and rendering dependencies in acdev's Cargo graphs."""

import argparse
from collections import deque
import json
from pathlib import Path
import re
import subprocess
import sys
import tomllib


RENDER = re.compile(r"^(?:(?:acde[-_])?(?:parley|taffy)|acss|acdom|acrender)(?:$|[-_])")
ROOT = Path(__file__).resolve().parents[2]
MANIFESTS = [ROOT / "Cargo.toml", ROOT / "crates/cli/Cargo.toml"]
CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index"
RUNTIME_VERSIONS = {
    "libacde": "1.2.1",
    "acde-dirs": "1.2.1",
    "j8": "0.6.2",
    "acss": "0.1.0",
    "acdom": "0.1.1",
    "acrender": "0.1.1",
    "acde-scene": "0.1.0-git.69e5dd9",
}


def metadata(manifest, locked):
    result = subprocess.check_output([
        "cargo", "metadata", "--all-features", "--format-version", "1",
        "--manifest-path", manifest, *(["--locked"] if locked else []),
    ], cwd=manifest.parent)
    return json.loads(result)


def matches(name):
    return RENDER.search(name or "") is not None


def violations(graph):
    packages = {item["id"]: item for item in graph["packages"]}
    nodes = {item["id"]: item for item in graph["resolve"]["nodes"]}
    for root in graph["workspace_members"]:
        name = packages[root]["name"]
        for dep in packages[root]["dependencies"]:
            if matches(dep["name"]) or matches(dep.get("rename")):
                yield f"{name} directly declares {dep['name']} ({dep['kind'] or 'normal'}, {dep['target'] or 'all platforms'})"

        pending = deque([(root, (name,))])
        visited = {root}
        while pending:
            current, path = pending.popleft()
            for edge in nodes[current]["deps"]:
                target = edge["pkg"]
                dependency = packages[target]["name"]
                if dependency == "libacde":
                    continue
                route = (*path, dependency)
                if matches(dependency) or matches(edge["name"]):
                    yield f"render dependency bypasses libacde: {' -> '.join(route)}"
                if target not in visited:
                    visited.add(target)
                    pending.append((target, route))


def source_violations(graph, runtime):
    packages = graph["packages"]
    for package in packages:
        source = package["source"]
        if source and source.startswith("git+"):
            yield f"Use a registry release or prepared local sources for {package['id']}."
        if package["name"].replace("-", "_") in {"v8", "rusty_v8"}:
            yield f"V8 dependency in acdev's graph: {package['id']}"
        if package["name"].startswith("j8") and package["version"] != RUNTIME_VERSIONS["j8"]:
            yield f"Incompatible j8 package in acdev's graph: {package['id']}"
    versions = RUNTIME_VERSIONS if runtime else {}
    if not runtime and any(package["name"] == "libacde" for package in packages):
        yield "The static guest workspace must not include the desktop runtime."
    for name, version in {**versions, "acde-wire": "1.2.1"}.items():
        resolved = [(package["version"], package["source"]) for package in packages if package["name"] == name]
        if resolved != [(version, CRATES_IO)]:
            yield f"The runtime workspace must resolve one {name} {version} from crates.io."


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--locked", action="store_true")
    args = parser.parse_args()
    failures = set()
    for manifest in MANIFESTS:
        graph = metadata(manifest, args.locked)
        failures.update(violations(graph))
        failures.update(source_violations(graph, Path(graph["workspace_root"]).resolve() == ROOT))
    if args.locked:
        lock = tomllib.loads((ROOT / "Cargo.lock").read_text())
        checksums = [package.get("checksum") for package in lock["package"] if package["name"] == "libacde"]
        if checksums != ["5b8f54ada2f77c02895dfbc684a67d0bb32d4d7be40e6e4a9189ddc27fbe79d1"]:
            failures.add("Unexpected libacde 1.2.1 crates.io checksum.")
    if failures:
        print("\n".join(sorted(failures)), file=sys.stderr)
        return 1
    print("The runtime uses crates.io libacde 1.2.1, j8 and the pinned renderer crates.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
