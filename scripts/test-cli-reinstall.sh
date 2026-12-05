#!/bin/sh
# Run against a native archive. Only curl is replaced with a local download.
set -eu
archive="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
installer="$(cd "$(dirname "$0")" && pwd)/install-cli.sh"
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/download" "$root/home" "$root/project"
cat > "$root/download/curl" <<'CURL'
#!/bin/sh
set -eu
while [ "$1" != -o ]; do shift; done
cp "$LOOM_TEST_ARCHIVE" "$2"
CURL
chmod +x "$root/download/curl"
export HOME="$root/home" SHADOW_INSTALL_DIR="$root/install dir" LOOM_TEST_ARCHIVE="$archive"
export PATH="$root/download:$PATH" XDG_CACHE_HOME="$HOME/cache" XDG_CONFIG_HOME="$HOME/config"
cd "$root/project"
mkdir -p "$SHADOW_INSTALL_DIR/shadow-check"
touch "$SHADOW_INSTALL_DIR/shadow-check/sentinel"
if sh "$installer" > "$root/blocked.log" 2>&1; then exit 1; fi
grep -F "$SHADOW_INSTALL_DIR/shadow-check" "$root/blocked.log"
test "$(ls -A "$SHADOW_INSTALL_DIR/shadow-check")" = sentinel
rm "$SHADOW_INSTALL_DIR/shadow-check/sentinel"
rmdir "$SHADOW_INSTALL_DIR/shadow-check"
sh "$installer"
cli="$SHADOW_INSTALL_DIR/shadow-check"
set -- "$SHADOW_INSTALL_DIR"/quiteer-loom-runtime/*/toolchain
runtime=$1
node="$runtime/bin/node"
verify() {
  "$cli" doctor --json | "$node" -e 'const d=JSON.parse(require("fs").readFileSync(0)); if (!d.daemonRuntime || !d.mcpRuntime) process.exit(1)'
  "$cli" workspaces list | "$node" -e 'require("assert/strict").deepEqual(JSON.parse(require("fs").readFileSync(0)), [])'
}
verify
inode="$(ls -i "$node" | awk '{print $1}')"
for run in 1 2; do
  rm "$runtime/dist/cli/daemon-cli.js" "$runtime/dist/mcp/server.js"
  sh "$installer"
  verify
  test "$inode" = "$(ls -i "$node" | awk '{print $1}')"
done
test -z "$(ls -A)"
echo "Two same-revision reinstalls restored CLI and MCP; healthy Node and test project preserved."
