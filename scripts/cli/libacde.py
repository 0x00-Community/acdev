"""Resolve the SDK and manifest rules from the locked crates.io source."""

import json
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[2]


def source():
    host = next(line.removeprefix("host: ") for line in subprocess.check_output(["rustc", "-vV"], text=True).splitlines() if line.startswith("host: "))
    data = json.loads(subprocess.check_output(["cargo", "metadata", "--locked", "--format-version", "1", "--filter-platform", host], cwd=ROOT))
    packages = [p for p in data["packages"] if p["name"] == "libacde"]
    if len(packages) != 1 or packages[0]["source"] != "registry+https://github.com/rust-lang/crates.io-index":
        raise SystemExit("expected a single crates.io libacde package in Cargo.lock")
    return Path(packages[0]["manifest_path"]).parent


def prepare():
    package = source()
    link = ROOT / "npm/.acde-pm/libacde"
    link.parent.mkdir(exist_ok=True)
    if link.is_symlink() and link.resolve() != package:
        link.unlink()
    if not link.exists():
        link.symlink_to(package, target_is_directory=True)
    if link.resolve() != package:
        raise SystemExit(f"{link} must point to the locked libacde package")
    return package


if __name__ == "__main__":
    print(prepare())
