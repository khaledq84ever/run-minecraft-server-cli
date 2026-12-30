<p align="center">
  <img src="assets/banner.svg" alt="run-minecraft-server-cli banner" width="100%">
</p>

# run-minecraft-server-cli

**Start, stop & control a Minecraft server — one double-click or one command.**

Made by the [CraftHost](https://crafthost-production.up.railway.app) team — free Minecraft hosting.

<p align="center">
  <img src="assets/logo.svg" alt="logo" width="220">
</p>

---

## What's inside

| Tool | What it does | Needs |
|---|---|---|
| **`launcher-template.bat`** | Windows one-click launcher for your **CraftHost cloud server**: menu with Start / Stop / Restart / live status, copies the join address to your clipboard | Windows 10+ (nothing else) |
| **`Minecraft-Server.bat`** · **`.command`** · **`.sh`** | Double-click menu to run a server **on your own PC** — Windows, macOS and Linux | Node 22+ (Java is fetched for you) |
| **`mc-local.mjs`** | Full CLI to run a Minecraft server **on your own machine**: downloads the jar (and Java), starts/stops it, console, commands, backups | Node 22+ |
| **`ch-cli.mjs`** | Terminal client for the CraftHost API — manage your cloud servers without opening the browser | Node 22+ (uses native `WebSocket`) |

<p align="center">
  <img src="assets/features.svg" alt="features" width="100%">
</p>

---

## 🚀 The one-click .bat launcher

The easiest way to run your server. No Java, no port forwarding, no configs — your server runs on CraftHost's cloud, the .bat just remote-controls it.

<p align="center">
  <img src="assets/how-it-works.svg" alt="how it works" width="100%">
</p>

1. Create your free server at **[CraftHost](https://crafthost-production.up.railway.app)** (takes ~30 seconds)
2. On your server card → menu → **"One-Click Starter (.bat)"** — downloads `start-<your-server>.bat` with your private token already inside
3. Double-click it on any Windows 10+ PC:

<p align="center">
  <img src="assets/menu-preview.svg" alt="launcher menu preview" width="720">
</p>

When the server is online, the join address (like `amber-creeper.joinmc.link`) is **printed and auto-copied to your clipboard** — paste it in Minecraft → Multiplayer → Add Server → play.

`launcher-template.bat` in this repo is the same launcher with the token left blank, so you can read exactly what it does before trusting it, or wire it to your own token manually.

### How it talks to CraftHost

The .bat uses 4 tiny public endpoints, authenticated by a private 48-hex token unique to your server (revoked if you delete the server):

```
POST /api/launcher/<token>/start      → "OK starting" | "ERROR <reason>"
POST /api/launcher/<token>/stop       → "OK stopping"
POST /api/launcher/<token>/restart    → "OK restarting"
GET  /api/launcher/<token>/status     → status / address / type+version / players
```

Plain-text replies on purpose — `cmd.exe` + `curl` can parse them with zero dependencies.

---

## 🖥️ Run a server on YOUR computer — double-click menu

Works the same on **Windows, macOS and Linux**. Download this repo (Code → Download ZIP), unzip it, then:

| OS | Double-click (menu) | Double-click (start now) | or in a terminal |
|---|---|---|---|
| Windows 10/11 | `Minecraft-Server.bat` | `Minecraft-Server-Start.bat` | `Minecraft-Server.bat` |
| macOS | `Minecraft-Server.command` (first time: right-click → Open) | `./minecraft-server.sh --start` | `./minecraft-server.sh` |
| Linux | `minecraft-server.sh` (run in terminal) | `./minecraft-server.sh --start` | `./minecraft-server.sh` |

`--start` (or `mc-local menu --start`) skips the menu and makes the window the **server console** straight away: type
server commands there, and `stop` saves the world and shuts it down. With no server installed yet it says so in one
line rather than opening a menu. If the server fails to start, the launcher exits non-zero so the Windows `.bat`
keeps the message on screen.

```
  ══════════════════════════════════════════════════
  MINECRAFT SERVER  · mc-local
  ══════════════════════════════════════════════════
  Folder : C:\Users\you\run-minecraft-server-cli\server
  Status : ● RUNNING (pid 4120)
  Server : paper 26.3   RAM 2048 MB   Port 25565
  Java   : java/jre-25/jdk-25.0.5+8-jre/bin/java.exe  ✓
  Join   : localhost:25565   same Wi-Fi/LAN: 192.168.1.20:25565
  Live   : players 0/20   RAM used 412 MB   TPS 19.8   up 3 h 12 min
  ──────────────────────────────────────────────────
  [1] Start server          [5] Install / change version
  [2] Stop server           [6] Back up / restore
  [3] Restart server        [7] Settings (RAM, port, backups, sharing, restarts)
  [4] Send a command        [8] Get Java automatically
  [9] Open server folder    [P] Players (whitelist, operators)
  [G] Game settings (name, difficulty, game mode, players, PvP, view distance, hardcore, online mode)
  [W] Worlds (list, create, switch, rename, delete)
  [M] Mods (turn on/off, remove)         ← only on a Fabric, Forge or NeoForge server
  [U] Update to the newest Minecraft (backs up first)   [0] Exit
```

First run: press **Enter** and it sets up the newest **official Minecraft server** — Mojang's `server.jar`, the same file
[minecraft.net/download/server](https://www.minecraft.net/en-us/download/server) gives you, downloaded from Mojang and
checksum-checked (press **P** for Paper instead) — and the Java it needs (Temurin from adoptium.net,
checksum-verified, kept inside the `server` folder — nothing installed system-wide), then asks whether friends
anywhere may join. Then **[1]** starts it; that window is the server console — type `stop` to save and return to
the menu. With sharing on, the console shows the address in a box — **`Friends anywhere can join: bore.pub:NNNNN`**,
with the Minecraft version your friends need — and the menu shows it as **Friends:**. Your friends add
that address in Minecraft (Multiplayer → Add Server). A new server is **open** (`white-list=false`): Minecraft 26.x
would otherwise switch the whitelist on with nobody on it and refuse every friend. No account, no router settings; the address changes each
start. Friends on the same Wi-Fi can always use your PC's local address (shown in the menu).
**[P] Players** shows who is allowed, who is an operator, and who is banned (players and IPs), turns the whitelist on
or off, and adds or removes players and operators or bans and pardons them (those actions need the server running,
because Minecraft checks the account). A name that isn't a Minecraft name, or text that isn't a valid IP address, is
never sent to the console.
Vanilla `/op` always grants **level 4**; levels 1–3 live in `ops.json`, which the running server owns. So `[P]` asks for
a level when you op someone and says plainly that a level below 4 applies after you stop the server — and
`mc-local ops [list | set <name> <level>]` does it then, writing `ops.json` to a temp file and renaming it, keeping the
uuid and every other field. Adding an operator offline is refused: only the running server can resolve a name to a uuid,
and mc-local will not invent one.
**[G] Game settings** edits the nine settings owners change most in `server.properties` — server name, difficulty,
game mode, max players, PvP, view distance, simulation distance, hardcore and online mode. Every answer is checked
before it is written (a bad one changes nothing and says what is allowed; § colours work).
While the server runs, difficulty is applied at once through its console and the other eight ask you to stop first — a
running Minecraft server keeps them in memory and writes `server.properties` itself, so a change made under it could
vanish. Turning online mode off, or hardcore on, prints a plain warning first.
**[W] Worlds** lists every world folder in `server/` with its size and which one the server plays (`level-name` in
`server.properties`). You can create a world (name, seed, and the type — default, flat, amplified or large biomes;
Minecraft builds it at the next start), switch to another one, rename one (all three of its folders move together, and
the active name follows), or delete one. A delete never removes anything: the folders are moved into
`deleted-<name>-<time>/`, and the active world and the menu's typed confirmation are both required. Every world in the
folder is included in a backup, not only the one being played.
`mc-local worlds import <folder-or-zip> [--name <name>]` brings in a world made elsewhere — a singleplayer save, or a
backup folder — including a zip that wraps the world in one folder. It never overwrites a world and never switches to
the new one; the files are unpacked into a staging folder and only then renamed into place, so a failure leaves the
server folder exactly as it was. Entries that would land outside the world are refused, and the imported `level.dat` is
read as a real world file before it is accepted.
`mc-local status` also shows the active world's **seed** and **spawn point**, read from the world's own save rather than
guessed (a world whose files are missing or damaged shows neither). The layout is probed, not assumed: the seed comes
from `world/data/minecraft/world_gen_settings.dat` or `level.dat` (`Data.WorldGenSettings.seed`, or `Data.RandomSeed` in
older worlds), the spawn from `level.dat` (`Data.spawn.pos`, or `SpawnX/Y/Z`). A 64-bit seed is printed exactly, digit
for digit.
**Game rules** sit behind [G] then [0]: the rules your world actually has (read from its save, so no rule is invented),
with their values. Changing one runs `gamerule` in the running server, because a rule belongs to the world and Minecraft
writes it when it saves — with the server stopped the screen says so instead of editing the save behind its back.
**Datapacks** sit behind [W] then [6]: the packs in `world/datapacks` (a `.zip`, or a folder with `pack.mcmeta`) and
whether each is on, read from the world's own record. Turning one on or off is done by the running server — Minecraft
records datapacks in the world when it saves. `mc-local datapacks [list | enable <pack> | disable <pack>]` is the
command form; a name that is not a pack in that world is refused, and a pack name is quoted so it is always one argument.
**Server icon** is [G] then [N], or `mc-local icon <file.png>`: the PNG's own header is read to check it really is a
PNG and exactly 64×64 (a wrong size is named, e.g. "128×128"), and it is copied to `server-icon.png` while the server is
stopped.
**Modrinth** — `mc-local modrinth search <words>` finds mods (or Paper plugins) for *this* server's Minecraft version
and loader, and `mc-local modrinth install <slug>` installs one into `mods/` (or `plugins/`). Every file is checked
against the sha512 Modrinth publishes before it is kept, and required dependencies are installed with it — optional ones
are only named. Two things it refuses, both of which would otherwise break a server: a **client-only** mod (Modrinth says
it does not work on a server) and a file whose checksum does not match. Installing a different version of a mod you
already have keeps the old file aside as `<name>.jar.disabled` (which loaders skip) instead of leaving two versions in
`mods/`. In the menu it is **[M] → [A]**; that is also the one place a server with an empty `mods/` folder still offers a
way to add something.
`mc-local modrinth compat [version]` says, before an update, which of your mods already have a build for that Minecraft
and which do not — for example `ready — mc26.3-0.26.4-fabric` against `not yet — has no build for 99.9 on fabric`. It
only reads. When `update` (or `[U]` in the menu) refuses because of mods, it now names which ones are ready to install
first and which must wait, so "wait or go ahead" is an informed choice. If Modrinth cannot be reached the check is
skipped and the warning reads exactly as it did before — a failed check never blocks or changes an update.
`mc-local modrinth outdated` compares every file in `mods/`/`plugins/` with Modrinth **by its own sha512**, so a renamed
file is still recognised and a jar from anywhere else is reported as "not on Modrinth — left alone" rather than guessed
at. It lists what has a newer version and changes nothing on disk; `--update` (or `[M]` then `[U]`, which asks first)
installs the newer ones and keeps each old file aside as `.disabled`. Checking is read-only, so it works while the server
runs; installing needs it stopped.
**[X] Plugins** (Paper and Purpur) does the same for `server/plugins`: list, turn one off (kept as `.jar.disabled`,
which the server skips) or back on, or delete it after asking. `mc-local plugins [list | off | on | remove]` is the
command form. Asking `mc-local mods` on a Paper server now points at it instead of saying "no server installed".
**[M] Mods** (Fabric, Forge and NeoForge servers) lists the mods in `server/mods`, turns one off or back on, or
deletes it after asking. Removing keeps the file in `mods/removed/` (or `plugins/removed/`) rather than deleting it — a
world backup does not contain mods, so this is the only undo there is; copy it back to `mods/` to restore it. Loaders do
not read that subfolder (checked on a real Fabric 26.3 server: a jar left in `mods/removed/` was not loaded). A mod that
is off is kept as `<name>.jar.disabled`, which the loader skips, so you can try
the server without it and turn it back on later. Change mods while the server is stopped; they load when it starts.
Before the first start the menu shows the [Minecraft EULA](https://aka.ms/MinecraftEULA) and asks if you agree
(Enter = no). mc-local never accepts it for you; on the command line, pass `--accept-eula` once.

Everything lives in the `server/` folder next to the launcher. The only thing you need first is
[Node.js 22+](https://nodejs.org) — on Windows the `.bat` offers to install it with `winget`.

## 💻 mc-local — the CLI behind the menu

```bash
node mc-local.mjs install paper latest  # the newest server jar (Minecraft 26.3 today; or a version: 1.21.1)
node mc-local.mjs install neoforge latest   # mods: NeoForge (or forge) for the newest Minecraft
node mc-local.mjs java                  # download the Java this Minecraft version needs into ./java
node mc-local.mjs init --accept-eula    # create config; --accept-eula = you agree to https://aka.ms/MinecraftEULA
node mc-local.mjs start --ram 2048      # boot it (2 GB heap); this terminal is the server console
node mc-local.mjs command op Steve      # from ANY other terminal: type into the server console
node mc-local.mjs backup                # .zip of every world — safe while running (flushes first)
node mc-local.mjs restore               # put the newest backup back (or: restore backup-….zip)
node mc-local.mjs update                # back up the worlds, then move to the newest Minecraft (+ its Java)
node mc-local.mjs update --when-empty   # while it runs: wait until nobody plays (told in chat), then save, update, start again; --cancel drops it
node mc-local.mjs init --restart-daily 04:00   # restart every day at 04:00 (chat warnings 5 min, 1 min, 10 s before; saves first); off = none
node mc-local.mjs mods                  # Fabric/Forge/NeoForge: list mods/ (on and off)
node mc-local.mjs mods off 2            # turn mod 2 off (kept as .jar.disabled); `mods on 2` turns it back on
node mc-local.mjs mods remove sodium    # delete a mod file (by its number or name, with or without .jar)
node mc-local.mjs init --backup-every 60 --keep 24   # automatic hourly backups while running, keep a day's worth
node mc-local.mjs init --auto-restart off   # after a crash it starts again by itself (5 s, 30 s, 2 min); off = don't
node mc-local.mjs init --start-timeout 30   # not "Done" after 30 min (default 10; Forge/NeoForge 20)? stop it, saved, and say why; 0 = no limit
node mc-local.mjs init --watchdog off      # freeze watch (default on): quiet 2 min → asks 'list'; silent 5 min → thread dump in logs/hang-*.txt, ended, started again
node mc-local.mjs init --motd "Alex's server"  # the name players see in their server list (default "My Minecraft Server"; § colours work); server stopped
node mc-local.mjs init --share on       # friends anywhere can join: start prints a bore.pub address (--share off to stop)
node mc-local.mjs status                # running? version, port, join addresses, last backup
node mc-local.mjs stop                  # saves the world, waits for exit
node mc-local.mjs menu                  # the interactive menu
```

In the menu, **[7] Settings** asks the same at the end: answer **y** to "More settings" to set the start time limit, the freeze watch and the daily restart.

While the server runs, **[U]** offers **[1] Update when nobody is playing** (the same as `update --when-empty`) or **[2] Stop it now and update**; a waiting update shows at the top of the menu, and [U] cancels it.

**Newest by default:** a new folder is set up for the newest Minecraft (26.3 today), and the menu's first screen
offers to install it — the newest official server (or Paper with P) plus **Java 25** — with one Enter. `start` also fetches the Java a server
needs by itself (into `<folder>/java`) when none is set up; a Java you chose with `--java` is never swapped.
The server jar is always downloaded from its official source, never bundled (Mojang's EULA forbids redistributing it).

**Several servers in one folder.** A folder holding no `mc-local.json` of its own but with server folders inside it
becomes a **launcher root**: opening the menu there asks which server first (`[N]` makes a new one), and `[B]` inside a
server goes back to that list. `mc-local servers --dir <root>` lists them with type, version, port and whether each is
running. A server folder still opens straight into its own menu, so the one-click launchers behave exactly as before.
**Quilt** is installed by its own installer (`quilt-installer`, sha1-checked from Quilt's maven), which fetches Minecraft
and its libraries and leaves `quilt-server-launch.jar`; `start` boots from that jar. Quilt loads Fabric mods as well as
Quilt ones, so `mods/`, `[M]` and Modrinth work the same way, and Modrinth's `quilt` loader is used when searching or
checking for updates. Verified against the live installer on Minecraft 26.3 (loader 0.30.2, "Done (4.109s)").
**Your own jar.** `mc-local install custom <file.jar>` runs a server jar you already have — a build from another machine,
an older version you kept, a modpack's included server jar. Nothing is downloaded: the file is checked to be a real jar
(its zip header, not just its name), copied beside a temporary name and renamed into place, so a failed copy leaves the
previous `server.jar` untouched. mc-local cannot know which Java such a jar needs, so it says so instead of guessing —
pick one with `--java` or `mc-local java 21`. Worlds, mods, backups and every other command work as usual, and `update`
explains that a newer jar has to come from you.
A **Fabric** install offers **[Fabric API](https://modrinth.com/mod/fabric-api)** (`--fabric-api` on the command line, or
`[Y/n]` in the menu) — most Fabric mods need it, and a server missing it fails with a mod-loading error that never names
the reason. It is never added silently, and if it cannot be fetched the server itself still installs.
Supported engines: **paper · vanilla · fabric · purpur · forge · neoforge · quilt**. Forge and NeoForge (for mods) are set
up by running their official installer (checksum-verified) inside the server folder — it fetches Minecraft and its
libraries — and start from the argument file it writes; put mods in `server/mods`. Forge runs for Minecraft 1.17 and newer. Config lives in `mc-local.json`, created on `init`. If it gets damaged (cut off by a crash, a full disk, a bad hand edit), `mc-local init` or menu [R] repairs it: what can still be read is kept and the old file is copied to `mc-local.json.bad-<time>`.
`--ram`, `--port`, `--java`, `--share`, `--backup-every` and `--keep` are saved there, so you only pass them once.
If you edit the file by hand and a value is wrong, mc-local names the setting and the command that sets it again. Use `--dir <path>` (or `MC_LOCAL_DIR`)
to manage a server in another folder, and `install <type> <ver> --print-url` to see the download link without downloading.
Use `latest` as the version for the newest stable release (`install fabric latest`). Paper, vanilla and purpur jars are
checksum-verified while streaming to disk, and `install` refuses to replace the jar of a running server. Running
`install` or `java` again downloads nothing when what's there already matches the newest release (`--force` to
re-download).

**Same behaviour on every OS:**
- `stop`, `command` and `backup` talk to the running `start` over a private local link (127.0.0.1 + a random token in
  `.mc-local.ctl`), which types into the server console. So `stop` always saves the world — on Windows too, where
  killing the process would not. (`stop --force` kills a server whose console can't be reached;
  a pid left from before a reboot is ignored, so it can never hit an unrelated program.)
- `--copy-to <folder>` (saved, like the other settings) copies every finished backup to a second location — another disk,
  a network share, a USB drive. The copy is written to a temp name and renamed, its **sha256 is compared** with the
  original, and only then is it reported. A backup on the same disk as the world is not a backup against that disk
  failing; this is. A copy that fails never fails the backup: it warns, says the backup exists only on this disk, and
  prints the command that fixes the path. A mistyped path whose parent does not exist is **not** silently created.
- `backup verify [zip]` checks a backup **without restoring it**: every file must unpack to the size it declares and
  match its CRC, and every world folder in the archive must hold a `level.dat` — the same rules `restore` applies, so
  a backup that would be refused there is caught before you rely on it. It reads only, so it is safe while the server
  runs, and it names the exact damaged file (`…/level.dat is damaged (checksum mismatch)`). `[V]` in the menu's backup
  screen runs it on the newest one.
- `backup` writes a standard `.zip` with a built-in zip writer (ZIP64 for big worlds) — no `zip`/`tar` needed, and
  files a running server keeps locked are skipped instead of failing the backup. Autosave is paused only while a
  backup is running and comes back on its own, even if the backup is interrupted. **Retention** (for automatic backups): the newest backup of every **hour** is kept for a day, of every **day** for a
week, and of every **week** for four — anything older than that goes. `--keep <n>` still caps the total. A month of
hourly backups becomes **35 files** (24 + 7 + 4) instead of 744, and the rule runs on the second location too, so
`--copy-to` does not grow forever. Manual backups are never deleted, however old.
`restore` checks every file's CRC
  and only accepts `world*/` paths before touching anything, and keeps the replaced world as `world.before-restore-…`.
- **Sharing (`--share on`)** opens a free [bore](https://github.com/ekzhang/bore) tunnel to `bore.pub` while the
  server runs (the program is downloaded once into `<folder>/tools`, checksum-verified). Anyone who has the address
  can try to join: keep `online-mode=true`, and for friends only type `whitelist on` and `whitelist add <name>`
  in the console. The address changes each start; `status` and the menu show the current one.
  **If bore.pub is down** (or there is no bore program for your PC), mc-local opens a free [Pinggy](https://pinggy.io)
  tunnel instead, using the `ssh` program built into Windows 10+, macOS and Linux (no account, nothing to install).
  A free Pinggy address lasts 60 minutes; a new one opens by itself and the menu always shows the current one.
  If the console window is closed while the server runs, its tunnel is closed by the next `stop` or start (it is
  never left running unattended until it expires), and an address whose tunnel is gone is not shown.
- **When a download host is down**, mc-local uses the same file from its official second source, checked with
  the same hash: Java from Adoptium's releases on GitHub when api.adoptium.net fails, vanilla's version files from
  launchermeta.mojang.com and its jar from launcher.mojang.com when piston-meta / piston-data fail. It says which
  host it switched to. Paper, Purpur, Fabric, Forge and NeoForge have no official second source, so there it says
  plainly "<host> is not answering right now (HTTP 503). Nothing was changed; try again later." — never an
  unofficial mirror.
- **A server that outlives its window.** If the mc-local console is closed or killed (not `stop`), Java keeps running and
  the private link to it is gone. mc-local notices: `status` shows `Console: gone — … "mc-local stop" still saves and
  stops it`, and `command` says exactly that instead of guessing at an older version. `stop` still works, because
  SIGTERM makes Minecraft save and exit.
- **A busy port never blocks you.** If the configured port is taken (another Minecraft server on 25565 is the usual
  culprit) or the system refuses it (below 1024, or reserved on Windows), `start` moves to the next free port, says
  which one it used, and **saves** it — so the join address, `server.properties` and the sharing tunnel all agree.
  Verified live on a machine where 25565 was already in use: it took 25566 and a player reached the server through
  `bore.pub`. A port you name yourself (`--port 25565`) is your intent — a port forward, a firewall rule — so that one
  is refused with advice instead of being changed behind your back.
- `start` checks Java before booting: Minecraft 26.1+ needs **Java 25**, 1.20.5–1.21.x **Java 21**, 1.18–1.20.4
  **Java 17** — and tells you how to get it (`mc-local java`). It also refuses a port that's already taken.

**Install stress test:** `npm run stress:install` runs every way a server gets installed 100 times each — all six
types (Forge/NeoForge through a stand-in installer, including one killed half-way or failing), `latest` and exact versions, re-installs, the Java download, the menu's first run, `start` fetching Java —
over hosts and connections that misbehave (drops, corrupt files, HTTP 500, web pages instead of jars, no
connection, one host down while its second source works, two installs at once, an install killed half-way). It uses stand-ins for the download hosts, so it is
safe to loop.

**Every menu key, verified end to end:** `node tests/stress/menu-stress.mjs real 3` drives one real server through
every path — start/console/stop, command + hot backup + stop, restart, settings, backup/restore, install/java, junk
input and a closed input — with real keystrokes in and the menu's real output checked. The `every_key_screen` path opens
[4] [7] [P] [G] [W] [U] in turn and fails if any of them changes something or does not return to the menu.
**100 ways through the menu:** `npm run stress:menu100` presses every menu key in ten different ways (right answers, wrong
ones, negative numbers, a server started or stopped behind the menu's back, no internet…) and checks the screen and what
really changed. It uses a stand-in Java and stand-in download hosts, and keeps the input and output of every case.

**Real stress test of the menu:** `npm run stress` sets up a real Paper server with the project's own `install` and
`java` commands, then drives every menu path 100 times against it (hours). `npm run stress:net` installs each
server type and Java through the menu. On real Windows: Actions → *real menu stress* → Run workflow (opens the
menu through `Minecraft-Server.bat`, like a double-click).

## 🛰️ Free tunnel and online check (`scripts/`)

Two small helpers for when `bore.pub` (the tunnel behind `--share on`) is unreachable:

| Script | What it does |
|---|---|
| **`scripts/pinggy-tunnel.sh`** | Opens a free [Pinggy](https://pinggy.io) anonymous TCP tunnel (`ssh -R`) to the server's port (read from `server/mc-local.json`, or `MC_PORT`). No account, no router setup. The public address is appended to `~/minecraft-pinggy-tunnel.log`. A free tunnel lasts 60 minutes and gets a new address each time — run it under PM2 (`pm2 start scripts/pinggy-tunnel.sh --name mc-tunnel`) so it restarts itself. |
| **`scripts/online-test.mjs`** | A real Minecraft Server List Ping (handshake + status request, zero dependencies). Pings both `127.0.0.1:<port>` and the live tunnel address, writes one `ONLINE`/`OFFLINE` line to `~/minecraft-online-test.log`, and with `--no-heal` never touches anything. Without it, when the local server answers but the tunnel stays silent for 3 tries (a new address drops connected players, so one lost ping is not enough), it restarts PM2 `mc-tunnel` and re-tests the new address. `--watch` repeats every `MC_ONLINE_INTERVAL_S` seconds (default 300). **`status` and the menu ping the tunnel address live** — the newest `tcp://host:port` in `~/minecraft-pinggy-tunnel.log` is shown only when a Server List Ping answers it at that moment (never from a cached log line). |
| **`scripts/player-tunnels.mjs`** | **One tunnel per player.** Tails the server's `logs/latest.log`; every `"<name> joined the game"` opens a brand-new Pinggy tunnel just for that player (never shared with another player, a fresh address on every rejoin), saves it to `~/.mc-player-tunnels/<name>.json`, and tells the player the address in chat (via `mc-local command tell`). When the player leaves, the tunnel is closed. `node scripts/player-tunnels.mjs list` shows who has one. |

```bash
scripts/pinggy-tunnel.sh                     # in one terminal (or under PM2 as mc-tunnel)
node scripts/online-test.mjs --no-heal       # one check, report only
tail -f ~/minecraft-online-test.log          # the results
node scripts/player-tunnels.mjs              # per-player tunnels (PM2: mc-player-tunnels)
node scripts/player-tunnels.mjs list         # active player tunnels
```

If your server is directly reachable on a public IP (`status` prints the LAN address and the port), that address works without any tunnel — the Tunnel helper is for machines behind a router or CGNAT.

---

## ☁️ ch-cli — CraftHost from the terminal

```bash
export CRAFTHOST_API=https://crafthost-production.up.railway.app
node ch-cli.mjs login <email>            # prompts for the password (or set CRAFTHOST_PASSWORD)
node ch-cli.mjs list                    # your servers + status
node ch-cli.mjs status <server-id>       # details, live players/tps/RAM, join address
node ch-cli.mjs start <server-id>        # the 8-char id prefix from `list` works
node ch-cli.mjs stop <server-id>
node ch-cli.mjs logs <server-id>         # live console + stats
node ch-cli.mjs create <name> --type paper --version latest   # also --plan, --region
node ch-cli.mjs delete <server-id>      # asks you to type the server's name (scripts: --yes)
```

---

## 📦 Public jar catalog API

Need a server jar without opening a browser? CraftHost exposes a free public catalog — **every engine, every version, direct downloads**. No key, no login.

```bash
BASE=https://crafthost-production.up.railway.app/api/jars/catalog

curl $BASE                          # everything: all engines + all versions
curl $BASE/paper?limit=10           # one engine (paper, vanilla, purpur, fabric, neoforge)
curl $BASE/paper/1.21.1             # resolved: direct URL + build number
curl -LO $BASE/paper/LATEST/download   # just download the jar
```

- `LATEST` works everywhere; `spigot` is an alias for paper
- `/download` 302-redirects to the official upstream jar (PaperMC, Mojang, PurpurMC, FabricMC, NeoForge maven) — always the latest build for that version
- NeoForge returns the **installer** jar: run `java -jar` once to extract the server

---

## Tests

```bash
npm test            # offline: mc-local (fake Java, every OS), ch-cli (mock API), .bat launchers (Windows only)
npm run test:live   # RUN_NETWORK_TESTS=1 / RUN_BOOT_TEST=1 / RUN_JAVA_DOWNLOAD_TEST=1: real downloads, Java, a real Paper boot
```

GitHub Actions runs the offline suite on Linux, Windows and macOS on every push and pull request. Every night it also
runs the live suite, so a change on Paper's, Mojang's, Fabric's or Purpur's side shows up as a red build within a day.

---

## FAQ

**Is it safe to share my .bat?** No — the token inside lets anyone start/stop (not delete) your server. Treat it like a key. Re-download from the dashboard if leaked (the token stays the same today — delete+recreate the server to rotate it).

**Does the .bat work on Mac/Linux?** The cloud launcher `.bat` is Windows-only, but its endpoints are plain curl — see the four URLs above. To run a server **on your own** Mac or Linux PC, use `Minecraft-Server.command` / `minecraft-server.sh`.

**Does CraftHost cost money?** No. Free by design — cosmetic plan tiers only.

**Does my local server work without internet?** Yes, once it is installed (the server and its Java are in the `server` folder): start, stop, status, console commands, backups, restore and the menu make no network call. Install, update and the first Java download need the internet. With sharing on and no internet, the server still starts and friends on your Wi-Fi/LAN can still join; mc-local says so once and opens the tunnel by itself when the internet is back.

---

## Community & contact

- 💬 Discord: [discord.gg/zbHbSsCUua](https://discord.gg/zbHbSsCUua)
- 🐦 X: [@KhaledQ84Ever](https://x.com/KhaledQ84Ever)
- 📱 WhatsApp: [wa.me/96555828769](https://wa.me/96555828769)

## License

MIT © Khaled — see [LICENSE](LICENSE)
