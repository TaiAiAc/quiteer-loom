"""Run the pinned Graphify CLI command without its skill installer lifecycle."""

import importlib.metadata
import json
import os
from pathlib import Path
import re
import sys

VERSION = "0.9.129"
stage = Path.cwd().resolve()
violations = []


def refuse(detail):
    violations.append(detail)
    raise PermissionError(detail)


def check_path(value, dir_fd=-1):
    if isinstance(value, int):
        return
    if dir_fd not in (-1, None):
        # Graphify uses descriptor-relative cleanup on POSIX.
        value = Path(os.readlink(f"/proc/self/fd/{dir_fd}")) / os.fsdecode(value)
    if not Path(os.fsdecode(value)).resolve().is_relative_to(stage):
        refuse("Graphify attempted to write outside its staging directory.")


def audit(event, args):
    if event == "open":
        filename, _, flags = args
        if flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND):
            # Graphify suppresses native Leiden's terminal output.
            if filename != os.devnull:
                check_path(filename)
    elif event in {"os.mkdir", "os.chmod", "os.chown", "os.utime", "os.remove", "os.rmdir"}:
        check_path(args[0], args[-1])
    elif event in {"os.rename", "os.link"}:
        check_path(args[0], args[-2])
        check_path(args[1], args[-1])
    elif event == "os.symlink":
        refuse("Graphify attempted to create a symbolic link.")
    elif event.startswith("socket.") or event in {"os.system", "os.exec", "os.posix_spawn"}:
        refuse("Graphify attempted an unapproved external operation.")
    elif event == "subprocess.Popen":
        executable, command, _, _ = args
        # Windows reports an already-quoted command line to the audit hook.
        if executable in (None, "git") and isinstance(command, str):
            if re.fullmatch(r'git(?: -C (?:"[^"]+"|[^"\s]+))? '
                            r'(?:ls-files -z --cached|config --path --get core\.excludesFile|rev-parse HEAD)',
                            command):
                return
        if executable == "git" and isinstance(command, (tuple, list)) and command[0] == "git":
            git_args = command[3:] if command[1:2] == ["-C"] else command[1:]
            if tuple(git_args) in {("ls-files", "-z", "--cached"),
                                   ("config", "--path", "--get", "core.excludesFile"),
                                   ("rev-parse", "HEAD")}:
                return
        refuse("Graphify attempted to start an unapproved subprocess.")


def main():
    sys.addaudithook(audit)
    python = ".".join(map(str, sys.version_info[:3]))
    try:
        version = importlib.metadata.version("graphifyy")
    except importlib.metadata.PackageNotFoundError:
        version = None
    supported = (3, 11, 5) <= sys.version_info[:3] < (3, 15)
    leiden = False
    if supported and version == VERSION:
        try:
            from graspologic_native import leiden as native_leiden
            native_leiden(edges=[("a", "b", 1.0)], starting_communities=None,
                          resolution=1.0, randomness=0.001, iterations=1,
                          use_modularity=True, seed=42, trials=1)
            from graphify.cli import dispatch_command
            leiden = True
        except (ImportError, OSError, RuntimeError):
            pass

    if sys.argv[1:] == ["probe"]:
        print(json.dumps(dict(python=python, supported=supported, graphify=version, leiden=leiden)))
        return
    if not leiden or len(sys.argv) != 3 or sys.argv[1] != "build":
        sys.exit(2)

    from graphify import _louvain

    def deny_fallback(*_args, **_kwargs):
        refuse("Graphify could not cluster with Leiden.")

    _louvain.louvain_communities = deny_fallback
    sys.argv = ["graphify", "extract", sys.argv[2], "--code-only", "--max-workers", "1"]
    dispatch_command("extract")


try:
    main()
finally:
    if violations:
        print(violations[0], file=sys.stderr)
        sys.exit(1)
