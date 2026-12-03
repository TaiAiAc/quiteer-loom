"""Exercise the shipped Skills installer without a system Node, npm or npx."""
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / "apps/desktop/src-tauri/resources/toolchain"
EXE = ".exe" if os.name == "nt" else ""


def stage(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.link(source, destination)
    except OSError:
        shutil.copy2(source, destination)


def exercise(root):
    app = root / "Quiteer 测试"
    runtime = app / "resources/toolchain"
    cli = app / ("shadow-check" + EXE)
    stage(ROOT / "target/release" / cli.name, cli)
    for relative in ["bin/node" + EXE, "dist/cli/daemon-cli.js"]:
        stage(PACK / relative, runtime / relative)
    for package in ["skills", "yaml"]:
        shutil.copytree(PACK / "node_modules" / package, runtime / "node_modules" / package)

    home, host, source = root / "home", root / "业务 项目", root / "upstream"
    for directory in [home / ".claude", host, source]:
        directory.mkdir(parents=True)
    git = shutil.which("git")
    git_env = os.environ.copy()
    # Avoid user-configured signing or hooks when creating the fixture.
    git_env.update(HOME=str(home), USERPROFILE=str(home), GIT_CONFIG_NOSYSTEM="1",
                   GIT_CONFIG_GLOBAL=os.devnull)
    def commit(*args):
        subprocess.run([git, "-c", "user.name=QA", "-c", "user.email=qa@example.invalid",
                        "-c", "commit.gpgsign=false", *args], cwd=source, env=git_env, check=True,
                       capture_output=True)

    manifest = "---\nname: chrome-devtools\ndescription: Fixture skill\n---\npackaged install\n"
    (source / "SKILL.md").write_text(manifest, encoding="utf-8")
    commit("init")
    commit("add", "SKILL.md")
    commit("commit", "-m", "fixture")
    # Git stays available for cloning. The installer must use its own Node.
    if os.name == "nt":
        search = os.pathsep.join([str(Path(git).parent), str(Path(os.environ["SystemRoot"]) / "System32")])
    else:
        tools = root / "tools"
        tools.mkdir()
        (tools / "git").symlink_to(git)
        search = str(tools)
    assert all(shutil.which(command, path=search) is None for command in ["node", "npm", "npx"])
    env = {**git_env, "PATH": search, "SHADOW_TOOLCHAIN_CACHE_DIR": str(root / "cache"),
           "XDG_CONFIG_HOME": str(home / ".config"), "CODEX_HOME": str(home / ".codex"),
           "CLAUDE_CONFIG_DIR": str(home / ".claude"), "GIT_CONFIG_COUNT": "1",
           "GIT_CONFIG_KEY_0": "url." + source.as_uri() + ".insteadOf",
           "GIT_CONFIG_VALUE_0": "https://github.com/ChromeDevTools/chrome-devtools-mcp.git"}
    def install():
        return subprocess.run([str(cli), "skills", "install", "chrome-devtools", "--project", str(host)],
                              cwd=host, env=env, capture_output=True, encoding="utf-8",
                              errors="replace", timeout=90)

    result = install()
    assert result.returncode == 0, result.stderr
    assert (home / ".agents/skills/chrome-devtools/SKILL.md").read_text(encoding="utf-8") == manifest
    assert list(host.iterdir()) == []
    (source / "SKILL.md").write_text(manifest.replace("chrome-devtools", "another-skill"), encoding="utf-8")
    commit("commit", "-am", "different skill")
    result = install()
    assert result.returncode != 0 and "No matching skills" in result.stderr, result
    assert list(host.iterdir()) == []
    print("Bundled install and missing-skill error verified without node/npm/npx on PATH.")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as scratch:
        exercise(Path(scratch))
