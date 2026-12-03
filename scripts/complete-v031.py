#!/usr/bin/env python3
"""从维护者的电脑配置签名，并仅在官方 v0.3.1 验证通过后发布。需 Python 3.9+、gh、Node.js；非 Windows 平台还需要 npm。"""
import argparse
import atexit
import base64
import functools
import getpass
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import zipfile

REPO = "TaiAiAc/quiteer-loom"
BASE = f"repos/{REPO}/"
SHA = "41d8a3de8ed5bd489879e26c86fe689130c76883"
TAG = "v0.3.1"
RUN = 47020987996
DRAFT = 467176786
PUB = "LOOM_UPDATER_PUBLIC_KEY"
KEY = "TAURI_SIGNING_PRIVATE_KEY"
PASSWORD = "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"
CLIENTS = {"darwin-aarch64-app": "Quiteer.Loom_aarch64.app.tar.gz",
           "darwin-x86_64-app": "Quiteer.Loom_x64.app.tar.gz",
           "windows-x86_64-msi": "Quiteer.Loom_0.3.1_x64_en-US.msi",
           "windows-x86_64-nsis": "Quiteer.Loom_0.3.1_x64-setup.exe",
           "linux-x86_64-appimage": "Quiteer.Loom_0.3.1_amd64.AppImage",
           "linux-x86_64-deb": "Quiteer.Loom_0.3.1_amd64.deb",
           "linux-x86_64-rpm": "Quiteer.Loom-0.3.1-1.x86_64.rpm"}
EXTRA = {"shadow-check-linux-x64.tar.gz", "shadow-check-macos-arm64.tar.gz",
         "shadow-check-macos-x64.tar.gz", "shadow-check-windows-x64.zip",
         "Quiteer.Loom_0.3.1_aarch64.dmg", "Quiteer.Loom_0.3.1_x64.dmg", "latest.json"}
# SHA-256 digests published with Tauri's official tauri-cli-v2.13.0 assets.
WINDOWS_SIGNERS = {
    "AMD64": ("x86_64", "bc23ef46bd4fa12d8492a7b47c671b3da91aaff1599d127a39782d6fbd87d154"),
    "ARM64": ("aarch64", "ef6f7ff4f6ebb97a70168318f50211d1d01b28741290f2a5ffc86cb671ee0174"),
}

@functools.lru_cache(maxsize=1)
def signer_command():
    if os.name != "nt":
        return ["npx", "--yes", "--package=@tauri-apps/cli@2.13.0", "--", "tauri", "signer"]
    machine = platform.machine().upper()
    machine = {"X86_64": "AMD64", "AARCH64": "ARM64"}.get(machine, machine)
    if machine not in WINDOWS_SIGNERS:
        npx = shutil.which("npx.cmd")
        require(npx, "此 Windows 架构需要 Node.js 随附的 npm。")
        entry = next((p for exe in (npx, shutil.which("node.exe")) if exe
                      if (p := Path(exe).parent / "node_modules/npm/bin/npx-cli.js").is_file()), None)
        require(entry is not None, "此 Windows 架构需要完整的 Node.js 和 npm。")
        return ["node", str(entry), "--yes", "--package=@tauri-apps/cli@2.13.0", "--", "tauri", "signer"]
    arch, expected = WINDOWS_SIGNERS[machine]
    name = f"cargo-tauri-{arch}-pc-windows-msvc.zip"
    url = "https://github.com/tauri-apps/tauri/releases/download/tauri-cli-v2.13.0/" + name
    print("正在下载并校验 Tauri 官方 Windows 签名工具…", flush=True)
    with urllib.request.urlopen(url, timeout=90) as response:
        archive = response.read(16 * 1024 * 1024)
    require(hashlib.sha256(archive).hexdigest() == expected, "签名工具校验失败，请重新运行。")
    tmp = tempfile.TemporaryDirectory(prefix="quiteer-tauri-signer-")
    atexit.register(tmp.cleanup)
    exe = Path(tmp.name) / "cargo-tauri.exe"
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        with bundle.open("cargo-tauri.exe") as source, exe.open("xb") as dest:
            shutil.copyfileobj(source, dest)
    return [str(exe), "signer"]

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def gh(args, data=None, missing=False):
    proc = subprocess.run(["gh", *args], input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode:
        err = proc.stderr.decode(errors="replace")
        if missing and "HTTP 404" in err:
            return None
        if "403" in err:
            raise RuntimeError("GitHub 拒绝访问。请在维护者电脑使用获准管理此仓库 Actions variables、secrets、workflows 和 releases 的 gh 账号。")
        raise RuntimeError(err.splitlines()[0] if err.strip() else "gh 操作失败")
    return proc.stdout

def api(endpoint, missing=False, update=None):
    args = ["api", "--hostname", "github.com", BASE + endpoint]
    if update is not None:
        args.extend(["--method", "PATCH", "--input", "-"])
    raw = gh(args, None if update is None else json.dumps(update).encode(), missing)
    return json.loads(raw) if raw else None

def release():
    data = api(f"releases/{DRAFT}")
    require(data["tag_name"] == TAG and data["target_commitish"] == SHA, "草稿目标发生变化。")
    require(api("git/ref/tags/" + TAG)["object"]["sha"] == SHA, "标签目标发生变化。")
    return data

def pub_bytes(value):
    packet = base64.b64decode(base64.b64decode(value.strip(), validate=True).splitlines()[1], validate=True)
    require(len(packet) == 42, "公钥不是有效的 Tauri 更新公钥。")
    return packet

def read_piped_password(stream):
    require(not stream.isatty(), "请从原 PowerShell 变量通过管道传入口令。")
    raw = stream.buffer.readline(8193)
    require(0 < len(raw) <= 8192, "没有读到口令，或输入过长。")
    if raw.endswith(b"\n"):
        raw = raw[:-1]
        if raw.endswith(b"\r"):
            raw = raw[:-1]
    require(bool(raw) and b"\x00" not in raw and not stream.buffer.read(1), "请仅传入一行原口令。")
    return raw.decode("utf-8-sig")


def check_local_key(key, password, expected):
    with tempfile.TemporaryDirectory() as tmp:
        sample = Path(tmp) / "signing-check"
        sample.write_bytes(b"Quiteer Loom release signing check")
        env = dict(os.environ, TAURI_SIGNING_PRIVATE_KEY_PATH=str(key.resolve()), TAURI_SIGNING_PRIVATE_KEY_PASSWORD=password)
        env.pop("TAURI_SIGNING_PRIVATE_KEY", None)
        signed = subprocess.run([*signer_command(), "sign", "--app-version", "0.3.1", str(sample)],
                                env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        if signed.returncode and b"wrong password" in signed.stderr.lower():
            raise RuntimeError("这段口令无法解开现有私钥。已保留原密钥，未向 GitHub 写入签名配置。")
        signed.check_returncode()
        sig = base64.b64decode(Path(str(sample) + ".sig").read_text()).splitlines()
        require(base64.b64decode(sig[1])[2:10] == expected[2:10], "本地私钥与发布公钥不匹配。")


def generate_encrypted_windows_key(key, password):
    arch = subprocess.check_output(["node", "-p", "process.arch"], text=True).strip()
    digests = {
        "x64": "IPcIRMjzAXgYTH+rQxFQFwrHu4/3txIA2ONNmQpWUCHXQgukazrPYJrKaMJSjDh83ysbusjsQ16Z89qhtxFNJA==",
        "arm64": "gjjU8TYHXPenmQvmdvJYwGX1KNHBG/3dXviJvBuX2S1hV4uOFMulTVWnPKPn3N/HgfCn0p5+7HzPKKobdNAfSg==",
    }
    require(arch in digests, "首次配置支持 Windows x64 或 ARM64 版本的 Node.js。")
    name = f"cli-win32-{arch}-msvc"
    url = f"https://registry.npmjs.org/@tauri-apps/{name}/-/{name}-2.13.0.tgz"
    with urllib.request.urlopen(url, timeout=90) as response:
        blob = response.read(32 * 1024 * 1024)
    require(hashlib.sha512(blob).digest() == base64.b64decode(digests[arch]), "Tauri 组件校验失败。")
    # Invoke the official Node binding in-process so no password appears in process arguments.
    js = """const fs = require('node:fs');
const [binding, key] = process.argv.slice(1);
const password = fs.readFileSync(0, 'utf8');
require(binding).run(['signer','generate','--ci','--password',password,'-w',key], 'tauri',
  (err, result) => { if (err || result === false) process.exitCode = 1; });"""
    with tempfile.TemporaryDirectory() as tmp, tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tar:
        member, = [m for m in tar if m.isfile() and m.name.endswith(".node")]
        binding = Path(tmp) / "cli.node"
        with tar.extractfile(member) as source, binding.open("xb") as target:
            shutil.copyfileobj(source, target)
        result = subprocess.run(["node", "-e", js, str(binding), str(key)], input=password.encode(),
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        require(result.returncode == 0 and key.is_file() and Path(str(key) + ".pub").is_file(), "新密钥生成失败。")


def enrollment_password():
    try:
        import tkinter as tk
        from tkinter import ttk
        root = tk.Tk()
    except (ImportError, RuntimeError) as exc:
        raise RuntimeError("无法打开口令窗口，请在本机桌面运行，并检查 Python 的 Tcl/Tk 组件。") from exc

    root.title("Quiteer Loom · 更新签名")
    root.resizable(False, False)
    frame = ttk.Frame(root, padding=16)
    frame.grid()
    ttk.Label(frame, text="从密码管理器复制已保存的新口令，再点「粘贴口令」。").grid(
        row=0, column=0, columnspan=3, sticky="w", pady=(0, 8))
    value = tk.StringVar(root)
    status = tk.StringVar(root, value="已填入 0 个字符")
    entry = ttk.Entry(frame, name="password", textvariable=value, show="*", width=46)
    entry.grid(row=1, column=0, columnspan=3, sticky="ew")
    ttk.Label(frame, textvariable=status).grid(row=2, column=0, columnspan=3, sticky="w", pady=6)
    result = None

    def valid(text):
        return bool(text.strip()) and all(c.isprintable() for c in text)

    def changed(*_):
        text = value.get()
        ok = valid(text)
        status.set(f"已填入 {len(text)} 个字符" if ok or not text else "口令必须为单行可见字符")
        confirm.state(["!disabled" if ok else "disabled"])

    def paste():
        try:
            text = root.clipboard_get()
        except tk.TclError:
            text = ""
        if not valid(text):
            value.set("")
            status.set("剪贴板没有单行口令，请从密码管理器重新复制。")
            return
        value.set(text)

    def submit(*_):
        nonlocal result
        if valid(value.get()):
            result = value.get()
            root.destroy()

    ttk.Button(frame, name="paste", text="粘贴口令", command=paste).grid(row=3, column=0, sticky="w")
    ttk.Button(frame, text="取消", command=root.destroy).grid(row=3, column=1, padx=8)
    confirm = ttk.Button(frame, name="confirm", text="确定", command=submit)
    confirm.grid(row=3, column=2, sticky="e")
    value.trace_add("write", changed)
    changed()
    root.bind("<Return>", submit)
    root.bind("<Escape>", lambda _: root.destroy())
    root.update_idletasks()
    root.geometry(f"+{max(0,(root.winfo_screenwidth()-root.winfo_width())//2)}+{max(0,(root.winfo_screenheight()-root.winfo_height())//2)}")
    root.lift()
    entry.focus_force()
    root.mainloop()
    require(result is not None, "已取消本次配置。")
    return result


def first_enrollment():
    require(os.name == "nt", "请在已登录 gh 的 Windows 电脑上运行首次配置。")
    directory = Path.home() / ".quiteer-release-signing" / "first-enrollment"
    key = directory / "updater.key"
    pub = directory / "updater.key.pub"
    public = api("actions/variables/" + PUB, missing=True)
    has_key = api("actions/secrets/" + KEY, missing=True) is not None
    has_password = api("actions/secrets/" + PASSWORD, missing=True) is not None
    if public or has_key or has_password:
        require(public and pub.is_file() and key.is_file() and public["value"].strip() == pub.read_text().strip(),
                "仓库已有另一套或不完整的签名登记，已停止。")
        if has_key and has_password:
            return public["value"]
        require(not has_key, "已存在私钥而缺少口令，请核对该私钥来源。")
    new_pair = not directory.exists()
    if new_pair:
        print("请先把新口令存入密码管理器，再输入一次。生成密钥和试签会自动使用同一口令。", flush=True)
    else:
        require(key.is_file() and pub.is_file(), f"本地首次登记目录不完整，请检查 {directory}。")
    print("请在 Quiteer Loom 口令窗口中操作。", flush=True)
    password = enrollment_password()
    if new_pair:
        # Stage beside the final directory. Windows rename will not replace a directory.
        directory.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=directory.parent) as tmp:
            stage = Path(tmp) / "new"
            stage.mkdir(mode=0o700)
            generate_encrypted_windows_key(stage / key.name, password)
            stage.rename(directory)
    value = pub.read_text().strip()
    check_local_key(key, password, pub_bytes(value))
    print("本地试签通过。请另行备份密钥文件和密码管理器中的口令：", key, flush=True)
    if not public:
        # Create only. A second maintainer cannot replace this identity by racing enrollment.
        gh(["api", "--hostname", "github.com", BASE + "actions/variables", "--method", "POST", "--input", "-"],
           json.dumps({"name": PUB, "value": value}).encode())
    # Register the encrypted key last. An interrupted upload resumes against the same public key.
    gh(["secret", "set", PASSWORD, "--repo", REPO], password.encode())
    gh(["secret", "set", KEY, "--repo", REPO], key.read_bytes())
    return value


def configure(args):
    # Read only names and the public key. Never overwrite a registered private key.
    public = api("actions/variables/" + PUB, missing=True)
    private_exists = api("actions/secrets/" + KEY, missing=True) is not None
    password_exists = api("actions/secrets/" + PASSWORD, missing=True) is not None
    if private_exists and public:
        pub_bytes(public["value"])
        return public["value"]
    vault = Path.home() / ".quiteer-release-signing"
    default_key = vault / "v031.key"
    key = args.key.expanduser() if args.key else default_key
    pub = args.pub.expanduser() if args.pub else Path(str(key) + ".pub")
    supplied = getattr(args, "supplied_password", None)
    if supplied is not None:
        require(key.is_file() and (public or pub.is_file()), "请确认正在生成原密钥的 Windows 账户中运行该命令。")
    if not public and not pub.is_file() and not private_exists and not key.is_file():
        require(not args.key and not args.pub, "指定的密钥文件不存在。")
        require(not password_exists, "发现已有的签名口令配置，请先确认原密钥。")
        print("若保存过此项目的更新密钥，请使用原密钥。")
        choice = input("输入本地私钥文件路径，或在首次建立签名时输入 NEW：").strip()
        require(choice, "已暂停签名配置。")
        if choice == "NEW":
            vault.mkdir(mode=0o700, exist_ok=True)
            require(not vault.is_symlink() and not key.exists() and not pub.exists(), "请检查本地密钥目录。")
            signer = signer_command()
            print("请为私钥选定口令并妥善保存。输入口令时屏幕不会显示字符。", flush=True)
            env = dict(os.environ)
            env.pop("CI", None)
            subprocess.run([*signer, "generate", "-w", str(key)], env=env, check=True)
            print("请离线备份密钥文件和口令。密钥保存在", key)
        else:
            key = Path(choice).expanduser()
            require(key.is_file(), "指定的私钥文件不存在。")
            pub = Path(str(key) + ".pub")
    if not public and not pub.is_file() and not args.pub:
        pub = Path(input("请输入配套公钥 .pub 文件的路径：").strip()).expanduser()
    if public and not private_exists and not key.is_file() and not args.key:
        key = Path(input("请输入与 GitHub 公钥配套的私钥文件路径：").strip()).expanduser()
    value = public["value"] if public else pub.read_text().strip()
    expected = pub_bytes(value)
    if not private_exists:
        require(key.is_file(), "请用 --key 指定与现有公钥配套的私钥文件。")
        require(not password_exists, "GitHub 上已有单独的口令 secret，请在管理员设置中核对后补齐原私钥。")
        password = supplied if supplied is not None else getpass.getpass("本地私钥口令（没有口令时直接回车）：")
        check_local_key(key, password, expected)
        gh(["secret","set",KEY,"--repo",REPO], key.read_bytes())
        if password:
            try:
                gh(["secret","set",PASSWORD,"--repo",REPO], password.encode())
            except RuntimeError:
                raise RuntimeError("私钥已存入 GitHub，请在 Actions Secrets 补上对应的 TAURI_SIGNING_PRIVATE_KEY_PASSWORD 后再次运行。")
    if not public:
        gh(["variable","set",PUB,"--repo",REPO], value.encode())
    return value

def verify_attestation(public_packet, signature, asset):
    lines = base64.b64decode(signature, validate=True).splitlines()
    packet = base64.b64decode(lines[1], validate=True)
    prefix = b"trusted comment: "
    require(len(lines) == 4 and lines[2].startswith(prefix) and len(packet) == 74 and
            packet[2:10] == public_packet[2:10], "更新签名标识不匹配：" + asset)
    comment = lines[2][len(prefix):]
    require(b"version:0.3.1" in comment.split(b"\t") and ("file:" + asset).encode() in comment.split(b"\t"),
            "更新包名称或签名版本不符：" + asset)
    # The Minisign global signature covers the payload signature plus trusted comment.
    verify = """const crypto = require('node:crypto');
const [raw, body, sig] = process.argv.slice(1).map(v => Buffer.from(v, 'base64'));
const key = crypto.createPublicKey({key: Buffer.concat([Buffer.from('302a300506032b6570032100','hex'), raw]), type:'spki', format:'der'});
process.exit(crypto.verify(null, body, key, sig) ? 0 : 1);"""
    items = [public_packet[10:], packet[10:] + comment, base64.b64decode(lines[3], validate=True)]
    check = subprocess.run(["node", "-e", verify, *[base64.b64encode(v).decode() for v in items]])
    require(check.returncode == 0, "签名未通过公钥校验：" + asset)

def valid_feed(data, public):
    assets = {a["name"]: a for a in data["assets"]}
    for name in set(CLIENTS.values()) | EXTRA:
        a = assets.get(name, {})
        require(a.get("state") == "uploaded" and a.get("size", 0) > 0 and re.fullmatch(r"sha256:[0-9a-f]{64}", a.get("digest") or ""), "缺少完整附件 " + name)
    raw = gh(["api","--hostname","github.com","-H","Accept: application/octet-stream",BASE+"releases/assets/"+str(assets["latest.json"]["id"])])
    require("sha256:" + hashlib.sha256(raw).hexdigest() == assets["latest.json"]["digest"], "更新清单的 SHA-256 不符。")
    feed = json.loads(raw)
    require(feed["version"] == "0.3.1" and set(feed["platforms"]) == set(CLIENTS), "更新清单的版本或平台不符。")
    public_packet = pub_bytes(public)
    for platform, name in CLIENTS.items():
        item = feed["platforms"][platform]
        require(item["url"] == f"https://github.com/{REPO}/releases/download/{TAG}/{name}", "更新地址不符：" + platform)
        verify_attestation(public_packet, item["signature"], name)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--key", type=Path, help="已有的 Tauri 私钥文件（配套公钥默认为同路径加 .pub）")
    parser.add_argument("--pub", type=Path, help="已有的 Tauri 公钥文件")
    parser.add_argument("--password-stdin", action="store_true", help="通过本机管道读取已有私钥的口令")
    parser.add_argument("--first-enrollment", action="store_true", help="在单独目录首次配置 Windows 更新签名")
    args = parser.parse_args()
    require(not args.first_enrollment or not (args.key or args.pub or args.password_stdin), "首次登记请单独运行。")
    args.supplied_password = read_piped_password(sys.stdin) if args.password_stdin else None
    os.umask(0o077)
    require(all(shutil.which(x) for x in ("gh", "node")), "请先安装 gh 和 Node.js。")
    current = release()
    if not current["draft"]:
        require(api("releases/latest")["id"] == DRAFT, "v0.3.1 已公开，但不是 Latest。")
        print(current["html_url"]); return
    public = first_enrollment() if args.first_enrollment else configure(args)
    endpoint = f"actions/runs/{RUN}"
    run = api(endpoint)
    require(run["head_sha"] == SHA and run["head_branch"] == TAG and run["event"] == "push" and run["path"] == ".github/workflows/release.yml", "工作流目标不符。")
    if run["status"] == "completed" and run["conclusion"] != "success":
        if run["run_attempt"] > 1:
            require(input("上次重试仍未成功。已修好失败原因并要再试，请输入 RETRY：") == "RETRY", "已暂停。")
        print("正在重跑原标签构建。", flush=True)
        gh(["api","--hostname","github.com","--method","POST",BASE+endpoint+"/rerun-failed-jobs"])
        attempt = run["run_attempt"]
        for i in range(60):
            run = api(endpoint)
            if run["run_attempt"] > attempt: break
            time.sleep(2)
        require(run["run_attempt"] > attempt, "GitHub 正在排队，请稍后重新运行此脚本。")
    print(f"等待构建及官方签名：https://github.com/{REPO}/actions/runs/{RUN}", flush=True)
    while run["status"] != "completed":
        time.sleep(20)
        run = api(endpoint)
    require(run["conclusion"] == "success", "官方发布工作流失败，请查看上面的运行链接。")
    current = release()
    valid_feed(current, public)
    api(f"releases/{DRAFT}", update={"tag_name":TAG,"target_commitish":SHA,"draft":False,"prerelease":False,"make_latest":"true"})
    latest = api("releases/latest")
    require(latest["id"] == DRAFT and not latest["draft"] and not latest["prerelease"], "请检查最新正式版状态。")
    print("正式版已发布", latest["html_url"])

if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, IndexError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
