#!/usr/bin/env bash
# Run in Debian 13 with Xvfb, xwininfo and the GTK/WebKit system prerequisites.
set -euo pipefail
app=$(realpath "$1")
tmp=$(mktemp -d)
cleanup() {
  # Portal processes can finish writing to the isolated HOME after D-Bus exits.
  for delay in 1 1 2 2; do
    if rm -rf -- "$tmp"; then return 0; fi
    sleep "$delay"
  done
  rm -rf -- "$tmp"
}
trap cleanup EXIT
cd "$tmp"
"$app" --appimage-extract > /dev/null
export HOME="$tmp/home" XDG_RUNTIME_DIR="$tmp/run"
mkdir -m 700 "$HOME" "$XDG_RUNTIME_DIR"
export LANG=C.UTF-8 LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1
xvfb-run -a dbus-run-session -- bash -eu -o pipefail -c '
  ./squashfs-root/AppRun >app.log 2>&1 &
  pid=$!
  trap "kill $pid 2>/dev/null || true; wait $pid 2>/dev/null || true" EXIT
  for i in $(seq 1 60); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    for win in $(xdotool search --onlyvisible --class "quiteer" 2>/dev/null || true); do
      dimensions=$(xdotool getwindowgeometry --shell "$win")
      eval "$dimensions"
      if (( WIDTH >= 800 && HEIGHT >= 500 )); then
        echo "Desktop window opened on $(getconf GNU_LIBC_VERSION)"
        exit 0
      fi
    done
    sleep 1
  done
  xwininfo -root -tree >&2
  cat app.log >&2
  exit 1'
