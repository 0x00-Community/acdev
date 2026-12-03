"""Require acdev's render dependencies to enter Cargo's graph through libacde."""

import argparse
from collections import deque
import json
from pathlib import Path
import re
import subprocess
import sys


RENDER = re.compile(r"^(?:acde[-_])?(?:parley|taffy)(?:$|[-_])")
ROOT = Path(__file__).resolve().parents[2]
MANIFESTS = [ROOT / "Cargo.toml", *sorted(ROOT.glob("crates/*/Cargo.toml"))]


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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--locked", action="store_true")
    args = parser.parse_args()
    failures = set()
    for manifest in MANIFESTS:
        failures.update(violations(metadata(manifest, args.locked)))
    if failures:
        print("\n".join(sorted(failures)), file=sys.stderr)
        return 1
    print("Parley and Taffy enter the acdev dependency graph through libacde.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
