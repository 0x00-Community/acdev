"""Build the CLI resources embedded in Cargo installations."""

import argparse
import gzip
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile

from libacde import prepare

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "scripts/cli"


def add(archive, path, name):
    if path.is_symlink():
        raise ValueError(f"unexpected symlink: {path}")
    if path.is_dir():
        for child in sorted(path.iterdir()):
            add(archive, child, f"{name}/{child.name}")
        return
    data = path.read_bytes()
    entry = tarfile.TarInfo(name)
    entry.size = len(data)
    archive.addfile(entry, io.BytesIO(data))


def resources(sdk):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        add(archive, ROOT / "npm/templates", "lib/acdev/templates")
        manifest = json.loads((sdk / "package.json").read_text())
        manifest["version"] = json.loads((ROOT / "npm/package.json").read_text())["version"]
        data = (json.dumps(manifest, indent=2) + "\n").encode()
        entry = tarfile.TarInfo("lib/acde-api/package.json")
        entry.size = len(data)
        archive.addfile(entry, io.BytesIO(data))
        for name in manifest["files"]:
            add(archive, sdk / name, f"lib/acde-api/{name}")
        add(archive, sdk.parent / "LICENSE", "lib/acde-api/LICENSE")
    return output.getvalue()


def write(path, data, check):
    if check:
        if data != gzip.decompress(path.read_bytes()):
            raise SystemExit(f"regenerate {path.name} with scripts/cli/package-assets.py")
    else:
        with path.open("wb") as dest, gzip.GzipFile(filename="", fileobj=dest, mode="wb", mtime=0) as compressed:
            compressed.write(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    sdk = prepare() / "acde-api"
    with tempfile.TemporaryDirectory() as temp:
        subprocess.run(["bash", CLI / "check-bundle.sh", temp, sdk], check=True)
        write(CLI / "check.mjs.gz", (Path(temp) / "check.mjs").read_bytes(), args.check)
    write(CLI / "assets.tar.gz", resources(sdk), args.check)
