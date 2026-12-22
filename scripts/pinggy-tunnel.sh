#!/usr/bin/env bash
# Free TCP tunnel for a local Minecraft server via Pinggy (https://pinggy.io).
#
# Pinggy's anonymous TCP tunnel needs no account and no router setup. A free
# tunnel lasts 60 minutes and gets a new address each time it is opened; the
# current address is printed (and appended) to the tunnel log so `status` /
# the online test can find it.
#
# Usage:
#   scripts/pinggy-tunnel.sh                 # tunnel the port in server/mc-local.json (25566 by default)
#   MC_PORT=25565 scripts/pinggy-tunnel.sh   # a specific local port
#   MC_TUNNEL_LOG=/path/file scripts/pinggy-tunnel.sh
#
# Run it under PM2 (pm2 start scripts/pinggy-tunnel.sh --name mc-tunnel) so a
# dropped tunnel restarts by itself.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
LOG=${MC_TUNNEL_LOG:-"$HOME/minecraft-pinggy-tunnel.log"}

if [ -z "${MC_PORT:-}" ]; then
  MC_PORT=$(node -e '
    try { const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (Number.isInteger(c.port)) process.stdout.write(String(c.port)); } catch {}
  ' "$ROOT/server/mc-local.json" 2>/dev/null)
fi
MC_PORT=${MC_PORT:-25566}

exec ssh \
  -o StrictHostKeyChecking=no \
  -o UserKnownHostsFile=/dev/null \
  -o PreferredAuthentications=none \
  -o NumberOfPasswordPrompts=0 \
  -o ServerAliveInterval=30 \
  -o ServerAliveCountMax=3 \
  -o ExitOnForwardFailure=yes \
  -p 443 -R "0:localhost:$MC_PORT" tcp@a.pinggy.io < /dev/null 2>&1 \
  | sed -u -E 's/\x1b\[[0-9;?]*[A-Za-z]//g' \
  | tee -a "$LOG"
