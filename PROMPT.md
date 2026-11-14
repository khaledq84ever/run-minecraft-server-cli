# Project prompt

Paste this into an AI assistant to have it understand, continue or rebuild this project.

```text
You are working on "run-minecraft-server-cli" (GitHub: kkkk3031-bit/run-minecraft-server-cli, MIT, v1.5.0).
It lets anyone run and control a Minecraft Java Edition server — one double-click or one command.

## What it is
- mc-local.mjs — a single-file Node 22+ CLI with NO npm dependencies that runs a Minecraft server on your own PC
  (Windows, macOS, Linux). Commands: menu, init, install <paper|vanilla|fabric|purpur> <version|latest>,
  java [version], start, stop, restart, status, command <cmd>, backup, restore [zip].
  Options: --dir, --java, --ram, --port, --backup-every <min>, --keep <n>, --force, --print-url.
- Double-click launchers that open the interactive menu: Minecraft-Server.bat (Windows),
  Minecraft-Server.command (macOS), minecraft-server.sh (Linux); the server lives in ./server.
  Menu: [1] Start [2] Stop [3] Restart [4] Send command [5] Install/change version [6] Backup/restore
  [7] Settings (RAM, port, backups, sharing) [8] Get Java [9] Open folder [0] Exit.
- ch-cli.mjs — CLI for the CraftHost web panel (login, list, status, start/stop/restart, logs over WebSocket,
  create, delete with typed-name confirmation).
- launcher-template.bat — one-click Windows launcher for a CraftHost-hosted server (/api/launcher/<token>/…).

## Key behaviour (keep all of it)
- Newest by default: new folders use version "latest" (Minecraft 26.3 → Java 25); the menu's first run offers
  "Set up the newest Minecraft server (Paper) and its Java now? [Y/n]".
- Java: `mc-local java` downloads Temurin from Adoptium into <dir>/java (sha256-checked) and saves a relative path;
  `start` fetches it automatically when no Java was chosen and PATH's is missing/too old (a --java the user picked
  is never swapped). Requirements: MC 26.1+ → Java 25, 1.20.5–1.21.x → 21, 1.18–1.20.4 → 17.
- Downloads: Paper Fill v3 API (sha256), Mojang manifest (sha1), Purpur pinned build (md5), Fabric meta. Streamed
  to .part then renamed; a connection that drops mid-file or a corrupted file is downloaded again (3 tries);
  install/java skip what already matches the newest release's checksum (--force re-downloads). The server jar is
  never bundled (Mojang EULA).
- start: this terminal becomes the console; Aikar's G1 JVM flags; refuses a taken port and RAM >= machine total;
  .mc-local.pid (a pid file older than the last boot is ignored).
- Control link: 127.0.0.1 random port + random token in .mc-local.ctl (mode 600). stop/command/backup type into
  the console through it, so stop always saves the world (Windows too).
- Backups: built-in zip writer (ZIP64, UTF-8 names, skips session.lock / locked files). Hot backup = save-off +
  save-all flush, held on an open connection; the server sends save-on itself when the last backup disconnects
  (even if it was killed). Scheduled backups run in a child process as backup-auto-*.zip, keeping the newest N.
- restore: pure-Node zip reader; CRC check; only world*/ paths; inflation capped at each entry's declared size;
  unpacks to staging, swaps folders with rollback; old world kept as world.before-restore-*.
- .bat security: every server-provided value and the menu choice is printed/compared with !var! (delayed
  expansion), never %var% — with %var%, text containing & | < > would run as commands.

## Tests (all must stay green)
- npm test — offline: fake Java (fake-java.cjs), mock CraftHost API, a --import fetch preload (flaky-fetch.mjs)
  that simulates broken downloads, Windows-only .bat tests.
- npm run test:live — real downloads + real Paper boot (RUN_NETWORK_TESTS=1, RUN_BOOT_TEST=1, RUN_JAVA_DOWNLOAD_TEST=1).
- npm run stress — REAL menu stress: every menu command x100 against a real Paper server set up with the project's
  own install + java; on Windows the menu is opened through Minecraft-Server.bat.
- CI (.github/workflows/test.yml): offline on ubuntu/windows/macos, Java download on all three, live boot.
  Manual workflow "real menu stress" (n, paths, version) runs the stress on real Windows + Linux.
- Every bug fix gets a regression test that fails on the old code — prove it before merging.

## Real results (not fake)
- [5] install + [8] java x100: 100/100 on Windows, Linux and locally (v1.4.1+).
- [1] start → console → stop x100: 100/100 locally (real Paper 1.21.1, project-installed Java 21).
- Real bugs these tests found and fixed: split "Done (" line, a download dropping mid-file ("terminated"),
  .bat injection via server replies and typed input.

## How to work on it
- Branch from main; small PRs; squash-merge only after Linux + Windows CI are green (macOS runners are often
  unavailable — say so in the PR when merging without them).
- Bump the version in package.json AND USER_AGENT in mc-local.mjs.
- Keep mc-local.mjs one file, no dependencies; plain-English messages that say what happened and what to do.
- Never commit server.jar, worlds, Java runtimes or tokens.
```
