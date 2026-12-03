"""One-time draft recovery for the four CLI artifacts from the official tag build."""
import hashlib
import json
import pathlib
import subprocess
import tarfile
import tempfile
import zipfile

REPO = "TaiAiAc/quiteer-loom"
SHA = "41d8a3de8ed5bd489879e26c86fe689130c76883"
RUN = 47020987996
RELEASE = 467176786
ASSETS = {
    15678741964: ("shadow-check-macos-x64.tar.gz", "3c4acb26b701bee35ee654a3813980638e78f5ff74a78216fe770948b2d67972"),
    15678504620: ("shadow-check-linux-x64.tar.gz", "00c55980950d2f37a21abf3d631c765bc3f0e1074569680784f3d4d0701fd38d"),
    15678484854: ("shadow-check-macos-arm64.tar.gz", "53f715fbd1826ce3dee33a944b0e7027c7312a1b48cc6d411dd9545b6568e69a"),
    15678114488: ("shadow-check-windows-x64.zip", "062076fe0c675fa4e1de26d0379628b5144afc0c1dbe97ba0503a3ee8a553755"),
}

def api(endpoint):
    return json.loads(subprocess.check_output(["gh", "api", "repos/" + REPO + "/" + endpoint]))

def require(ok, context):
    if not ok:
        raise RuntimeError(context)

def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def prepare(folder, artifact, name, expected):
    endpoint = f"actions/artifacts/{artifact}"
    metadata = api(endpoint)
    require(metadata["workflow_run"]["id"] == RUN and metadata["workflow_run"]["head_sha"] == SHA, name)
    outer = folder / "artifact.zip"
    with outer.open("wb") as f:
        subprocess.run(["gh", "api", f"repos/{REPO}/{endpoint}/zip"], stdout=f, check=True)
    require(digest(outer) == expected, "Artifact checksum: " + name)
    target = folder / name
    with zipfile.ZipFile(outer) as bundle:
        require(bundle.namelist() == [name], "Unexpected artifact layout: " + name)
        with bundle.open(name) as src, target.open("wb") as dest:
            import shutil
            shutil.copyfileobj(src, dest)
    win = name.endswith(".zip")
    with (zipfile.ZipFile(target) if win else tarfile.open(target, "r:gz")) as package:
        names = {p.removeprefix("./") for p in (package.namelist() if win else package.getnames())}
    runtime = f"quiteer-loom-runtime/{SHA}/toolchain/"
    required = {"shadow-check" + (".exe" if win else ""), runtime + "dist/cli/daemon-cli.js", runtime + "dist/mcp/server.js"}
    require(required <= names, "Incomplete or wrong revision: " + name)
    return target

def main():
    require(api("git/ref/tags/v0.3.1")["object"]["sha"] == SHA, "Tag moved")
    with tempfile.TemporaryDirectory() as tmp:
        folder = pathlib.Path(tmp)
        archives = [prepare(folder, k, *v) for k, v in ASSETS.items()]
        for file in archives:
            release = api(f"releases/{RELEASE}")
            require(release["draft"] and release["tag_name"] == "v0.3.1" and release["target_commitish"] == SHA, "Draft changed")
            match = next((a for a in release["assets"] if a["name"] == file.name), None)
            if match:
                require(match["digest"] == "sha256:" + digest(file), "Different asset already staged: " + file.name)
            else:
                subprocess.run(["gh", "release", "upload", "v0.3.1", str(file), "--repo", REPO], check=True)
            print(file.name, digest(file), flush=True)

if __name__ == "__main__":
    main()
