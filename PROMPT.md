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
  Options: --dir, --java, --ram, --port, --share on|off, --backup-every <min>, --keep <n>, --force,
  --print-url.
- Double-click launchers that open the interactive menu: Minecraft-Server.bat (Windows),
  Minecraft-Server.command (macOS), minecraft-server.sh (Linux); the server lives in ./server.
  Menu: [1] Start [2] Stop [3] Restart [4] Send command [5] Install/change version [6] Backup/restore
  [7] Settings (RAM, port, backups, sharing, restarts) [8] Get Java [9] Open folder [P] Players (whitelist, ops)
  [G] Game settings (motd, difficulty, gamemode, max players, pvp, view/simulation distance, hardcore, online mode)
  [W] Worlds (list, create [--seed/--type], switch, rename, delete — kept aside, never destroyed)
  [G] then [0] Game rules (the world's own rules, changed through the running server's console);
  `mc-local gamerules [set <rule> <value>]` is the command form; status adds the world's seed and spawn point
  [U] Update to the newest (backs up first) [0] Exit; [M] Mods appears only on a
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
- Public join address from a live ping (v1.50.0): `status`, the menu (including the window the .bat launchers open)
  and `start` show the public address only after a real Minecraft Server List Ping to it answers *now*: mc-local's
  own `--share on` bore address (`.mc-local.share`) when present, else the newest `tcp://host:port` in
  `~/minecraft-pinggy-tunnel.log` (or `MC_TUNNEL_LOG`) pinged live (handshake + status request, protocol 777, 2 s
  timeout, `MC_TUNNEL_PING_MS` to change it). Answer → `Internet: <addr> (friends anywhere — answered a live ping,
  N ms, <version>, players a/b)` and `Friends: <addr> anywhere in the world (answered a live ping, N ms)`; no answer →
  `Internet: no answer — <addr> did not answer a ping (is mc-tunnel running?)` and the menu says the tunnel address
  did not answer; no tunnel address at all → the old wording (bore / "connecting…" / "off"). Nothing is read from
  `~/minecraft-online-test.log` — that log is only scripts/online-test.mjs's own record. Test: two cases in
  tests/mc-local.test.mjs (a local status responder answers → shown; a dead port → said not shown); the test runner
  sets MC_TUNNEL_LOG to a temp path so the machine's real tunnel log never leaks in.
- Menu live header (v1.51.0, roadmap 58): while the server runs, the menu shows a `Live   :` line with what the
  server itself reports through the control link (`{op:"stats"}`): players from its own `list` reply
  (`players 2/20`), Paper/Purpur TPS from its own `tps` reply (vanilla has no `tps`, so no TPS is shown), resident
  RAM from the OS (`/proc/<pid>/status` on Linux, `ps` on macOS, not read on Windows), and uptime since mc-local
  started it (`up 45 min`). The control handler may answer async now. When the console cannot be reached (or an older
  mc-local started the server and answers `ERR unknown request`), the Live line is simply absent — nothing is
  guessed. Tests: two cases in tests/mc-local.test.mjs (live numbers shown with the fake Java's `list`/`tps`
  replies; no Live line when the console is gone).
- Typo help (v1.52.0, roadmap 62): an unknown command or option names the closest known one — `Unknown command:
  statsu. Did you mean status?`, `Did you mean --ram?` — using Damerau-Levenshtein distance (a swapped pair counts as
  one edit), a prefix match for 3+ letter prefixes, a limit of 1 edit for words of 4 or fewer letters and 2 otherwise;
  when nothing is close enough there is no guess and the message is the old `Unknown command: X`. Tests: one case in
  tests/mc-local.test.mjs (commands, options, and an unrelated word gets no guess).
- Launcher exit codes (v1.53.0): `menu --start` (what Minecraft-Server-Start.bat runs) leaves with a non-zero exit
  when the server did not start — no server installed, Java refused, EULA declined, or the start command failed
  (e.g. port already in use). Both batches pause on a non-zero exit and pass that code on (`set "MCCODE=%errorlevel%"`, `if not "%MCCODE%"=="0" pause`, `exit /b %MCCODE%`), so a failed start keeps its message on screen instead of closing the window. The plain menu still returns 0 when the user chooses Exit.
  Tests: two cases in tests/mc-local.test.mjs (no server → exit 1; a server that fails to bind → exit 1).
- .bat launchers (v1.55.0): `launcher-template.bat` is brought back in line with CraftHost's dashboard generator —
  :read_status helper (checks the file exists), "already starting" message, Spigot-build 180-try window (MAXTRIES),
  offline guards on Stop/Restart, distinct REPLY vars with no-reply fallbacks. Both local batches use `pushd`
  (works from a UNC share where `cd /d` does not), name `%~nx0` in their hints (the Start variant used to point to
  Minecraft-Server.bat), and check `winget`'s exact exit code. Tests: static checks in tests/launcher-bat.test.mjs.
- Windows truth pass (v1.57.0/v1.58.0/v1.59.0): the first real windows-latest run of the offline suite found two
  product bugs — `worlds import`'s containment check compared with "/", which never matches a Windows path (so a
  folder holding the server was not refused as intended), and the hard kill after the grace period killed only the
  cmd.exe wrapper when Java is a .cmd/.bat, leaving the real server running and holding its pipes (which is what
  stalled the Windows job). `hardKill()` now uses `taskkill /T /F` on Windows; containment uses `path.relative`.
  Tests that assumed Unix: Windows' bsdtar cannot read non-ASCII entry names (the test copies the zip to an ASCII
  path and extracts with .NET's ZipFile via PowerShell — Expand-Archive is broken on the runner), RAM is never read
  on Windows (asserted absent), a hard kill instead of SIGTERM is expected there, path regexes accept both
  separators, the SIGTERM-stop test is Windows-skipped, the privileged-port test skips when port 1 is bindable (it
  is on windows-latest runners), and tests/player-tunnels.test.mjs exits 0 on Windows (its stand-in ssh/tell
  programs are /bin/sh scripts and cleanup uses pgrep).
  The v1.57.0 run on windows-latest (51624615180) completed all 320 tests for the first time (295 pass, 2 fail,
  23 skipped); v1.58.0 fixed the player-tunnels file; the two zip-extract failures from the new helper were fixed
  in v1.59.0.
- Tunnel DNS outage (v1.56.0): the "is there internet" check behind `--share on` used bore.pub's own name, so when
  bore.pub's DNS delegation broke (lame/REFUSED) while the internet was fine, mc-local said "No internet" and never
  opened the tunnel. `online()` now asks general hosts (github.com, then piston-meta.mojang.com) and a bore.pub
  lookup failure is a tunnel problem: "Tunnel closed; reconnecting (N/5)". Test: a preload makes only bore.pub fail
  while general names resolve; asserts the tunnel line and no "No internet".
- Closed terminal (v1.54.0): closing the window/SSH tab that holds the console makes stdout writes fail with
  `EIO` (a closed pipe `| head` gives `EPIPE`). The top-level handler re-threw, so `mc-local` crashed mid-stop and
  left Java running with `Console: gone`. While a server is supervised, `EPIPE`/`EIO` on stdout, stderr and stdin
  are ignored so the stop-and-save completes; with no server supervised the old quiet exit stays. Test: a hook
  emits `EIO` on the "Stopping the server" print and asserts exit 0, "Server stopped.", and no surviving Java.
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

- retention (v1.43.0): backupTime() reads the time from the FILE NAME (a copy's mtime is when it was copied, not when
  the backup was taken). expiredByRetention() keeps one file per bucket — ISO hour <24h, ISO day <7d, year/week-of-month
  <28d — and drops everything older; pruneAutoBackups(folder, keep) applies BOTH that and the "newest N" cap, and runs
  on the server folder and on backup_copy_to, so the second location is pruned too (before v1.43.0 it grew forever —
  a gap in v1.42.0). Message: "Retention: removed N old automatic backups from <folder>". Manual backups are never
  pruned. Measured: 744 hourly backups → 35 kept.
- backup --copy-to / backup_copy_to (v1.42.0): copyBackup(backupPath) runs inside backup() after the zip is renamed, so
  automatic and manual backups both copy. It creates the target only when its PARENT exists (a typo must not make a
  tree), writes <name>.<pid>.part, compares sha256 of the copy against a fresh hash of the original, then renames.
  Failure is a warning, never a failed backup. The flag is applied in the backup command through applyFlags+saveConfig
  (it is a saved setting, like --ram); `off` deletes it; an empty value is an error. status prints "(copied to <path>)".
- backup verify / [V] (v1.40.0): verifyBackup(dir, file) uses readZipIndex + readZipEntry (so the CRC and declared-size
  checks are the same code restore uses), rejects any entry outside a safe world folder, requires a level.dat under each
  top folder (the rule added in v1.39.0), and reads levelDataVersion on each level.dat. Read-only: safe while running.
  No argument means the newest backup. A damage report names the file and the reason, and tells the user not to rely on
  it. Menu [6] gained [V], which is offered only when a backup exists.
- restore safety (v1.39.0, found by the zip fuzz): a corrupted zip ENTRY NAME (e.g. level.dat → kevel.dat) is not
  detectable from the name or the CRC, so restore now refuses any top folder whose level.dat is missing FROM THE
  ARCHIVE while the same folder ON DISK has one — that combination only happens with a damaged archive, and restoring
  it would replace a playable world with an unplayable one while reporting success. A world that genuinely lost its
  level.dat (the classic world/world_nether names) can still be backed up and restored, and the Unicode-path
  end-to-end test that depends on that still passes.
- busy port (v1.46.0): freePortNear(preferred) probes the wanted port, then preferred+1..+100 (or from 25565 when the
  wanted one is privileged — trying 2,3,4… would fail 1022 times). start uses it, saves the port it chose, and syncs
  server.properties, so the share tunnel publishes the port actually in use. portProblem() no longer appends "stop it
  or pick another port": that advice contradicted a tool that had already moved. If nothing is free nearby it still
  refuses, naming [7] Settings. Verified live with 25565 held by another server: 25566 chosen, bore.pub reachable.
- paths that are not files (v1.45.0, found by breaking things on purpose): archiveFile(dir, file) is used by restore and
  backup verify, so a FOLDER given instead of a .zip says so instead of leaking EISDIR; `icon` checks both ends (the
  source must be a file, server-icon.png must not be a folder); `worlds import` refuses a folder that CONTAINS this
  server (it would copy its own staging folder into itself for ever, ending in ENAMETOOLONG) while still allowing a
  world folder inside the server; copyTree never walks into a .import- staging folder; and `--copy-to` naming the
  server's own folder now says there is no second copy instead of claiming a sha256-verified copy of itself.
- fuzz/property (v1.37.0, extended v1.38.0/v1.39.0): MC_LOCAL_FUZZ_N drives (a) mutation fuzz on a real NBT file and a real PNG
  header, (b) hostile command lines (random pools of flags/values incl. "", "-", "--", "..", "/etc/passwd", 300-char
  strings, non-Latin text): every run must exit 0/1/2 and never print a stack line, TypeError, [object Object], undefined or
  ERR_*; interactive commands (menu/console/start) are excluded because waiting for a keyboard is not a fuzz case, and
  NUL cannot appear in argv at all. Plus property tests: compareVersions is reflexive/antisymmetric/transitive
  (1.21.9 < 1.21.11, "1.20" == "1.20.0") and player names are 3-16 of A-Za-z0-9_. An empty --dir is now an error
  (it used to be silently treated as the current folder — a script with a broken path managed the wrong server).
- fuzz (v1.37.0): two MC_LOCAL_FUZZ_N-driven tests mutate a real NBT file and a real PNG header (fixed seeds, so a
  failure replays) and assert status never crashes, never prints raw Node error text (TypeError/Cannot read/out of
  range/ERR_*/stack lines), takes <15s, and prints seed/spawn only as whole numbers. A separate test feeds length-bomb
  shapes (list/IntArray/ByteArray declaring 2^31-1, a negative length) and requires a refusal in <5s with no seed.
  MEASURED CAVEAT: removing readNbt's count() validation changes no test's result, because every tag consumes at least
  one byte, so a lying count already fails on the first read past the end. The validation is defence in depth; the
  comment in the code says so, and no test claims to prove it.
- lost console (v1.35.0): consoleIsGone(dir) = running but sendControl({op:"ping"}) returns null. openControl answers
  op "ping" with OK (before the op()/line paths, so a reachable console never looks dead). status is async now and
  prints Console: reachable / gone; sendCommand names the orphaned state instead of the old "(was it started by an older
  mc-local?)" guess, and points at `mc-local stop` (SIGTERM → Minecraft's save-and-exit hook). Verified live by killing
  a real console process: java survived, status and command said so, and `stop` saved and exited.
- menu --start (v1.34.0): menuFor(dir, {autoStart}) goes straight to startHere() — the Java offer, the EULA question
  and the console — then returns and closes stdin. The check for "no server installed" sits BEFORE the first-run
  "set up Paper?" offer, so a folder with no server is refused in words instead of waiting for an answer. Its console
  hint is consoleHintNoMenu ("stop saves and shuts down") because there is no menu to return to. Launchers:
  Minecraft-Server-Start.bat (Windows, same node checks as the menu one), minecraft-server.sh --start, and
  Minecraft-Server.command forwards "$@". The menu remains the default everywhere.
- several servers / item 44: isLauncherRoot(dir) is true only when dir has NO mc-local.json and at least one child
  folder does — a server folder never counts, so `menu --dir <root>/server` from the launchers is unchanged. servers()
  lists them (serverDirs: child folders holding mc-local.json, sorted). menu() shows the picker, then calls
  menuFor(dir, {fromRoot:true}) which is the old body, now returning true for [B] and false for [0]. lineInput() gained
  close() (removes its own data/end listeners and pauses stdin): the picker must call it before handing the keyboard to
  a server's menu, and menuFor must call it before returning, or the process stays alive with stdin resumed. [B] is only
  offered when fromRoot.
- install custom <file.jar>: installCustomJar() — CUSTOM_TYPE is deliberately NOT in SERVER_TYPES (those are the
  downloadable engines), but CONFIG_RULES.type accepts it and typeLabel() shows "custom (your own jar)". It verifies the
  zip header (0x04034b50) instead of the name, copies to server.jar.<pid>.part then renames, and refuses while running.
  start needs no change: a custom server is not MODDED/quilt, so it takes the "-jar server.jar" path. requiredJava()
  returns null for it, which javaProblem() treats as "no version check" — the install message says so rather than
  guessing. update() refuses with advice instead of hitting the unknown-type error.
- Quilt: INSTALLER_TYPES = forge/neoforge/quilt share installModded, but the commands differ. Quilt's installer is
  `install server <mc> <loader> --install-dir=. --download-server`, and its marker of success is quilt-server-launch.jar
  (not an argument file): an installer that exits 0 without writing it is a failure. The loader is the newest STABLE one
  (betas like 0.31.0-beta.6 are skipped), read from meta.quiltmc.org; the installer version comes from Quilt's maven
  maven-metadata.xml, which is XML so it is read as text (the JSON helpers refuse it). start runs
  `java <flags> -jar quilt-server-launch.jar nogui`. MOD_LOADERS (fabric, quilt, forge, neoforge) decides who has a
  mods/ folder, so mods/[M]/Modrinth all work; MODDED stays forge/neoforge because only they use an argument file.
  Verified live on 26.3 with loader 0.30.2: installed, then "Done (4.109s)".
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
- worlds import <folder|zip> [--name]: importWorld() copies a save folder (copyTree) or unpacks a zip through
  readZipEntry()/safeZipPath() into .import-<time>, then renames it into place — a failure removes the staging folder.
  A zip whose entries share one top-level folder is unwrapped. Never overwrites an existing world, never switches to the
  imported one, refuses while the server runs, refuses any entry that would escape, and requires a level.dat that
  readNbt() can read.
- status shows the active world, its size, seed and spawn: worldInfo() reads them from the world's own files with
  readNbt() (a pure-Node NBT reader; values keep their tag type). Every layout is probed rather than branched on a
  version number: seed from data/minecraft/world_gen_settings.dat, else Data.WorldGenSettings.seed (1.16-1.21.4), else
  Data.RandomSeed; spawn from level.dat Data.spawn.pos (IntArray or a list of three), else SpawnX/Y/Z. A missing or
  damaged file prints neither line — never a guessed seed. A Long stays a BigInt to the screen, so a 64-bit seed is
  exact (as a double 7565188815313189879 prints …190000, a seed that never existed). readNbt validates every length
  before allocating, caps depth at 512 and unpacking at 256 MB, and uses null-prototype compounds.
- backup covers every world folder in the folder (worldFolders()), so a second world is not silently left out; restore
  accepts any safe top-level folder that holds a level.dat in the archive (still refusing server.jar, mods/, .. and
  absolute paths), and its newer-Minecraft check compares the active level-name's level.dat.
- gamerules / [G] → [0]: savedGameRules() reads the world's own rules — data/minecraft/game_rules.dat when the world
  has it (1.21.5+ and 26.x), else level.dat's Data.GameRules — so the list is never hardcoded and a Byte rule reads as
  true/false while an Int rule reads as a number. Setting one requires the running server (a rule belongs to the world
  and Minecraft writes it when it saves, so it is never written behind a live server); the value is checked first
  (true/false/on/off or a whole number), the name must be a plain rule name, and only then is
  `gamerule <name> <value>` sent. An unknown rule names close matches. The message says the rule was *sent* — the
  server's own confirmation appears in its console; mc-local does not claim the server accepted it.
- [P] Players: whitelist on/off (server.properties while stopped, console command while running); add/remove/op/deop/
  ban/pardon/ban-ip/pardon-ip only while running; names must be 3-16 of [A-Za-z0-9_] and IPs must parse as IPv4/IPv6
  (isIp), so typed text can't add a second command. Banned players and IPs are listed from banned-players.json and
  banned-ips.json (jsonField, because that file stores "ip", not "name"). [P] leaves on an empty line without the pause.
- ops / [P]: readOps() parses ops.json (a damaged or non-list file is reported and never overwritten). Vanilla /op sets
  level 4 only, so `mc-local ops set <name> <level 1-4>` edits the entry's level slot with the server stopped, writing
  temp-file + rename and keeping uuid/name/bypassesPlayerLimit/unknown fields. An unknown player is refused rather than
  given a made-up uuid — they must be opped by the running server first. [P] op now asks for a level after the console
  /op and says a level below 4 applies after a restart.
- datapacks / [W] → [6]: savedDataPacks() reads level.dat Data.DataPacks.Enabled/Disabled (Minecraft's own record), and
  packFiles() lists world/datapacks (*.zip, or a folder with pack.mcmeta). isPackOn() counts both spellings because
  Minecraft records a zip as "file/pack.zip" and a folder as "file/pack". Enable/disable need the running server and send
  `datapack enable|disable "<id>"` (always quoted: one Brigadier argument); a name not in that world is refused before
  anything is sent. Reading needs no server.
- icon / [G] → [N]: pngSize() reads the PNG signature and IHDR (bytes 16–24) with no dependency and refuses anything
  that is not exactly 64×64 (naming the real size) or has no readable header; the file is copied to server-icon.png and
  refused while the server runs (it reads the icon at start). The roadmap's "tell the user how to resize it" is the
  message's advice; mc-local never resizes an image itself.
- [G] Game settings: GAME_SETTINGS (mc-local.mjs) drives one screen for motd, difficulty, gamemode, max-players, pvp,
  view-distance, simulation-distance, hardcore and online-mode. gameValue() checks every answer before anything is
  written (choice, 1-1000, 3-32, on/off, or a motd through motdLine(); a bad one changes nothing and names what is
  allowed). The motd is shown unescaped; Java escapes are written back. While the server runs, only difficulty is live
  (a console command, after the file is written) — the other eight are refused with "Stop the server first", because a
  running server holds them in memory and rewrites server.properties. online-mode off and hardcore on warn first.
- install fabric / --fabric-api / menu [5]: offerFabricApi() runs after a fabric install only. It detects an existing
  Fabric API jar in mods/ (/fabric-api/i and .jar), adds it through modrinthInstall only when --fabric-api was given (the
  menu asks in its own words instead, because the prompt belongs to the parent), and never fails the install when the
  fetch fails — the server is already in place, so it only warns and says how to add it later.
- modrinth / [M] → [A]: Modrinth API v2, zero dependencies. modrinthLoader maps fabric/forge/neoforge/paper, and
  purpur→paper; vanilla is refused (it takes no mods). search facets are [[categories:<loader>],[versions:<mc>]].
  install resolves newest version for the Minecraft+loader, takes the primary file, and requires a sha512 (download()
  now verifies sha512 as well as sha256/sha1/md5) — a file without one is refused, never installed unverified. Required
  dependencies are installed recursively (depth 5, visited set); optional ones are only named. A project whose
  server_side is "unsupported" is refused: it is client-only and would stop the server from starting. Another version
  of the same project already in the folder is found from the project's whole version list (never guessed from a name)
  and moved aside as <file>.disabled, the same convention as `mods off`. Refused while the server runs.
  tests/helpers/mock-modrinth.mjs stands in for api/cdn.modrinth.com offline (MOCK_MODRINTH_FAULT: corrupt, offline,
  api-garbage, http500, notfound).
- modrinth compat / update's mods refusal: modCompat() reads each file's sha512, looks the project up, then asks
  /project/<id>/version?game_versions=[target]&loaders=[loader]; an empty list is the real "no build yet" signal (verified
  live: lithium 1.21.1 → ready for 26.3; asked about a version nothing supports → waiting). It never throws: any failure
  returns { checked: false }, so update() keeps its original message word for word (there is a test for exactly that) and
  the menu [U] question just loses its extra lines. update() appends, never replaces: ready files (install them first via
  [M]→[U]) and waiting files (waiting is the safe choice), then the unchanged tail with --force.
- modrinth outdated / [M] → [U]: read-only check that changes nothing on disk. Each file's sha512 (fileSha512) is looked
  up with POST /version_files (a hash Modrinth does not know is simply absent → reported as "not on Modrinth", never
  guessed), then POST /version_files/update with loaders+game_versions gives the newest version per hash; an update is
  `next.id !== current.id`. --update reuses modrinthInstall (so sha512 checking, dependencies and the .disabled
  handling live in one place) and needs the server stopped; the check itself is safe while it runs. modrinthApiPost
  and fetchRetry({init}) send the POSTs with the same plain-word errors as the GETs.
- remove keeps the file (v1.41.0): `mods remove` / `plugins remove` rename the jar into <folder>/removed/<stem>-<time>.jar
  instead of unlinking it — a world backup holds only worlds, so deleting a mod would be unrecoverable. mkdirSafe()
  answers false rather than throwing when that folder cannot be created (then it says the file was deleted).
  VERIFIED on a real Fabric 26.3 boot: a jar placed only in mods/removed/ was not loaded (log: "Loading 4 mods", zero
  mentions of it). Two removals in the same second never collide (<stem>-<time>-2.jar).
- plugins / [X]: content(dir, {kind, folderName, allowed, wrongAdvice}) is one implementation for both mods/ and
  plugins/ (list, off, on, remove; <name>.jar.disabled = off); mods() and plugins() are thin wrappers with the right
  allowed list and a wrongAdvice that names the command that does work. contentList(dir, folder) replaced modList.
  The menu's case "m"/"x" shares one screen, choosing the folder and the command by the key. Help, MAX_ARGS and the
  CLI dispatch carry `plugins`.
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
- English only (v1.44.0): the Arabic menu, `--lang` and the [L] key were removed at the user's request. MENU_TEXT
  has one language; yes/no accepts y/yes/on and n/no/off; a `lang` key left in an older mc-local.json is ignored.
- npm test — offline: fake Java (fake-java.cjs), mock CraftHost API, a --import fetch preload (flaky-fetch.mjs)
  that simulates broken downloads, Windows-only .bat tests.
- npm run test:live — real downloads + real Paper boot (RUN_NETWORK_TESTS=1, RUN_BOOT_TEST=1, RUN_JAVA_DOWNLOAD_TEST=1).
- npm run stress:install — offline install stress: every install scenario x100 over stand-in download hosts
  (tests/helpers/mock-hosts.mjs, MOCK_FAULT modes). Never loop real downloads.
- npm run stress — REAL menu stress: every menu command x100 against a real Paper server set up with the project's
  own install + java; on Windows the menu is opened through Minecraft-Server.bat. Paths: start/console/stop,
  command+hot backup+stop, restart, settings, backup/restore, install/java, junk+EOF, and `every_key_screen` (one menu,
  every key in turn — [4] [7] [P] [G] [W] [U] — each must open its own screen, change nothing, and return). The
  walk learnt two things the hard way: Enter is "yes" on [U]'s Y/n prompt (so it must answer `n`), and a generic
  "press Enter until the menu returns" leaks keystrokes into the main menu as invalid choices.
- CI (.github/workflows/test.yml): offline on ubuntu/windows/macos, Java download on all three, live boot.
  Manual workflow "real menu stress" (n, paths, version) runs the stress on real Windows + Linux.
- scripts/ (v1.47.0): `scripts/pinggy-tunnel.sh` opens a free Pinggy anonymous TCP tunnel (`ssh -R 0:localhost:<port> tcp@a.pinggy.io`) when bore.pub is down; the port comes from server/mc-local.json (or MC_PORT), and the public address is appended to ~/minecraft-pinggy-tunnel.log so status/scripts can find it. `scripts/online-test.mjs` does a real Server List Ping (handshake + status request) against both the local server and the tunnel address, writes one ONLINE/OFFLINE line to ~/minecraft-online-test.log, and restarts PM2 `mc-tunnel` (then re-tests the new address) when the local server answers but the tunnel stays silent for 3 tries (one lost ping = `TUNNEL BLIP`, left alone; `HEALED` only when the new address answers); test: tests/online-test.test.mjs; `--no-heal` reports only, `--watch` repeats every MC_ONLINE_INTERVAL_S (default 300).
- per-player tunnels (v1.48.0): `scripts/player-tunnels.mjs` tails `server/logs/latest.log`; on `<name> joined the game` (accepts the optional `(…)`/`[…]` suffix Minecraft appends to the name) it opens its OWN new Pinggy tunnel (`ssh -R 0:localhost:<port> tcp@a.pinggy.io`) — a fresh, different address from every other player's and from the previous join — writes `~/.mc-player-tunnels/<name>.json` (`host`, `port`, `addr`, `pid`, `startedAt`), and tells the player in chat through `mc-local command --dir <server> tell <name> <message>`. On `left the game` / `lost connection` the tunnel is closed and its state file removed; a rejoin opens a new one. Existing log lines at manager boot are skipped (starts at the end of the file; a rotated log starts at 0). `node scripts/player-tunnels.mjs list` shows the active ones. Limits: `MC_MAX_PLAYER_TUNNELS` (default 20), `MC_PLAYER_CONNECT_TIMEOUT_MS` (default 30000, a tunnel with no address is killed), players must be `[A-Za-z0-9_]{1,16}`. Test: `tests/player-tunnels.test.mjs` with a stand-in ssh binary (12 checks: distinct addresses, close on leave, fresh address on rejoin, old lines ignored, list). The per-player tunnel is a relay from the player's address to the SAME server port; it does not restrict who can reach that server — the chat message says "share it with your friends" and online-mode still applies.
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
