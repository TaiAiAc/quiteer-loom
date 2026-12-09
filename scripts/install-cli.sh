#!/usr/bin/env sh
# 一键安装 Quiteer Loom 的 Rust 原生 shadow-check CLI（macOS / Linux）
# 支持附加参数：--setup（安装后自动配置本机 AI 工具）与 --ui（安装后拉起桌面工作台）
# 用法：curl -fsSL https://raw.githubusercontent.com/TaiAiAc/quiteer-loom/main/scripts/install-cli.sh | sh -s -- --setup

set -eu

REPO="${SHADOW_REPO:-TaiAiAc/quiteer-loom}"
INSTALL_DIR="${SHADOW_INSTALL_DIR:-$HOME/.local/bin}"
AUTO_SETUP=0
AUTO_UI=0
PROJECT_DIR="$(pwd)"

while [ $# -gt 0 ]; do
  case "$1" in
    --setup) AUTO_SETUP=1 ;;
    --ui) AUTO_UI=1 ;;
    --project)
      shift
      PROJECT_DIR="${1:-$(pwd)}"
      ;;
  esac
  shift
done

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

if [ -d "$INSTALL_DIR/shadow-check" ]; then
  echo "安装失败：目标路径已是目录，请检查 $INSTALL_DIR/shadow-check" >&2
  exit 1
fi

URL="https://github.com/${REPO}/releases/latest/download/${ASSET}"
TMP_DIR="$(mktemp -d)"
stage=''
bin_stage=''
cleanup() {
  rm -rf "$TMP_DIR"
  if [ -n "$stage" ]; then rm -rf "$stage"; fi
  if [ -n "$bin_stage" ]; then rm -f "$bin_stage"; fi
}
trap cleanup EXIT

echo "正在从 GitHub Releases 下载 ${ASSET}..."
curl -fsSL "$URL" -o "${TMP_DIR}/${ASSET}"
tar -xzf "${TMP_DIR}/${ASSET}" -C "$TMP_DIR"

mkdir -p "$INSTALL_DIR"
# Publish complete immutable runtimes first. Older CLI processes and saved MCP
# commands may still refer to a previous build after the executable is upgraded.
if [ -d "$TMP_DIR/quiteer-loom-runtime" ]; then
  runtimes="$INSTALL_DIR/quiteer-loom-runtime"
  mkdir -p "$runtimes"
  runtimes="$(cd "$runtimes" && pwd -P)"
  for src in "$TMP_DIR"/quiteer-loom-runtime/*; do
    [ -f "$src/toolchain/dist/cli/daemon-cli.js" ] && [ -f "$src/toolchain/dist/mcp/server.js" ] || exit 1
    dst="$runtimes/${src##*/}"
    if [ -L "$dst" ]; then
      echo "运行时安装位置是符号链接，请检查目录: $dst" >&2
      exit 1
    fi
    if [ ! -d "$dst" ]; then
      stage="$(mktemp -d "$runtimes/.install-XXXXXX")"
      cp -R "$src" "$stage/"
      mv "$stage/${src##*/}" "$runtimes/" || [ -d "$dst" ]
      rm -rf "$stage"
      stage=''
    fi
    # The revision directory may already exist after a previous installation.
    # Restore missing files through same-filesystem renames; a running daemon
    # can keep using its unchanged files, even if this repair is interrupted.
    if ! diff -qr "$src" "$dst" >/dev/null; then
      # Never create a directory through an existing symlink, even when one of
      # its descendants is missing. find does not follow directory symlinks.
      find "$dst" -type l -exec sh -ec '
        for entry do
          if [ -d "$entry" ]; then echo "运行时包含目录链接，请检查: $entry" >&2; exit 1; fi
        done
      ' sh {} +
      stage="$(mktemp -d "$runtimes/.repair-XXXXXX")"
      (cd "$src" && find . ! -type d -exec sh -ec '
        dst=$1
        stage=$2
        shift 2
        for entry do
          target=$dst/${entry#./}
          if [ -L "$entry" ] || [ -L "$target" ]; then
            if [ -L "$entry" ] && [ -L "$target" ] && [ "$(readlink "$entry")" = "$(readlink "$target")" ]; then continue; fi
            if [ -e "$target" ] || [ -L "$target" ]; then
              echo "运行时链接与归档不符，请检查: $target" >&2
              exit 1
            fi
          elif [ -f "$target" ] && cmp -s "$entry" "$target"; then
            continue
          fi
          if [ -e "$target" ] && [ ! -f "$target" ]; then
            echo "运行时目标不是文件，请检查: $target" >&2
            exit 1
          fi
          parent=${target%/*}
          mkdir -p "$parent"
          cp -pP "$entry" "$stage/file"
          mv -f "$stage/file" "$target"
        done
      ' sh "$(cd "$dst" && pwd -P)" "$stage" {} +)
      rm -rf "$stage"
      stage=''
    fi
  done
fi
bin_stage="$(mktemp "$INSTALL_DIR/.shadow-check-XXXXXX")"
cp "${TMP_DIR}/shadow-check" "$bin_stage"
chmod +x "$bin_stage"
mv -f "$bin_stage" "${INSTALL_DIR}/shadow-check"
bin_stage=''
if [ -f "${TMP_DIR}/loom" ]; then
  bin_stage="$(mktemp "$INSTALL_DIR/.loom-XXXXXX")"
  cp "${TMP_DIR}/loom" "$bin_stage"
  chmod +x "$bin_stage"
  mv -f "$bin_stage" "${INSTALL_DIR}/loom"
  bin_stage=''
fi

echo "安装完成: ${INSTALL_DIR}/shadow-check"

if [ "$AUTO_SETUP" = "1" ]; then
  "${INSTALL_DIR}/shadow-check" setup all --project "$PROJECT_DIR"
else
  echo "手动接入可能仍指向旧运行时。请检查现有自定义配置，按需在项目根目录运行 shadow-check setup codex --project . --no-rules，然后重启对应客户端。其他客户端可替换 codex。"
fi

if [ "$AUTO_UI" = "1" ]; then
  "${INSTALL_DIR}/shadow-check" ui --project "$PROJECT_DIR"
fi

case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *) echo "提示: 请将 ${INSTALL_DIR} 加入你的 PATH（例如 export PATH=\"\$HOME/.local/bin:\$PATH\"）" ;;
esac
