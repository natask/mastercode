#!/bin/sh
# Rebuild and reinstall Master App when the local main branch moves.
#
# Runs from a LaunchAgent (scripts/mastercode-autoupdate-agent.sh). It builds
# from a separate clean checkout of main, so uncommitted work in ~/mastercode
# never ships. scripts/install-mastercode.sh does the build, signs with the
# "Personal" certificate and swaps the app; ~/.t3/userdata is never touched.
#
# It waits until main has been still for MASTERCODE_AUTOUPDATE_QUIET seconds,
# so a burst of merges installs once. Create $state_dir/hold to pause updates.
set -eu

repo="${MASTERCODE_REPO:-$HOME/mastercode}"
release="${MASTERCODE_RELEASE_CHECKOUT:-$HOME/mastercode-release}"
quiet="${MASTERCODE_AUTOUPDATE_QUIET:-300}"
state_dir="$HOME/Library/Application Support/Master App Updater"
app="/Applications/Master App.app"

export PATH="$HOME/.cargo/bin:$HOME/.local/share/vite-plus/js_runtime/node/26.14.0/bin:$HOME/.local/share/vite-plus/package_manager/pnpm/12.26.0/pnpm/bin:$HOME/.local/share/vite-plus/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

mkdir -p "$state_dir"
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

[ -e "$state_dir/hold" ] && exit 0

lock="$state_dir/lock"
if ! mkdir "$lock" 2>/dev/null; then
  pid=$(cat "$lock/pid" 2>/dev/null || true)
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then exit 0; fi
  rm -rf "$lock"
  mkdir "$lock"
fi
echo $$ >"$lock/pid"
trap 'rm -rf "$lock"' EXIT

main=$(git -C "$repo" rev-parse --verify --quiet refs/heads/main) || { log "no main branch in $repo"; exit 1; }
short=$(printf %.12s "$main")

installed=$(node -e '
  const fs = require("fs");
  try {
    const fd = fs.openSync(process.argv[1], "r");
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const json = Buffer.alloc(head.readUInt32LE(12));
    fs.readSync(fd, json, 0, json.length, 16);
    const entry = JSON.parse(json.toString()).files["package.json"];
    const body = Buffer.alloc(entry.size);
    fs.readSync(fd, body, 0, entry.size, 8 + head.readUInt32LE(4) + Number(entry.offset));
    process.stdout.write(JSON.parse(body.toString()).t3codeCommitHash ?? "");
  } catch {}
' "$app/Contents/Resources/app.asar")

[ "$installed" = "$short" ] && exit 0
[ "$(cat "$state_dir/failed" 2>/dev/null)" = "$main" ] && exit 0

# Debounce: remember when this main commit was first seen.
now=$(date +%s)
seen_sha= seen_at=0
[ -f "$state_dir/seen" ] && read -r seen_sha seen_at <"$state_dir/seen"
if [ "$seen_sha" != "$main" ]; then
  echo "$main $now" >"$state_dir/seen"
  log "main moved to $short (installed ${installed:-none}); waiting ${quiet}s for it to settle"
  exit 0
fi
[ $((now - seen_at)) -lt "$quiet" ] && exit 0

if [ ! -e "$release/.git" ]; then
  git -C "$repo" worktree add --detach "$release" "$main"
fi
git -C "$release" checkout --quiet --force --detach "$main"
git -C "$release" clean -fdq

log "building $short"
if (cd "$release" && pnpm install --frozen-lockfile && MASTERCODE_REOPEN=if-running scripts/install-mastercode.sh); then
  rm -f "$state_dir/failed"
  log "installed $short"
else
  echo "$main" >"$state_dir/failed"
  log "build of $short failed; will retry when main moves"
  exit 1
fi
