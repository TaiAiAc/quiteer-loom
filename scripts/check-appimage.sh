#!/usr/bin/env bash
# Run in Debian 13 with Xvfb, xwininfo and the GTK/WebKit system prerequisites.
set -euo pipefail
app=$(realpath "$1")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
"$app" --appimage-extract > /dev/null
export HOME="$tmp/home" XDG_RUNTIME_DIR="$tmp/run"
mkdir -m 700 "$HOME" "$XDG_RUNTIME_DIR"
xvfb-run -a bash -eu -o pipefail -c '
  ./squashfs-root/AppRun >app.log 2>&1 &
  pid=$!
  trap "kill $pid 2>/dev/null || true" EXIT
  for i in $(seq 1 60); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    if xwininfo -root -tree | grep -F "Quiteer Loom" >/dev/null; then
      echo "Desktop window opened on $(getconf GNU_LIBC_VERSION)"
      exit 0
    fi
    sleep 1
  done
  cat app.log >&2
  exit 1'
