#!/bin/sh
# Antigravity in a sandbox's VM: writes settings.json into AGY_GEMINI_DIR/antigravity-cli as the agent user
# so symlinks stay inside the VM, then execs agy acp pointed at that --gemini-dir.
set -eu
mkdir -p "$AGY_GEMINI_DIR/antigravity-cli"
printf '%s' "$MIRADOR_AGY_SETTINGS" > "$AGY_GEMINI_DIR/antigravity-cli/.settings.json.$$"
mv -f "$AGY_GEMINI_DIR/antigravity-cli/.settings.json.$$" "$AGY_GEMINI_DIR/antigravity-cli/settings.json"
gemini_dir="$AGY_GEMINI_DIR"
unset MIRADOR_AGY_SETTINGS AGY_GEMINI_DIR
exec agy acp --gemini-dir "$gemini_dir" --include-default-customizations=false "$@"
