#!/usr/bin/env bash
# Install a packed mdmem tarball into a temporary prefix and run it under Node
# alone: no bun on PATH. Usage: scripts/smoke-node.sh <gillesdandrea-mdmem-*.tgz>
set -euo pipefail

tarball=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
version=$(tar -xzOf "$tarball" package/package.json | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).version")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# A PATH holding node and npm alone, wherever they are installed, and never bun.
mkdir -p "$work/nodebin" "$work/home" "$work/prefix" "$work/project"
real_node=$(command -v node)
npm_cli="$(npm root -g)/npm/bin/npm-cli.js"
printf '#!/bin/sh\nexec "%s" "$@"\n' "$real_node" >"$work/nodebin/node"
printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$real_node" "$npm_cli" >"$work/nodebin/npm"
chmod +x "$work/nodebin/node" "$work/nodebin/npm"
export HOME="$work/home"
export PATH="$work/prefix/bin:$work/nodebin:/usr/bin:/bin"

if command -v bun >/dev/null; then
  echo "bun is on PATH ($(command -v bun)): the smoke must run on Node alone" >&2
  exit 1
fi
npm install -g --prefix "$work/prefix" "$tarball" >/dev/null

fail() { echo "smoke: $1" >&2; exit 1; }
expect_contains() { # <label> <haystack> <needle>
  case "$2" in *"$3"*) ;; *) fail "$1: expected '$3' in:
$2" ;; esac
}

cd "$work/project"
# -V names the commit the tarball was packed from and the day it was built.
version_line=$(mdmem -V)
[[ $version_line =~ ^mdmem\ ${version//./\\.}\ \([0-9a-f]{7,}\ [0-9]{4}-[0-9]{2}-[0-9]{2}\)$ ]] ||
  fail "-V: expected 'mdmem $version (<commit> <date>)', got: $version_line"
# --version --json gives the same version, commit and date as the -V line.
version_json=$(mdmem --version --json | node -p "const v = JSON.parse(require('fs').readFileSync(0, 'utf8')); \`\${v.schema} mdmem \${v.version} (\${v.commit} \${v.built})\`")
[ "$version_json" = "mdmem.version/1 $version_line" ] ||
  fail "--version --json: expected 'mdmem.version/1 $version_line', got: $version_json"
mdmem help >/dev/null
# Bare, mdmem prints its help on stderr and exits 2.
set +e; mdmem 2>/dev/null; bare=$?; set -e
[ "$bare" -eq 2 ] || fail "bare mdmem: expected exit 2, got $bare"
added=$(mdmem add --type feedback --name from-flag --description "Body from --body" --body "Flag body.")
expect_contains "add --body" "$added" "Saved from-flag.md"
piped=$(printf 'Piped body.\n' | mdmem add --type feedback --name from-stdin --description "Body from stdin")
expect_contains "add from stdin" "$piped" "Saved from-stdin.md"
expect_contains "read" "$(mdmem read from-stdin)" "Piped body."
expect_contains "read --json" "$(mdmem read from-stdin --json | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).schema")" "mdmem.read/1"
# No agent is wired under this HOME, so status exits 3.
set +e; status=$(mdmem status); status_code=$?; set -e
expect_contains "status" "$status" "Store: home"
[ "$status_code" -eq 3 ] || fail "status: expected exit 3, got $status_code"
expect_contains "status next" "$status" "→ mdmem setup <agent>…"
set +e; status_json=$(mdmem status --json); set -e
expect_contains "status --json" "$(printf '%s' "$status_json" | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).outcome")" "not-set-up"
expect_contains "list --json" "$(mdmem list --json | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).items.length")" "2"
mdmem doctor >/dev/null
# setup writes only under this HOME: the stub carries the skill's description, read from the bundled SKILL.md.
expect_contains "setup --dry-run" "$(mdmem setup claude --dry-run)" "skill created    ~/.claude/skills/mdmem/SKILL.md"
mdmem setup claude >/dev/null
expect_contains "setup stub" "$(cat "$HOME/.claude/skills/mdmem/SKILL.md")" "description: Save and recall"
mdmem setup claude --check >/dev/null || fail "setup --check: expected exit 0 after setup"
payload='{"session_id":"smoke","hook_event_name":"SessionStart","source":"startup","cwd":"'"$PWD"'"}'
expect_contains "hook index" "$(printf '%s\n' "$payload" | mdmem hook claude index)" "from-stdin.md"
# The command the hooks setup writes run, under Claude Code's former name (claude-code until 1.0).
expect_contains "setup hook command" "$(cat "$HOME/.claude/settings.json")" "mdmem hook claude-code index --global"
expect_contains "hook former name" "$(printf '%s\n' "$payload" | mdmem hook claude-code index)" "from-stdin.md"
init='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}'
answer=$(printf '%s\n' "$init" | mdmem mcp 2>/dev/null)
expect_contains "mcp initialize" "$answer" "\"serverInfo\":{\"name\":\"mdmem\",\"version\":\"$version\"}"
echo "smoke: mdmem $version runs on $(node --version) from $tarball"
