#!/bin/sh
# macOS: double-click in Finder to open the Minecraft Server menu in Terminal.
exec "$(dirname "$0")/minecraft-server.sh" "$@"
