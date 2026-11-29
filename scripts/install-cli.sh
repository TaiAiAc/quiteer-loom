#!/usr/bin/env sh
# 一键安装 Quiteer Loom 的 Rust 原生 shadow-check CLI（macOS / Linux）
# 用法：SHADOW_REPO="Quiteer/quiteer-loom" sh install-cli.sh

set -eu

REPO="${SHADOW_REPO:-Quiteer/quiteer-loom}"
INSTALL_DIR="${SHADOW_INSTALL_DIR:-$HOME/.local/bin}"

OS="$(uname -s)"
ARCH="$(uname -m)"

case "$OS-$ARCH" in
  Darwin-arm64) ASSET="shadow-check-macos-arm64.tar.gz" ;;
  Darwin-x86_64) ASSET="shadow-check-macos-x64.tar.gz" ;;
  Linux-x86_64) ASSET="shadow-check-linux-x64.tar.gz" ;;
  *)
    echo "暂不支持当前平台: $OS-$ARCH，请使用 cargo build --release -p shadow-check 本地编译。" >&2
    exit 1
    ;;
esac

URL="https://github.com/${REPO}/releases/latest/download/${ASSET}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "正在从 GitHub Releases 下载 ${ASSET}..."
curl -fsSL "$URL" -o "${TMP_DIR}/${ASSET}"
tar -xzf "${TMP_DIR}/${ASSET}" -C "$TMP_DIR"

mkdir -p "$INSTALL_DIR"
mv "${TMP_DIR}/shadow-check" "${INSTALL_DIR}/shadow-check"
chmod +x "${INSTALL_DIR}/shadow-check"

echo "安装完成: ${INSTALL_DIR}/shadow-check"
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *) echo "提示: 请将 ${INSTALL_DIR} 加入你的 PATH（例如 export PATH=\"\$HOME/.local/bin:\$PATH\"）" ;;
esac
