# Project prompt

Paste this into an AI assistant to have it understand, continue or rebuild this project.

```text
You are working on "run-minecraft-server-cli" (GitHub: khaledq84ever/run-minecraft-server-cli, MIT; the version is in package.json).
It lets anyone run and control a Minecraft Java Edition server — one double-click or one command.

## What it is
- mc-local.mjs — a single-file Node 22+ CLI with NO npm dependencies that runs a Minecraft server on your own PC
  (Windows, macOS, Linux). Commands: menu, init, install <paper|vanilla|fabric|purpur|forge|neoforge> <version|latest>,
  java [version], start, stop, restart, status, command <cmd>, backup, restore [zip], update,
  mods [list | off|on|remove <number or name>].
  Options: --dir, --java, --ram, --port, --share on|off, --backup-every <min>, --keep <n>, --lang en|ar, --force,
  --print-url.
- Double-click launchers that open the interactive menu: Minecraft-Server.bat (Windows),
  Minecraft-Server.command (macOS), minecraft-server.sh (Linux); the server lives in ./server.
  Menu: [1] Start [2] Stop [3] Restart [4] Send command [5] Install/change version [6] Backup/restore
  [7] Settings (RAM, port, backups, sharing, restarts) [8] Get Java [9] Open folder [P] Players (whitelist, ops)
  [G] Game settings (motd, difficulty, gamemode, max players, pvp, view/simulation distance, hardcore, online mode)
  [W] Worlds (list, create [--seed/--type], switch, rename, delete — kept aside, never destroyed)
  [U] Update to the newest (backs up first) [L] Arabic/English [0] Exit; [M] Mods appears only on a
  Fabric/Forge/NeoForge server; [R] Repair settings appears only when
  mc-local.json is broken (the menu shows the problem and stays open; [R] or `mc-local init` keeps what can still be read and copies the old file to mc-local.json.bad-<time>).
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
  never bundled (Mojang EULA). The EULA is never accepted for the user: init writes eula.txt only with --accept-eula;
  start refuses without it (a plain-word message with the link); the menu asks [y/N] before the first start.
- start: this terminal becomes the console; Aikar's G1 JVM flags; refuses a taken port and RAM >= machine total;
  .mc-local.pid (a pid file older than the last boot is ignored).
- Sharing: --share on (saved) opens a free bore.pub tunnel when the server is ready and prints
  "Friends anywhere can join: bore.pub:NNNNN"; the pinned bore release is sha256-checked, unpacked beside its
  target and moved in whole; the address lives in .mc-local.share while the server runs. The menu's first run
  and [7] Settings ask about it.
- Settings: mc-local.json is checked when read; a value of the wrong kind is named with the command that sets
  it again, and that command still works while the saved value is bad. The file is written to a temp file and
  renamed. Unknown options and extra positional arguments are errors.
- Leftovers of killed runs are removed: backup-*.zip.part (15 min old), .restore-* (1 h old),
  java/jre-N.new-<pid>, dead <file>.<pid>.part downloads; installs hold a per-folder lock (.mc-local.install).
- Control link: 127.0.0.1 random port + random token in .mc-local.ctl (mode 600). stop/command/backup type into
  the console through it, so stop always saves the world (Windows too).
- Backups: built-in zip writer (ZIP64, UTF-8 names, skips session.lock / locked files). Hot backup = save-off +
  save-all flush, held on an open connection; the server sends save-on itself when the last backup disconnects
  (even if it was killed). Scheduled backups run in a child process as backup-auto-*.zip, keeping the newest N.
- restore: pure-Node zip reader; CRC check; only world*/ paths; inflation capped at each entry's declared size;
  unpacks to staging, swaps folders with rollback; old world kept as world.before-restore-*.
- .bat security: every server-provided value and the menu choice is printed/compared with !var! (delayed
  expansion), never %var% — with %var%, text containing & | < > would run as commands. Never pipe such a value either
  ("echo !var!| clip" re-parses it in a second cmd): write it to a file and redirect. A literal ! is written ^^!.
- ch-cli: options a command does not have, or without a value, are errors; ids copied from `list` with their …
  work; non-JSON error replies are reported by HTTP status.

- Forge/NeoForge: installer from maven (sha1), run with --installServer inside the folder (relative names only),
  output in logs/mc-local-<type>-install.log; settings switch only once libraries/…/unix_args.txt (win_args.txt on
  Windows) exists, so a failed install leaves the working server. start runs `java <flags> @<args file> nogui`.
  NeoForge = newest stable build for that Minecraft (21.1.x → 1.21.1, 26.3.0.x → 26.3); Forge = recommended, else
  latest, from promotions_slim.json, Minecraft 1.17+. The loader version is saved as "loader".
- update: refuses while running; no-op when already newest; backs the worlds up FIRST (a failed backup stops it);
  then the newest jar of the same type; then the Java it needs when mc-local manages Java (none chosen or <dir>/java).
- [W] Worlds: `mc-local worlds [new <name> --seed --type | use <name> | rename <old> <new> | delete <name> --yes]`.
  A world is level-name (server.properties, default world) plus <name>_nether and <name>_the_end; worldFolders() finds
  them by their level.dat, so any level-name works. new/use/rename/delete refuse while the server runs (it holds the
  world open and rewrites server.properties). new only writes level-name/level-type (minecraft:… names)/level-seed —
  Minecraft builds the world at the next start, mc-local never generates one. Names: 1-32 of [A-Za-z0-9_-], so they are
  safe folder names. delete never destroys: the folders move into deleted-<name>-<time>/, it refuses the active world,
  and the CLI needs the typed name (the menu asks for it) or --yes.
- backup covers every world folder in the folder (worldFolders()), so a second world is not silently left out; restore
  accepts any safe top-level folder that holds a level.dat in the archive (still refusing server.jar, mods/, .. and
  absolute paths), and its newer-Minecraft check compares the active level-name's level.dat.
- [P] Players: whitelist on/off (server.properties while stopped, console command while running); add/remove/op/deop
  only while running; names must be 3-16 of [A-Za-z0-9_] so typed text can't add a second command.
- [G] Game settings: GAME_SETTINGS (mc-local.mjs) drives one screen for motd, difficulty, gamemode, max-players, pvp,
  view-distance, simulation-distance, hardcore and online-mode. gameValue() checks every answer before anything is
  written (choice, 1-1000, 3-32, on/off, or a motd through motdLine(); a bad one changes nothing and names what is
  allowed). The motd is shown unescaped; Java escapes are written back. While the server runs, only difficulty is live
  (a console command, after the file is written) — the other eight are refused with "Stop the server first", because a
  running server holds them in memory and rewrites server.properties. online-mode off and hardcore on warn first.
- mods / [M]: lists mods/ (*.jar = on, *.jar.disabled = off — loaders skip it; checked on a real Fabric 26.3 server
  with Fabric API: 42 mods loaded on, 4 off); off/on renames, remove deletes (the menu asks [y/N] first). A mod is
  picked by its list number or a name that is in mods/, so a typed path can't reach another file. Changes are refused
  while the server runs (it loads mods at start; Windows locks the files). Paper/Purpur/vanilla get "use plugins/".
- Self-healing, all inside `start` (each also in the menu: [7] Settings → "More settings"):
  - crash auto-restart (5 s / 30 s / 2 min, gives up after 3 in 10 min; `--auto-restart on|off`); crashCause() turns
    the log + crash report into plain advice;
  - `--start-timeout <min>` (default 10, Forge/NeoForge 20, 0 = none): a server that never prints "Done (" is stopped
    the saving way and the likely cause is named;
  - `--watchdog on|off` (default on): quiet 2 min → `list`; silent 5 min → thread dump in logs/hang-*.txt, ended,
    started again;
  - `--restart-daily HH:MM|off`: chat warnings 5 min / 1 min / 10 s before, saving stop, start again; a time missed
    (still starting, computer asleep) is skipped, never a restart nobody was warned of;
  - `update --when-empty` (menu [U] while running): nobody is kicked; players are told in chat; once nobody was on
    for a minute it saves, updates (backup first) and starts again in the same window; `update --cancel` drops it.
    The waiting version is in .mc-local.update while the server runs.
- State files that can't be deleted (Windows antivirus lock, read-only folder) are emptied instead; every reader
  treats an empty file as none, so a cancelled update or a finished run is never shown as still there.
- Damaged mc-local.json (cut off, bad hand edit): `init` or menu [R] repairs it, keeping what can be read; the old
  file is copied to mc-local.json.bad-<time>. `--motd` sets the server-list name (asked at first run, neutral default).
- Works without internet once installed: start/stop/status/command/backup/restore/menu make no network call;
  sharing waits for the internet and opens the tunnel when it is back.
- Install lock (.mc-local.install) counts only if written since this boot AND its pid is an mc-local run, so a lock
  left by a killed install never blocks for good.
- Download fallback: Java from Adoptium's GitHub releases when api.adoptium.net fails; vanilla from
  launchermeta/launcher.mojang.com when piston-meta/piston-data fail (same hash, the switch is said). Other hosts
  have no official second source: a plain "<host> is not answering right now" — never an unofficial mirror.
- Arabic menu: every menu word is in MENU_TEXT (en, ar); yes/no also accepts نعم/لا; commands' own messages stay
  English. Opt-in because the Windows console / Windows Terminal don't lay out right-to-left text (unverified there).

## Tests (all must stay green)
- npm test — offline: fake Java (fake-java.cjs), mock CraftHost API, a --import fetch preload (flaky-fetch.mjs)
  that simulates broken downloads, Windows-only .bat tests.
- npm run test:live — real downloads + real Paper boot (RUN_NETWORK_TESTS=1, RUN_BOOT_TEST=1, RUN_JAVA_DOWNLOAD_TEST=1).
- npm run stress:install — offline install stress: every install scenario x100 over stand-in download hosts
  (tests/helpers/mock-hosts.mjs, MOCK_FAULT modes). Never loop real downloads.
- npm run stress — REAL menu stress: every menu command x100 against a real Paper server set up with the project's
  own install + java; on Windows the menu is opened through Minecraft-Server.bat.
- CI (.github/workflows/test.yml): offline on ubuntu/windows/macos, Java download on all three, live boot.
  Manual workflow "real menu stress" (n, paths, version) runs the stress on real Windows + Linux.
- Every bug fix gets a regression test that fails on the old code — prove it before merging.

## Real results (not fake)
- [5] install + [8] java x100: 100/100 on Windows, Linux and locally (v1.4.1+).
- [1] start → console → stop x100: 100/100 locally (real Paper 1.21.1, project-installed Java 21).
- Real bugs these tests found and fixed: split "Done (" line, a download dropping mid-file ("terminated"),
  .bat injection via server replies and typed input, and via the address piped to clip (reproduced on
  windows-latest before the fix).

## How to work on it
- Branch from main; small PRs; squash-merge only after Linux + Windows CI are green (macOS runners are often
  unavailable — say so in the PR when merging without them).
- Bump the version in package.json AND USER_AGENT in mc-local.mjs (a test checks they match).
- A harness that drives the menu's first run must answer the share question that follows the install.
- .bat tests start the file the way a double-click does: cmd /d /s /c ""<path>"" with windowsVerbatimArguments.
- Keep mc-local.mjs one file, no dependencies; plain-English messages that say what happened and what to do.
- Never commit server.jar, worlds, Java runtimes or tokens.
```
