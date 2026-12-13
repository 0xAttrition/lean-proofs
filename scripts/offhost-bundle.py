#!/usr/bin/env python3
"""Prepare separate worker tarballs from a pinned Git commit. No key or network access."""
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[1]
COMMON = {
    "checker/Compare.lean", "checker/directory.mjs", "checker/build.sh", "checker/common.mjs", "checker/envs.json",
    "checker/inside/Standard.lean", "checker/inside/build.sh", "checker/instant.mjs",
    "checker/kernels.mjs", "checker/offhost.mjs", "checker/proof.mjs", "checker/ready.mjs", "checker/release.mjs",
    "checker/sandbox.sh", "server/chain.mjs", "server/programdata.mjs",
    "web/src/firstVault.js", "web/src/market.js",
}
EXTRA = {
    "build": {"checker/buildhost.mjs"},
    "sign": {"checker/sign.mjs", "checker/availability.mjs", "checker/standards.json", "checker/standards.mjs"},
}
LOCAL_IMAGE = "sha256:9266e94ff451852663e4c70400ead57910aed9d19ec289784c7f5ed116c8648a"


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args], stderr=subprocess.DEVNULL)


def archive(commit, role):
    paths = COMMON | EXTRA[role]
    raw = git("archive", "--format=tar", commit, "--", *sorted(paths))
    data = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as tf:
        require(tf.pax_headers.get("comment") == commit, "Wrong archived revision")
        for member in tf:
            if member.isdir():
                continue
            name = member.name
            require(member.isfile() and name in paths and name not in data, "Unexpected tar entry")
            require(member.size < 2**21, "Unexpected file size")
            if name in {"checker/sandbox.sh", "checker/build.sh"}:
                require(member.mode & 0o111, "Missing executable mode")
            data[name] = tf.extractfile(member).read()
    require(data.keys() == paths, "Incomplete worker release")
    for name, source in data.items():
        if not name.endswith((".js", ".mjs")):
            continue
        for path in re.findall(rb"""\bfrom\s+['"](\.[^'"]+)['"]""", source):
            parts = list(PurePosixPath(name).parent.parts)
            for part in PurePosixPath(path.decode()).parts:
                if part == "..":
                    require(parts, "Import leaves the archive")
                    parts.pop()
                else:
                    parts.append(part)
            require("/".join(parts) in paths, "Unpackaged dependency in " + name)
    if role == "sign":
        require(("const archiveCommit = '" + commit + "';").encode() in data["checker/sign.mjs"],
                "Signed records need the exact archive commit")
    envs = [entry for entry in json.loads(data["checker/envs.json"])
            if entry["name"] == "lean-4.36.0-kit-0.2.0"]
    require(len(envs) == 1, "Missing or ambiguous image entry")
    digest = envs[0]["digest"]
    require(re.fullmatch("sha256:[0-9a-f]{64}", digest), "Invalid image digest")
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
        gz.write(raw)
    return buf.getvalue(), digest


def main(args):
    require(len(args) in (2, 3) and (len(args) == 2 or args[2] == "--staging"),
            "Usage: offhost-bundle.py COMMIT NEW_OUTPUT_DIRECTORY [--staging]")
    rev, name = args[:2]
    require(re.fullmatch("[0-9a-f]{7,40}", rev), "Use a commit hash")
    commit = git("rev-parse", "--verify", rev + "^{commit}").decode().strip()
    staging = len(args) == 3
    output = Path(name).resolve()
    require(ROOT != output and ROOT not in output.parents and not output.exists(),
            "Use a new directory outside the checkout")
    files = {}
    for role in ("build", "sign"):
        blob, digest = archive(commit, role)
        require(staging or digest != LOCAL_IMAGE, "Unpublished image. Only --staging is available")
        filename = f"{role}-{'staging-' if staging else ''}{commit[:12]}.tar.gz"
        files[filename] = blob
    output.mkdir(mode=0o700)
    for filename, content in files.items():
        (output / filename).write_bytes(content)
    (output / "SHA256SUMS").write_text("".join(
        f"{hashlib.sha256(content).hexdigest()}  {filename}\n" for filename, content in files.items()))
    print("Prepared two role-specific packages for", commit[:12])
    print("Staging only" if staging else "Verify image provenance and enrollment before use")


if __name__ == "__main__":
    main(sys.argv[1:])
