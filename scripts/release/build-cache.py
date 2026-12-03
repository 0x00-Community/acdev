"""Stage and restore reusable release dependencies outside GitHub's tag cache scope."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess


V8_OUTPUTS = ("obj/librusty_v8.a", "obj/rusty_v8.lib", "src_binding.rs")


def compiler_key(target):
    rustc = subprocess.check_output(["rustc", "-vV"], text=True)
    wrapper = subprocess.check_output(["sccache", "--version"], text=True)
    config = {name: os.environ.get(name, "") for name in (
        "ImageOS", "ImageVersion", "CARGO_PROFILE_DIST_LTO", "MACOSX_DEPLOYMENT_TARGET",
        "RUSTFLAGS", f"CARGO_TARGET_{target.upper().replace('-', '_')}_RUSTFLAGS",
    )}
    return hashlib.sha256(json.dumps([target, rustc, wrapper, config], sort_keys=True).encode()).hexdigest()


def v8_files(source, output):
    count = 0
    for name in V8_OUTPUTS:
        file = source / name
        checksum = file.with_suffix(".sum")
        if file.is_file() and checksum.is_file():
            destination = output / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(file, destination)
            shutil.copyfile(checksum, destination.with_suffix(".sum"))
            count += 2
    return count


def counts(directory):
    return sum(file.stat().st_size for file in directory.rglob("*") if file.is_file())


def stage(cache, work, target):
    cache.mkdir(parents=True, exist_ok=True)
    if shutil.which("sccache"):
        (cache / "compiler-key").write_text(compiler_key(target) + "\n")
    copied = v8_files(work / target / "dist/gn_out", cache / "v8")
    print(f"Staged {copied} rusty_v8 files and {counts(cache)} bytes of cross-tag cache")


def restore(cache, incoming, work, target):
    key = incoming / "compiler-key"
    if (incoming / "sccache").is_dir() and key.is_file() and shutil.which("sccache") and key.read_text().strip() == compiler_key(target):
        shutil.move(incoming / "sccache", cache / "sccache")
        print(f"Restored {counts(cache / 'sccache')} bytes of compiler cache for {target}")
    else:
        print(f"No matching compiler cache for {target}")
    if (incoming / "esbuild").is_dir():
        shutil.move(incoming / "esbuild", cache / "esbuild")
    copied = v8_files(incoming / "v8", work / target / "dist/gn_out")
    if copied:
        print(f"Restored {copied} rusty_v8 files for verification by the v8 build script")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("stage", "restore"))
    parser.add_argument("target")
    parser.add_argument("cache", type=Path)
    parser.add_argument("work", type=Path)
    parser.add_argument("--incoming", type=Path)
    args = parser.parse_args()
    if args.command == "stage":
        stage(args.cache, args.work, args.target)
    else:
        args.cache.mkdir(parents=True, exist_ok=True)
        restore(args.cache, args.incoming, args.work, args.target)
