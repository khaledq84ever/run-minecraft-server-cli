#!/bin/sh
# Minecraft Server menu for Linux and macOS:  ./minecraft-server.sh
# Runs a server on THIS computer; its files live in ./server next to this script.
# Needs Node.js 22+. Java is downloaded for you from the menu if it's missing.
cd "$(dirname "$0")" || exit 1
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin" # Homebrew, when opened from Finder

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22 or newer is needed to run the server menu."
  case "$(uname -s)" in
    Darwin) echo "Install it from https://nodejs.org (or: brew install node), then run this again." ;;
    *)      echo "Install it from https://nodejs.org or your package manager, then run this again." ;;
  esac
  exit 1
fi
if ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)'; then
  echo "Node.js $(node --version) is too old; version 22 or newer is needed: https://nodejs.org"
  exit 1
fi

# ./minecraft-server.sh          the menu
# ./minecraft-server.sh --start  straight into the server console (no menu)
exec node ./mc-local.mjs menu ${1:+--start} --dir "$(pwd)/server"
