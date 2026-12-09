#!/bin/sh
# Build Master Code, sign it with the shared local "Personal" certificate, and
# install it to /Applications.
#
# A stable signature keeps the app's identity the same across rebuilds, so macOS
# Keychain "Always Allow" choices stay. An ad hoc signature changes every build,
# and macOS then asks for the password again after each install.
#
# Usage: scripts/install-mastercode.sh [--skip-build]
set -eu

repo_root=$(cd "$(dirname "$0")/.." && pwd)
identity="${MASTERCODE_SIGN_IDENTITY:-Personal}"
app_name="Master Code"
target="/Applications/$app_name.app"

export PATH="$HOME/.local/share/vite-plus/js_runtime/node/26.14.0/bin:$HOME/.local/share/vite-plus/package_manager/pnpm/12.26.0/pnpm/bin:$HOME/.local/share/vite-plus/bin:$PATH"

cd "$repo_root"

if [ "${1:-}" != "--skip-build" ]; then
  pnpm run dist:desktop:dmg:arm64
fi

zip=$(ls -t release/*-arm64.zip | head -n 1)
stage="release/install-stage"
rm -rf "$stage"
mkdir -p "$stage"
ditto -x -k "$zip" "$stage"

if ! security find-certificate -c "$identity" >/dev/null 2>&1; then
  echo "Signing certificate \"$identity\" is missing from the keychain." >&2
  echo "See docs/fork/local-signing.md to create it." >&2
  exit 1
fi

# codesign sometimes fails once with errSecInternalComponent; a retry succeeds.
codesign --force --deep --sign "$identity" "$stage/$app_name.app" ||
  { sleep 2; codesign --force --deep --sign "$identity" "$stage/$app_name.app"; }
codesign --verify --deep --strict "$stage/$app_name.app"

# The build can delete tracked fixtures under .repos; put them back.
git checkout -- .repos 2>/dev/null || true

# An agent running inside Master Code dies when the app quits, so the swap and
# relaunch run detached and finish on their own.
log="$HOME/Library/Logs/mastercode-install.log"
nohup perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' sh -c '
  osascript -e "quit app \"$1\"" >/dev/null 2>&1 || true
  sleep 3
  rm -rf "$2"
  ditto "$3" "$2"
  rm -rf "$4"
  open -a "$2"
  echo "$(date) Installed $2, signed by $5."
' mastercode-install "$app_name" "$target" "$stage/$app_name.app" "$repo_root/$stage" "$identity" >>"$log" 2>&1 &

echo "Built and signed. Master Code will quit, update, and reopen in a few seconds (log: $log)."
