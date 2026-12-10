#!/bin/sh
# Turn Master App auto-updates on or off.
#
# Installs a LaunchAgent that runs scripts/mastercode-autoupdate.sh when the
# local main branch changes and every five minutes.
#
# Usage: scripts/mastercode-autoupdate-agent.sh [install|uninstall|status]
set -eu

label="com.mastercode.autoupdate"
plist="$HOME/Library/LaunchAgents/$label.plist"
repo="${MASTERCODE_REPO:-$HOME/mastercode}"
script="$repo/scripts/mastercode-autoupdate.sh"
log="$HOME/Library/Logs/mastercode-autoupdate.log"
domain="gui/$(id -u)"

case "${1:-install}" in
  install)
    mkdir -p "$HOME/Library/LaunchAgents"
    cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$script</string></array>
  <key>WatchPaths</key><array><string>$repo/.git/refs/heads/main</string><string>$repo/.git/packed-refs</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>ProcessType</key><string>Background</string>
  <key>AbandonProcessGroup</key><true/>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>$log</string>
  <key>StandardErrorPath</key><string>$log</string>
</dict>
</plist>
EOF
    launchctl bootout "$domain/$label" 2>/dev/null || true
    launchctl bootstrap "$domain" "$plist"
    echo "Auto-update on. Log: $log"
    ;;
  uninstall)
    launchctl bootout "$domain/$label" 2>/dev/null || true
    rm -f "$plist"
    echo "Auto-update off."
    ;;
  status)
    launchctl print "$domain/$label" 2>/dev/null | grep -E "state|last exit" || echo "Auto-update is off."
    ;;
  *)
    echo "Usage: $0 [install|uninstall|status]" >&2
    exit 2
    ;;
esac
