<p align="center">
  <img src="assets/banner.svg" alt="run-minecraft-server-cli banner" width="100%">
</p>

# run-minecraft-server-cli

**Start, stop & control a Minecraft server — one double-click or one command.**
شغّل وتحكّم بسيرفر ماينكرافت — بضغطة واحدة أو بأمر واحد.

Made by the [CraftHost](https://crafthost-production.up.railway.app) team — free Minecraft hosting, English + Arabic.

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

| OS | Double-click | or in a terminal |
|---|---|---|
| Windows 10/11 | `Minecraft-Server.bat` | `Minecraft-Server.bat` |
| macOS | `Minecraft-Server.command` (first time: right-click → Open) | `./minecraft-server.sh` |
| Linux | `minecraft-server.sh` (run in terminal) | `./minecraft-server.sh` |

```
  ══════════════════════════════════════════════════
  MINECRAFT SERVER  · mc-local
  ══════════════════════════════════════════════════
  Folder : C:\Users\you\run-minecraft-server-cli\server
  Status : ● RUNNING (pid 4120)
  Server : paper 26.3   RAM 2048 MB   Port 25565
  Java   : java/jre-25/jdk-25.0.5+8-jre/bin/java.exe  ✓
  Join   : localhost:25565   same Wi-Fi/LAN: 192.168.1.20:25565
  ──────────────────────────────────────────────────
  [1] Start server          [5] Install / change version
  [2] Stop server           [6] Back up / restore
  [3] Restart server        [7] Settings (RAM, port, backups, sharing, restarts)
  [4] Send a command        [8] Get Java automatically
  [9] Open server folder    [P] Players (whitelist, operators)
  [G] Game settings (name, difficulty, game mode, players, PvP, view distance, hardcore, online mode)
  [W] Worlds (list, create, switch, rename, delete)
  [M] Mods (turn on/off, remove)         ← only on a Fabric, Forge or NeoForge server
  [U] Update to the newest Minecraft (backs up first)   [L] العربية   [0] Exit
```

First run: press **Enter** and it sets up the newest Paper server and the Java it needs (Temurin from adoptium.net,
checksum-verified, kept inside the `server` folder — nothing installed system-wide), then asks whether friends
anywhere may join. Then **[1]** starts it; that window is the server console — type `stop` to save and return to
the menu. With sharing on, the console shows **`Friends anywhere can join: bore.pub:NNNNN`** — your friends add
that address in Minecraft (Multiplayer → Add Server). No account, no router settings; the address changes each
start. Friends on the same Wi-Fi can always use your PC's local address (shown in the menu).
**[L]** switches the menu to Arabic (القائمة بالعربية) and back; `--lang ar` sets it from the command line. Only the
menu is translated: messages from the commands it runs stay English. Arabic needs a terminal that shows right-to-left
text (macOS Terminal and most Linux terminals do; the Windows console and Windows Terminal may show the letters in the
wrong order).
**[P] Players** shows who is allowed and who is an operator, turns the whitelist on or off, and adds or removes
players and operators (adding needs the server running, because Minecraft checks the account).
**[G] Game settings** edits the nine settings owners change most in `server.properties` — server name, difficulty,
game mode, max players, PvP, view distance, simulation distance, hardcore and online mode. Every answer is checked
before it is written (a bad one changes nothing and says what is allowed; the name may be Arabic and keeps § colours).
While the server runs, difficulty is applied at once through its console and the other eight ask you to stop first — a
running Minecraft server keeps them in memory and writes `server.properties` itself, so a change made under it could
vanish. Turning online mode off, or hardcore on, prints a plain warning first.
**[W] Worlds** lists every world folder in `server/` with its size and which one the server plays (`level-name` in
`server.properties`). You can create a world (name, seed, and the type — default, flat, amplified or large biomes;
Minecraft builds it at the next start), switch to another one, rename one (all three of its folders move together, and
the active name follows), or delete one. A delete never removes anything: the folders are moved into
`deleted-<name>-<time>/`, and the active world and the menu's typed confirmation are both required. Every world in the
folder is included in a backup, not only the one being played.
**[M] Mods** (Fabric, Forge and NeoForge servers) lists the mods in `server/mods`, turns one off or back on, or
deletes it after asking. A mod that is off is kept as `<name>.jar.disabled`, which the loader skips, so you can try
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
node mc-local.mjs init --motd "Alex's server"  # the name players see in their server list (default "My Minecraft Server"; Arabic and § colours work); server stopped
node mc-local.mjs init --share on       # friends anywhere can join: start prints a bore.pub address (--share off to stop)
node mc-local.mjs status                # running? version, port, join addresses, last backup
node mc-local.mjs stop                  # saves the world, waits for exit
node mc-local.mjs menu                  # the interactive menu
```

In the menu, **[7] Settings** asks the same at the end: answer **y** to "More settings" to set the start time limit, the freeze watch and the daily restart.

While the server runs, **[U]** offers **[1] Update when nobody is playing** (the same as `update --when-empty`) or **[2] Stop it now and update**; a waiting update shows at the top of the menu, and [U] cancels it.

**بالعربية — السيرفر يصلح نفسه:** أثناء التشغيل (`start`) يعيد mc-local تشغيل السيرفر بعد الانهيار ويشرح السبب
(`--auto-restart`)، ويوقف سيرفراً لا يكتمل تشغيله بعد مهلة مع حفظ العالم (`--start-timeout`)، ويراقب السيرفر
المتجمّد ويعيد تشغيله (`--watchdog`)، ويعيد التشغيل يومياً في ساعة تختارها مع تنبيه اللاعبين في الدردشة
(`--restart-daily 04:00`)، ويحدّث عندما لا يلعب أحد دون طرد أي لاعب (`update --when-empty`، والإلغاء بـ `--cancel`).
كل ذلك متاح من القائمة أيضاً: **[7]** الإعدادات ← "إعدادات أخرى"، و **[U]** أثناء التشغيل.

**Newest by default:** a new folder is set up for the newest Minecraft (26.3 today), and the menu's first screen
offers to install it — newest Paper plus **Java 25** — with one Enter. `start` also fetches the Java a server
needs by itself (into `<folder>/java`) when none is set up; a Java you chose with `--java` is never swapped.
The server jar is always downloaded from its official source, never bundled (Mojang's EULA forbids redistributing it).

Supported engines: **paper · vanilla · fabric · purpur · forge · neoforge**. Forge and NeoForge (for mods) are set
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
- `backup` writes a standard `.zip` with a built-in zip writer (ZIP64 for big worlds) — no `zip`/`tar` needed, and
  files a running server keeps locked are skipped instead of failing the backup. Autosave is paused only while a
  backup is running and comes back on its own, even if the backup is interrupted. `restore` checks every file's CRC
  and only accepts `world*/` paths before touching anything, and keeps the replaced world as `world.before-restore-…`.
- **Sharing (`--share on`)** opens a free [bore](https://github.com/ekzhang/bore) tunnel to `bore.pub` while the
  server runs (the program is downloaded once into `<folder>/tools`, checksum-verified). Anyone who has the address
  can try to join: keep `online-mode=true`, and for friends only type `whitelist on` and `whitelist add <name>`
  in the console. The address changes each start; `status` and the menu show the current one.
- **When a download host is down**, mc-local uses the same file from its official second source, checked with
  the same hash: Java from Adoptium's releases on GitHub when api.adoptium.net fails, vanilla's version files from
  launchermeta.mojang.com and its jar from launcher.mojang.com when piston-meta / piston-data fail. It says which
  host it switched to. Paper, Purpur, Fabric, Forge and NeoForge have no official second source, so there it says
  plainly "<host> is not answering right now (HTTP 503). Nothing was changed; try again later." — never an
  unofficial mirror.
- `start` checks Java before booting: Minecraft 26.1+ needs **Java 25**, 1.20.5–1.21.x **Java 21**, 1.18–1.20.4
  **Java 17** — and tells you how to get it (`mc-local java`). It also refuses a port that's already taken.

**Install stress test:** `npm run stress:install` runs every way a server gets installed 100 times each — all six
types (Forge/NeoForge through a stand-in installer, including one killed half-way or failing), `latest` and exact versions, re-installs, the Java download, the menu's first run, `start` fetching Java —
over hosts and connections that misbehave (drops, corrupt files, HTTP 500, web pages instead of jars, no
connection, one host down while its second source works, two installs at once, an install killed half-way). It uses stand-ins for the download hosts, so it is
safe to loop.

**Real stress test of the menu:** `npm run stress` sets up a real Paper server with the project's own `install` and
`java` commands, then drives every menu path 100 times against it (hours). `npm run stress:net` installs each
server type and Java through the menu. On real Windows: Actions → *real menu stress* → Run workflow (opens the
menu through `Minecraft-Server.bat`, like a double-click).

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
