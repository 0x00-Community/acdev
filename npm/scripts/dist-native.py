"""Native distribution layout and deterministic release archives for acdev run scripts/dist.ts."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

NPM = Path(__file__).resolve().parents[1]
VENDOR = NPM.parent / "vendor/libacde-next"
INSTALLERS = NPM.parent / "scripts/release"


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write(path, value):
    path.write_bytes((json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode())


def prepare(work, argv):
    parser = argparse.ArgumentParser()
    for opt in ("api", "runtime", "out"):
        parser.add_argument("--" + opt, type=Path)
    for opt in ("commit", "version", "sdk"):
        parser.add_argument("--" + opt)
    args = parser.parse_args(argv)
    info = read(NPM / "package.json")
    api = (args.api or VENDOR / "acde-api").resolve()
    if not (api / "package.json").is_file() or not (api / "src/index.d.ts").is_file():
        raise ValueError(f"--api {api}: not the @acde/api package (package.json and src/index.d.ts)")
    sdk = read(api / "package.json")
    if sdk.get("name") != "@acde/api":
        raise ValueError(f"--api {api}: not the @acde/api package")
    version = args.version or info["version"]
    sdk_version = args.sdk or sdk["version"]
    for value in (version, sdk_version):
        if not re.fullmatch(r"\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?", value):
            raise ValueError(f"invalid release version {value}")
    commit = args.commit or subprocess.check_output(["git", "-C", NPM, "rev-parse", "HEAD"], text=True).strip()
    if not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("expected a full commit SHA")
    top = work / f"acdev-{version}"
    lib = top / "lib/acdev"
    (top / "bin").mkdir(parents=True)
    shutil.copy(NPM / "bin/acdev.sh", top / "bin/acdev")
    (top / "bin/acdev").chmod(0o755)
    (top / "bin/acdev.cmd").write_bytes((NPM / "bin/acdev.cmd").read_text().replace("\n", "\r\n").encode())
    for path in ("templates", "skills"):
        shutil.copytree(NPM / path, lib / path, symlinks=True)
    shutil.copy(NPM / "LICENSE", top / "LICENSE")
    copy = top / "lib/acde-api"
    shutil.copytree(api, copy, symlinks=True, ignore=shutil.ignore_patterns("node_modules", "test"))
    for path in copy.rglob("*"):
        if path.is_symlink():
            raise ValueError(f"{path.relative_to(top)}: symbolic link in SDK")
    write(copy / "package.json", {**sdk, "version": sdk_version})
    if not (copy / "LICENSE").is_file():
        shutil.copy(api.parent / "LICENSE", copy)
    plan = dict(top=top.as_posix(), lib=lib.as_posix(), installers=INSTALLERS.as_posix(),
                version=version, sdk=sdk_version, commit=commit,
                runtime=str(args.runtime.resolve()) if args.runtime else None, out=str((args.out or NPM / ".dist").resolve()))
    write(work / "plan.json", plan)
    print(json.dumps(plan))


def archive_tree(source, name, dest):
    def metadata(member):
        member.uid = member.gid = 0
        member.uname = member.gname = ""
        member.mtime = 946684800
        return member
    with dest.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode="w|") as tar:
            tar.add(source, arcname=name, filter=metadata)


def archive(work, base):
    plan = read(work / "plan.json")
    version = plan["version"]
    top = Path(plan["top"])
    out = Path(plan["out"])
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out) as staging:
        stage = Path(staging)
        release = stage / version
        release.mkdir()
        cli = release / (top.name + ".tar.gz")
        archive_tree(top, top.name, cli)
        archive_tree(top / "lib/acde-api", "package", release / f"acde-api-{plan['sdk']}.tar.gz")
        if plan["runtime"]:
            for f in Path(plan["runtime"]).iterdir():
                if (release / f.name).exists() or f.name == "SHA256SUMS" or not f.is_file():
                    raise ValueError(f"invalid runtime artifact {f}")
                shutil.copyfile(f, release / f.name)
        sums = {}
        for f in sorted(release.iterdir()):
            digest = hashlib.sha256()
            with f.open("rb") as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(block)
            sums[f.name] = digest.hexdigest()
        (release / "SHA256SUMS").write_bytes("".join(f"{v}  {k}\n" for k, v in sums.items()).encode())
        for name in ("install.sh", "install.ps1", "install.md"):
            shutil.copy(INSTALLERS / name, stage / name)
        (stage / "latest").write_bytes((version + "\n").encode())
        write(stage / "latest.json", dict(version=version, tag="v" + version, commit=plan["commit"], sdk=plan["sdk"],
                                         base=base + "/" + version + "/",
                                         files=sorted(f.name for f in release.iterdir())))
        dest = out / version
        dest.mkdir(exist_ok=True)
        for f in release.iterdir():
            f.replace(dest / f.name)
        for name in ("install.sh", "install.ps1", "install.md", "latest", "latest.json"):
            (stage / name).replace(out / name)
        print(dest / cli.name, sums[cli.name], sep="\n")


if __name__ == "__main__":
    if sys.argv[1] == "prepare":
        prepare(Path(sys.argv[2]), sys.argv[3:])
    elif sys.argv[1] == "archive":
        archive(Path(sys.argv[2]), sys.argv[3])
    else:
        sys.exit("expected prepare or archive")
