#!/bin/sh
# Codex in a sandbox's VM, as codex-acp starts it: writes config.toml, placeholder auth.json, and optional models.json
# into CODEX_HOME as the agent user so symlinks stay inside the VM, then execs Codex on Mirador's Node.js.
# models.json comes as gzip in base64, as Linux takes no variable over 128 KiB and a model catalog can be larger.
set -eu
mkdir -p "$CODEX_HOME"
node="$MIRADOR_CODEX_NODE"
given() {
  printf '%s' "$2" > "$CODEX_HOME/.$1.$$"
  mv -f "$CODEX_HOME/.$1.$$" "$CODEX_HOME/$1"
}
given config.toml "$MIRADOR_CODEX_CONFIG"
given auth.json "$MIRADOR_CODEX_AUTH"
if [ -n "${MIRADOR_CODEX_CATALOG:-}" ]; then
  "$node" -e 'process.stdout.write(require("node:zlib").gunzipSync(Buffer.from(process.env.MIRADOR_CODEX_CATALOG, "base64")))' > "$CODEX_HOME/.models.json.$$"
  mv -f "$CODEX_HOME/.models.json.$$" "$CODEX_HOME/models.json"
fi
codex="$(command -v codex)"
unset MIRADOR_CODEX_CONFIG MIRADOR_CODEX_AUTH MIRADOR_CODEX_CATALOG MIRADOR_CODEX_NODE
if head -n 1 "$codex" | grep -q '^#!.*node'; then
  exec "$node" "$codex" "$@"
fi
exec "$codex" "$@"
