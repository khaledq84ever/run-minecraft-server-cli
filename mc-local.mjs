#!/usr/bin/env node
// mc-local — run a Minecraft server on your own computer (Windows, macOS, Linux).
// One file, no npm dependencies: needs Node 22+ and (it can fetch this for you) Java.
import { spawn, spawnSync } from "child_process";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import {
  readFileSync, writeFileSync, existsSync, mkdirSync, statSync, unlinkSync, renameSync, rmSync, chmodSync,
  createWriteStream, copyFileSync, appendFileSync, linkSync, readdirSync, openSync, readSync, writeSync, closeSync, fstatSync, statfsSync,
} from "fs";
import { promises as dnsp } from "dns";
import { createConnection, createServer } from "net";
import { freemem, homedir, networkInterfaces, totalmem, uptime } from "os";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";
import { join, resolve, isAbsolute, relative, basename, dirname, sep } from "path";
import { fileURLToPath } from "url";
import { parseArgs } from "util";
import * as zlib from "zlib";

// `mc-local status | head` closes our stdout early, and a closed terminal window makes writes fail with EPIPE or
// EIO. A dead screen is not a reason to die mid-stop: while a server is being supervised the stop-and-save must
// still finish (a crash here left Java running with nobody at its console). Ignore those two codes then; when no
// server is running, a closed pipe still ends the command quietly instead of with a Node stack trace.
let serverSupervised = false;
const onScreenError = (err) => {
  if (err.code !== "EPIPE" && err.code !== "EIO") throw err;
  if (!serverSupervised) process.exit(0);
};
process.stdout.on("error", onScreenError);
process.stderr.on("error", onScreenError);
// The terminal closing also kills stdin reads with EIO/EPIPE; that is not a crash either.
process.stdin.on("error", (err) => { if (err.code !== "EPIPE" && err.code !== "EIO") throw err; });

const HELP = `
Usage: mc-local <command> [args] [options]

Commands:
  menu                    Interactive menu (what the double-click launchers open)
  menu --start            Run the server straight away in this window (the console), no menu
  init [dir]              Create server directory with default files
  install <type> <ver>    Install a server: paper, vanilla, fabric, purpur, forge, neoforge, quilt; <ver> may be 'latest'
  install custom <file.jar>  Run a server jar you already have (nothing is downloaded; copied in as server.jar)'
  java [version]          Download a private Java into <dir>/java (default: what the server needs;
                          start does this by itself when no suitable Java is found)
  start [dir]             Start the server; this terminal becomes its console
  stop [dir]              Stop the running server (saves the world, waits for exit)
  restart [dir]           Stop, wait for exit, start again
  status [dir]            Show server status & stats
  console [dir]           Same as start (the console is the start terminal)
  command <cmd>           Send one console command to the running server (e.g. command op Steve);
                          the rest of the line is sent as typed, negative numbers too (command tp Steve 0 64 -200)
  backup [dir]            Zip every world folder (safe while running)
  backup verify [zip]     Check a backup without restoring it (CRCs, sizes, and that each world has its level.dat)
  restore [backup.zip]    Put a backup's worlds back (default: the newest); the current ones are kept aside
  update [dir]            Back up the worlds, then move to the newest Minecraft of the same type (and its Java);
                          with mods for the old version it stops — --force moves them to mods-before-<version>/
                          --when-empty: while it runs, wait until nobody is playing (players are told in chat),
                          then save, update and start again by itself; --cancel drops a waiting update
  mods [list]             Fabric/Forge/NeoForge: list the mods in mods/ (on and off)
  mods off|on <mod>       Turn a mod off (kept as <mod>.jar.disabled) or back on; <mod> = its number or name
  mods remove <mod>       Delete a mod file (the server must be stopped to change mods)
  plugins [list]          Paper/Purpur: list the plugins in plugins/
  plugins off|on|remove <plugin>  Turn one off (kept as .jar.disabled), on again, or delete it
  servers                 The servers in this folder (a launcher root holds several)
  worlds [list]           Every world in the folder: which one the server plays, and its size
  worlds new <name>       Make a new world (Minecraft builds it at the next start), with --seed and --type
  worlds use <name>       Play that world from the next start (server.properties level-name)
  worlds rename <old> <new>  Rename a world's folders; the level-name follows when it was the active one
  worlds import <path>    Bring in a world from a folder or .zip (never overwrites; --name <name> to rename it)
  worlds delete <name>    Move a world aside into deleted-<name>-<time>/ (never the active one; --yes for scripts)
  gamerules [list]        The world's game rules (keepInventory, doDaylightCycle, …) and their values
  gamerules set <rule> <value>  Change one (the server must be running: it applies and saves it)
  datapacks [list]        The world's datapacks (world/datapacks) and which are on
  datapacks enable|disable <pack>  Turn one on or off (the server must be running)
  icon <file.png>         Set server-icon.png (Minecraft needs exactly 64×64; the server must be stopped)
  ops [list]              Who is an operator and their level (1-4)
  ops set <name> <level>  Change one operator's level (the server must be stopped: it lives in ops.json)
  modrinth search <words>  Find mods/plugins on Modrinth for this server's Minecraft version and loader
  modrinth install <slug>  Install one (and its required dependencies) into mods/ or plugins/, sha512-checked
  modrinth outdated        Which installed files have a newer version on Modrinth (--update installs them)
  modrinth compat [ver]    Which mods have a build for that Minecraft (default: the newest) — checks, changes nothing

Options:
  --dir   <path>          Server directory (default: $MC_LOCAL_DIR or current dir)
  --java  <path>          Java executable (default: java)
  --ram   <MB>            Max heap MB (default: 1024)
  --port  <port>          Server port (default: 25565)
  --print-url             install/java/update: print the resolved download URL, don't download
  --force                 stop: kill the server if its console can't be reached (unsaved changes are lost)
                          install/java: download again even if already up to date
                          restore: put back a backup saved by a newer Minecraft than this world
  --share on|off          Let friends anywhere join through a free tunnel (bore.pub): start prints the address
  --backup-every <min>    While running, back up every <min> minutes (0 = off) as backup-auto-*.zip
  --keep <n>              Keep the newest <n> automatic backups (default 10); manual ones are never deleted
  --auto-restart on|off   After a crash, start the server again (default on; waits 5 s, 30 s, 2 min; gives up
                          after 3 crashes in 10 minutes). Ctrl+C or 'mc-local stop' cancels a waiting restart
  --start-timeout <min>   If the server has not finished starting after <min> minutes, stop it (saving first) and
                          show why (default 10; 20 for Forge/NeoForge; 0 = no limit)
  --watchdog on|off       While running, ask a server that has gone quiet for 2 min for 'list'; one silent for
                          5 min is frozen: its thread dump goes to logs/hang-*.txt, then it is ended and (with
                          --auto-restart on) started again (default on)
  --restart-daily HH:MM   While running, restart every day at HH:MM (24-hour, this computer's time), with chat
                          warnings 5 min, 1 min and 10 s before; it saves first; off = no daily restart
  --motd <name>           init: the server's name in the players' server list (default "My Minecraft Server");
                          only while it is stopped
  --accept-eula           init/start: you agree to the Minecraft EULA (https://aka.ms/MinecraftEULA), saved in
                          eula.txt; start refuses until you have (the menu asks instead)
  --seed <seed>           worlds new: the world's seed (a number or one word; default: random)
  --type <kind>           worlds new: default, flat, amplified or large_biomes (written the 1.16+ way)
  --yes                   worlds delete: skip the typed confirmation (scripts; the world is kept aside anyway)
  --name <name>           worlds import: the folder name to import it as (default: from the folder or zip name)
  --copy-to <folder>      backup/init: also copy each backup to this folder (another disk); off = stop copying
  --fabric-api            install fabric: also add Fabric API to mods/ (most Fabric mods need it)

  --java/--ram/--port/--share/--backup-every/--keep/--auto-restart/--start-timeout/--watchdog/--restart-daily are saved to mc-local.json and used from then on.

Files:
  mc-local.json           Server config (auto-created on init)
  server.jar              Server JAR
  world/                  World data directory
`;

const USER_AGENT = "run-minecraft-server-cli/1.62.3 (+https://github.com/khaledq84ever/run-minecraft-server-cli)";
const SELF = fileURLToPath(import.meta.url);
const IS_WIN = process.platform === "win32";
/** Set by the menu for the commands it runs: advice then names menu entries, not command-line flags. */
const IN_MENU = process.env.MC_LOCAL_MENU === "1";
const hint = (menu, cli) => (IN_MENU ? menu : cli);

/**
 * JVM options passed before -jar: Aikar's G1 flags (https://docs.papermc.io/paper/aikars-flags), the tuning
 * PaperMC recommends — shorter GC pauses, so less lag. Every one must be accepted by Java 17+ (tested).
 */
const JVM_FLAGS = ["-XX:+UseG1GC", "-XX:+ParallelRefProcEnabled", "-XX:MaxGCPauseMillis=200", "-XX:+UnlockExperimentalVMOptions", "-XX:+DisableExplicitGC", "-XX:+AlwaysPreTouch", "-XX:G1NewSizePercent=30", "-XX:G1MaxNewSizePercent=40", "-XX:G1HeapRegionSize=8M", "-XX:G1ReservePercent=20", "-XX:G1HeapWastePercent=5", "-XX:G1MixedGCCountTarget=4", "-XX:InitiatingHeapOccupancyPercent=15", "-XX:G1MixedGCLiveThresholdPercent=90", "-XX:G1RSetUpdatingPauseTimePercent=5", "-XX:SurvivorRatio=32", "-XX:+PerfDisableSharedMem", "-XX:MaxTenuringThreshold=1"];

/** Aikar's values for heaps above 12 GB. */
const BIG_HEAP_FLAGS = { G1NewSizePercent: "40", G1MaxNewSizePercent: "50", G1HeapRegionSize: "16M", G1ReservePercent: "15", InitiatingHeapOccupancyPercent: "20" };

function jvmFlags(ramMb) {
  if (ramMb < 512) return JVM_FLAGS.slice(0, 3); // Aikar's survivor sizing needs a 256 MB+ heap; a hand-edited tiny one still boots
  if (ramMb <= 12 * 1024) return JVM_FLAGS;
  return JVM_FLAGS.map((f) => {
    const m = /^-XX:(\w+)=/.exec(f);
    return m && BIG_HEAP_FLAGS[m[1]] ? `-XX:${m[1]}=${BIG_HEAP_FLAGS[m[1]]}` : f;
  });
}

/** The Java the newest Minecraft needs (26.x: 25, the current LTS). Used while the version is still "latest". */
const LATEST_JAVA = 25;
const DEFAULT_CONFIG = { java: "java", ram_mb: 1024, port: 25565, type: "paper", version: "latest", backup_every_min: 0, backup_keep: 10, share: false, auto_restart: true };
const SERVER_TYPES = ["paper", "vanilla", "fabric", "purpur", "forge", "neoforge", "quilt"];
/** A server started from a jar the owner already has: it is run as-is, and nothing is downloaded for it. */
const CUSTOM_TYPE = "custom";
/** How a server is named in status, the menu and lists: the custom one has no version mc-local knows. */
const typeLabel = (cfg) => (cfg.type === CUSTOM_TYPE ? "custom (your own jar)" : `${cfg.type} ${cfg.version}`);
/** Installed by their own installer (a Java program) and started through the argument file it writes. */
const MODDED = ["forge", "neoforge"]; // started through an argument file their installer writes
/** Server types that load mods from mods/ (Quilt loads Fabric mods too, so it takes both kinds). */
const MOD_LOADERS = ["fabric", "quilt", "forge", "neoforge"];
/** Installed by running a Java installer; Quilt's writes a launch jar instead of an argument file. */
const INSTALLER_TYPES = ["forge", "neoforge", "quilt"];
const QUILT_MAVEN = "https://maven.quiltmc.org/repository/release";
/** What Quilt's installer leaves to start the server with. */
const QUILT_LAUNCH = "quilt-server-launch.jar";
const WORLDS = ["world", "world_nether", "world_the_end"];
/** Every world is a folder plus its two dimensions: <name>, <name>_nether, <name>_the_end. */
const WORLD_SUFFIXES = ["", "_nether", "_the_end"];
/** A world name that is also a safe folder name: 1–32 letters, digits, - or _. */
const WORLD_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
/** server.properties level-type, in the words 1.16 and later read. */
const WORLD_TYPES = { default: "minecraft:normal", flat: "minecraft:flat", amplified: "minecraft:amplified", large_biomes: "minecraft:large_biomes" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Pause before a retry; the tests shorten it. */
const RETRY_MS = Number(process.env.MC_LOCAL_RETRY_MS) || 1000;

// ---------------------------------------------------------------- config

/** What each saved setting must look like, and the command that sets it again. */
const CONFIG_RULES = {
  ram_mb: [(v) => Number.isInteger(v) && v >= 512 && v <= 1_048_576, "a whole number of MB, 512 or more", "mc-local init --ram <MB>"],
  port: [(v) => Number.isInteger(v) && v >= 1 && v <= 65535, "a whole number between 1 and 65535", "mc-local init --port <number>"],
  backup_every_min: [(v) => Number.isInteger(v) && v >= 0 && v <= 10_080, "a whole number of minutes, 0 to 10080", "mc-local init --backup-every <minutes>"],
  backup_keep: [(v) => Number.isInteger(v) && v >= 1 && v <= 1000, "a whole number between 1 and 1000", "mc-local init --keep <n>"],
  share: [(v) => typeof v === "boolean", "true or false", "mc-local init --share on|off"],
  auto_restart: [(v) => v === undefined || typeof v === "boolean", "true or false", "mc-local init --auto-restart on|off"],
  watchdog: [(v) => v === undefined || typeof v === "boolean", "true or false", "mc-local init --watchdog on|off"],
  restart_daily: [(v) => v === undefined || (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)), 'a time like "04:00" (24-hour)', "mc-local init --restart-daily HH:MM|off"],
  start_timeout_min: [(v) => v === undefined || (Number.isInteger(v) && v >= 0 && v <= 1440), "a whole number of minutes, 0 to 1440", "mc-local init --start-timeout <minutes>"],
  java: [(v) => typeof v === "string" && v !== "" && !/["\r\n]/.test(v), "the path of the java program", "mc-local java"],
  backup_copy_to: [(v) => v === undefined || (typeof v === "string" && v.trim() !== "" && !/["\r\n]/.test(v)), "a folder path, or leave it out", "mc-local init --copy-to <folder>|off"],
  type: [(v) => v === CUSTOM_TYPE || SERVER_TYPES.includes(v), `one of ${SERVER_TYPES.join(", ")} (or ${CUSTOM_TYPE})`, "mc-local install <type> <version>"],
  // Part of a path under libraries/: digits first, no slashes.
  loader: [(v) => v === undefined || (typeof v === "string" && /^\d[\w.+-]*$/.test(v)), 'a Forge/NeoForge version like "26.3.0.113"', "mc-local install <type> <version>"],
  version: [(v) => typeof v === "string" && v !== "", 'a version in quotes, like "1.21.1"', "mc-local install <type> <version>"],
};
const FLAG_KEYS = { ram: "ram_mb", port: "port", "backup-every": "backup_every_min", keep: "backup_keep", share: "share", java: "java", "auto-restart": "auto_restart", "start-timeout": "start_timeout_min", watchdog: "watchdog", "restart-daily": "restart_daily", "copy-to": "backup_copy_to" };
/** The settings the given command-line flags are about to replace (so a bad saved value doesn't block its own fix). */
const replacedBy = (flags) => Object.keys(FLAG_KEYS).filter((f) => flags[f] !== undefined).map((f) => FLAG_KEYS[f]);

/**
 * Reads mc-local.json over the defaults. A value of the wrong kind (the file is often edited by hand) is
 * named here with its fix, instead of surfacing later as a raw error from Java or Node. Settings listed in
 * `replacing` are about to be overwritten: a bad one falls back to its default instead of failing.
 */
function loadConfig(dir, replacing = [], { menu = IN_MENU } = {}) {
  const p = join(dir, "mc-local.json");
  if (!existsSync(p)) return { ...DEFAULT_CONFIG };
  const repair = (menu ? "Choose [R] to repair it" : "Run 'mc-local init' to repair it") +
    ": the settings that can still be read are kept, and the damaged file is saved beside it.";
  let saved;
  let text = "";
  try {
    text = readConfigText(p);
    saved = JSON.parse(text);
  } catch (err) {
    // Words, not the parser's message ("Unterminated string in JSON at position 60"); its line number helps.
    const at = /line (\d+) column (\d+)/.exec(err.message);
    const why = text.trim() === "" ? "it is empty"
      : text.includes("\0") ? "it holds empty bytes, as a file does after a crash or a full disk while it was written"
      : `it is cut off or damaged${at ? ` (the problem is at line ${at[1]}, column ${at[2]})` : ""}`;
    throw new DamagedConfig(`${p} is not valid JSON: ${why}. ${repair}`);
  }
  if (saved === null || typeof saved !== "object" || Array.isArray(saved)) {
    throw new DamagedConfig(`${p} must hold settings in { }, but it holds ${Array.isArray(saved) ? "a list" : JSON.stringify(saved).slice(0, 60)}. ${repair}`);
  }
  const cfg = { ...DEFAULT_CONFIG, ...saved };
  for (const [key, [ok, wanted, fix]] of Object.entries(CONFIG_RULES)) {
    if (ok(cfg[key])) continue;
    if (replacing.includes(key)) { cfg[key] = DEFAULT_CONFIG[key]; continue; }
    throw new Error(`${p}: "${key}" must be ${wanted}, but it is ${JSON.stringify(cfg[key])}. Set it again with '${fix}', or fix the file.`);
  }
  return cfg;
}

/** mc-local.json that can't be read as settings at all (cut off, empty, NUL bytes, not { }): `init` repairs it. */
class DamagedConfig extends Error {}

/** The text of mc-local.json. Windows Notepad's "UTF-8 with BOM" puts a byte-order mark first: still fine. */
const readConfigText = (p) => readFileSync(p, "utf-8").replace(/^\uFEFF/, "");

/** The settings that can still be read from a damaged mc-local.json: each "key": value whose value is whole
 *  (followed by , or }, so a number cut off in the middle, like port 255 of 25570, is not trusted) and passes
 *  its rule. NUL bytes are not removed first: that could join two pieces into a wrong value. */
function salvageConfig(text) {
  const found = {};
  const re = /"([a-z_]+)"\s*:\s*("(?:[^"\\\u0000-\u001f]|\\.)*"|-?\d+(?:\.\d+)?|true|false)(?=\s*[,}])/g;
  for (const [, key, raw] of text.matchAll(re)) {
    if (!Object.hasOwn(CONFIG_RULES, key)) continue;
    let v;
    try { v = JSON.parse(raw); } catch { continue; } // e.g. a bad escape: not a value
    if (CONFIG_RULES[key][0](v)) found[key] = v;
  }
  return found;
}

/** The kept settings that differ from the defaults, in words, for "Kept from it: …" ("" when none do). */
function describeSettings(all) {
  const values = Object.fromEntries(Object.entries(all).filter(([k, v]) => v !== DEFAULT_CONFIG[k]));
  const say = { ram_mb: (v) => `RAM ${v} MB`, port: (v) => `port ${v}`, share: (v) => `sharing ${v ? "on" : "off"}`,
    backup_every_min: (v) => (v ? `backup every ${v} min` : "automatic backups off"), backup_keep: (v) => `keep ${v} backups`,
    auto_restart: (v) => `restart after a crash ${v ? "on" : "off"}`, watchdog: (v) => `freeze watch ${v ? "on" : "off"}`,
    start_timeout_min: (v) => `start time limit ${v ? v + " min" : "none"}`,
    java: (v) => `Java ${v}`, type: (v) => `type ${v}`, version: (v) => `version ${v}`, loader: (v) => `loader ${v}` };
  return Object.entries(values).map(([k, v]) => (say[k] ? say[k](v) : `${k} ${v}`)).join(", ");
}

/** Replaces a damaged (or wrong-valued) mc-local.json with the defaults plus what can still be read from it.
 *  The old file is copied aside first, so it is never lost, even if writing the new one fails. */
function repairConfig(dir) {
  const p = join(dir, "mc-local.json");
  let text = "";
  try { text = readConfigText(p); } catch {} // unreadable: nothing to keep, the defaults it is
  const kept = salvageConfig(text);
  const copy = `${p}.bad-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  copyFileSync(p, copy);
  saveConfig(dir, { ...DEFAULT_CONFIG, ...kept });
  return { copy, kept };
}

/** Written whole or not at all: a crash or full disk mid-write must not leave half a settings file. */
function saveConfig(dir, cfg) {
  const p = join(dir, "mc-local.json");
  const tmp = `${p}.${process.pid}.tmp`;
  const text = JSON.stringify(cfg, null, 2);
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, p);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    if (!["EPERM", "EACCES", "EBUSY"].includes(err.code)) throw err;
    writeFileSync(p, text); // Windows: the file is held open (antivirus, an editor) — write it in place
  }
}

/** For the menu: the settings with every wrong value replaced by its default, plus what was wrong (or null).
 *  The menu stays open with this, so the user can fix the value in [7] or reset the file with [R]. */
function loadConfigForMenu(dir) {
  try { return { cfg: loadConfig(dir, [], { menu: true }), broken: null }; } catch (err) {
    let saved = {};
    try { const s = JSON.parse(readConfigText(join(dir, "mc-local.json"))); if (s && typeof s === "object" && !Array.isArray(s)) saved = s; } catch {} // unreadable or not JSON: all defaults, err.message says why
    const cfg = { ...DEFAULT_CONFIG, ...saved };
    for (const [key, [ok]] of Object.entries(CONFIG_RULES)) if (!ok(cfg[key])) cfg[key] = DEFAULT_CONFIG[key];
    return { cfg, broken: err.message };
  }
}

/** What the menu calls each setting: someone using the menu never typed a --flag. */
const MENU_NAMES = { ram: "RAM", port: "Port", "backup-every": "Automatic backup minutes", keep: "Backups to keep", "start-timeout": "Start time limit", "java version": "Java version" };
function positiveInt(name, value, max, min = 1) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    const what = IN_MENU ? MENU_NAMES[name] : name === "java version" ? "The Java version" : `--${name}`;
    throw new Error(`${what} must be a whole number between ${min} and ${max}`);
  }
  return n;
}

/** Applies --java/--ram/--port to the saved config (and server.properties for the port). */
function applyFlags(dir, cfg, flags) {
  let changed = false;
  if (flags.java !== undefined) {
    if (/["\r\n]/.test(flags.java)) throw new Error("--java must be a path to the java executable");
    cfg.java = flags.java;
    changed = true;
  }
  if (flags.ram !== undefined) { cfg.ram_mb = positiveInt("ram", flags.ram, 1_048_576, 512); changed = true; } // MC needs 512+
  if (flags["copy-to"] !== undefined) {
    const v = String(flags["copy-to"]).trim();
    if (/^off$/i.test(v)) delete cfg.backup_copy_to;
    else if (v === "") throw new Error("--copy-to needs a folder path (or off to stop copying)");
    else cfg.backup_copy_to = resolve(dir, v);
    changed = true;
  }
  if (flags.share !== undefined) {
    if (!/^(on|off)$/i.test(flags.share)) throw new Error("--share must be on or off");
    cfg.share = /^on$/i.test(flags.share);
    changed = true;
  }
  if (flags["auto-restart"] !== undefined) {
    if (!/^(on|off)$/i.test(flags["auto-restart"])) throw new Error("--auto-restart must be on or off");
    cfg.auto_restart = /^on$/i.test(flags["auto-restart"]);
    changed = true;
  }
  if (flags["restart-daily"] !== undefined) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(flags["restart-daily"].trim());
    if (/^off$/i.test(flags["restart-daily"].trim())) delete cfg.restart_daily;
    else if (m && Number(m[1]) < 24 && Number(m[2]) < 60) cfg.restart_daily = `${m[1].padStart(2, "0")}:${m[2]}`;
    else throw new Error(`${hint("Daily restart time", "--restart-daily")} must be a time like 04:00 (24-hour), or off`);
    changed = true;
  }
  if (flags.watchdog !== undefined) {
    if (!/^(on|off)$/i.test(flags.watchdog)) throw new Error("--watchdog must be on or off");
    cfg.watchdog = /^on$/i.test(flags.watchdog);
    changed = true;
  }
  if (flags["backup-every"] !== undefined) { cfg.backup_every_min = positiveInt("backup-every", flags["backup-every"], 10_080, 0); changed = true; }
  if (flags.keep !== undefined) { cfg.backup_keep = positiveInt("keep", flags.keep, 1000); changed = true; }
  if (flags["start-timeout"] !== undefined) { cfg.start_timeout_min = positiveInt("start-timeout", flags["start-timeout"], 1440, 0); changed = true; }
  if (flags.port !== undefined) {
    cfg.port = positiveInt("port", flags.port, 65535);
    changed = true;
    if (existsSync(join(dir, "server.properties"))) syncProperties(dir, cfg.port);
  }
  if (changed && existsSync(dir)) saveConfig(dir, cfg);
  return cfg;
}

// ---------------------------------------------------------------- process state

const pidFile = (dir) => join(dir, ".mc-local.pid");
/** Holds the pid of an mc-local waiting to start the server again after a crash. */
const restartFile = (dir) => join(dir, ".mc-local.restart");
/** Written by `stop` before it signals or kills Java: that exit was asked for, so it isn't a crash. */
const stoppingFile = (dir) => join(dir, ".mc-local.stopping");
/** Written by `start` while an `update --when-empty` waits for everyone to leave: the version it goes to. */
const pendingUpdateFile = (dir) => join(dir, ".mc-local.update");
/** The version a running server waits to update to (update --when-empty), or null. */
function pendingUpdate(dir) {
  try { return readFileSync(pendingUpdateFile(dir), "utf-8").trim() || null; } catch { return null; } // none waiting
}
const RESTART_WAIT_S = [5, 30, 120];
const MS_PER_S = Number(process.env.MC_LOCAL_RESTART_MS_PER_S) || 1000; // tests shorten the waits
/** The start time limit's own clock, so tests that shorten the restart waits don't also shorten it. */
const START_MS_PER_S = Number(process.env.MC_LOCAL_START_MS_PER_S) || 1000;
/** The freeze watch: a server quiet for WATCH_PING_S is asked "list"; one that printed nothing at all for
 *  WATCH_HANG_S is frozen. Minecraft's own watchdog ends a single tick over 60 s, so 5 silent minutes in which
 *  even "list" got no answer is a server that is stuck, not busy. */
const WATCH_MS_PER_S = Number(process.env.MC_LOCAL_WATCH_MS_PER_S) || 1000;
const WATCH_CHECK_S = 10, WATCH_PING_S = 120, WATCH_HANG_S = 300;
/** update --when-empty: ask "list" every UPDATE_POLL_S; go once nobody was on for UPDATE_EMPTY_S (someone may be
 *  reconnecting); remind the players in chat every UPDATE_REMIND_S. */
const UPDATE_MS_PER_S = Number(process.env.MC_LOCAL_UPDATE_MS_PER_S) || 1000;
const UPDATE_POLL_S = 30, UPDATE_EMPTY_S = 60, UPDATE_REMIND_S = 600;
/** The clock for daily restarts. Tests set MC_LOCAL_CLOCK="<shift ms>,<speed>" to start it just before a chosen
 *  time and run it faster. */
const [CLOCK_SHIFT = 0, CLOCK_SPEED = 1] = (process.env.MC_LOCAL_CLOCK || "").split(",").map(Number).map((n) => (Number.isFinite(n) ? n : undefined));
const CLOCK_T0 = Date.now();
const clockNow = () => CLOCK_T0 + (Date.now() - CLOCK_T0) * (CLOCK_SPEED || 1) + (CLOCK_SHIFT || 0);
/** The next time it is HH:MM here, after `from` (ms). setDate keeps it right across a daylight-saving change. */
function nextDaily(hhmm, from) {
  const [h, m] = hhmm.split(":").map(Number);
  const t = new Date(from);
  t.setHours(h, m, 0, 0);
  if (t.getTime() <= from) t.setDate(t.getDate() + 1);
  return t.getTime();
}
/** Warnings before a daily restart (seconds before it); one later than this past the time = it was missed. */
const DAILY_WARN_S = [300, 60, 10], DAILY_MISSED_S = 600;
/** How long to wait, after asking a server that never got ready to stop, before ending it. */
const STOP_GRACE_S = 60;
/** Minutes a server may take to reach "Done (" (0 = no limit). Forge/NeoForge load hundreds of libraries and mods. */
const startTimeoutMin = (cfg) => cfg.start_timeout_min ?? (["forge", "neoforge"].includes(cfg.type) ? 20 : 10);

/** pid of the mc-local that is waiting to restart the server after a crash, or null. */
function restartWaiter(dir) {
  if (!existsSync(restartFile(dir))) return null;
  let pid = 0;
  try { pid = Number(readFileSync(restartFile(dir), "utf-8").trim()); } catch {}
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return null;
  try { process.kill(pid, 0); return pid; } catch (err) { if (err.code === "EPERM") return pid; }
  try { unlinkSync(restartFile(dir)); } catch {}
  return null;
}
const controlFile = (dir) => join(dir, ".mc-local.ctl");

function readPid(dir) {
  // Read without checking first: a closing server can delete it between a check and the read, and `stop`, which
  // watches for exactly that, then failed with ENOENT though the server had stopped.
  let text;
  try { text = readFileSync(pidFile(dir), "utf-8"); } catch (err) { if (err.code === "ENOENT") return null; throw err; }
  const pid = parseInt(text.trim(), 10);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/** Removes a state file. One that can't be deleted (a folder that refuses deletes, or on Windows a file an
 *  antivirus holds open) is emptied instead: every reader treats an empty file as none, so a cancelled update
 *  or a finished run is never shown as still there. Already gone is the goal, not an error. */
function forgetFile(f) {
  try { unlinkSync(f); } catch (err) {
    if (err.code === "ENOENT") return;
    try { writeFileSync(f, ""); } catch { console.error(`[mc-local] Could not remove ${f} — delete it by hand if a stopped server still shows as running or updating.`); }
  }
}

function clearState(dir) {
  for (const f of [pidFile(dir), controlFile(dir), pendingUpdateFile(dir)]) forgetFile(f);
}

/** Is this pid still the server mc-local started? Its command line ends in "nogui" (every server mc-local starts
 *  does). false = it now belongs to another program (the server died without cleaning up and the OS gave its
 *  number away); null = this OS won't say. Linux reads /proc (cheap); elsewhere `ps` / `tasklist` is asked, so
 *  callers only do that before they signal a process. */
function isServerProcess(pid, { cheapOnly = false } = {}) {
  if (process.platform === "linux") {
    try { return readFileSync(`/proc/${pid}/cmdline`, "utf-8").split("\0").includes("nogui"); }
    catch (err) { return err.code === "ENOENT" ? false : null; }
  }
  if (cheapOnly) return null;
  if (IS_WIN) { // only the image name is cheap to get: java/javaw, or cmd for a java that is a .cmd/.bat file
    const r = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf-8", windowsHide: true, timeout: 10_000 });
    if (r.status !== 0 || !r.stdout) return null;
    const name = r.stdout.match(/^"([^"]+)"/m)?.[1]?.toLowerCase();
    return name ? /^(java|javaw|cmd)\.exe$/.test(name) : false;
  }
  const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf-8", timeout: 10_000 });
  if (r.error) return null;
  return r.status === 0 ? /(^|\s)nogui(\s|$)/.test(r.stdout.trim()) : false;
}

/** Is this pid an mc-local run (the install that wrote the lock)? Its command line names mc-local.mjs (or the
 *  `mc-local` command). false = another program now has that number; null = this OS won't say (Windows only
 *  gives the image name: node.exe could be it). */
function isMcLocalProcess(pid) {
  const named = (args) => args.some((a) => /(^|[\\/])mc-local(\.mjs)?$/i.test(a));
  if (process.platform === "linux") {
    try { return named(readFileSync(`/proc/${pid}/cmdline`, "utf-8").split("\0")); }
    catch (err) { return err.code === "ENOENT" ? false : null; }
  }
  if (IS_WIN) {
    const r = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf-8", windowsHide: true, timeout: 10_000 });
    if (r.status !== 0 || !r.stdout) return null;
    const name = r.stdout.match(/^"([^"]+)"/m)?.[1]?.toLowerCase();
    return name ? (name === "node.exe" ? null : false) : false;
  }
  const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf-8", timeout: 10_000 });
  if (r.error) return null;
  return r.status === 0 ? /(^|[\s/])mc-local(\.mjs)?(\s|$)/i.test(r.stdout.trim()) : false;
}

function isRunning(dir) {
  const pid = readPid(dir);
  if (pid === null) return false;
  // Written before this boot (power cut, crash): the pid now belongs to some other program — Windows
  // reuses pids quickly — so never treat it as our server, let alone kill it. The 10 min margin absorbs
  // a clock that jumps forward after boot (NTP), which would otherwise make a fresh file look old.
  const written = statSync(pidFile(dir), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (written < Date.now() - uptime() * 1000 - 600_000) {
    clearState(dir);
    return false;
  }
  try {
    process.kill(pid, 0);
  } catch (err) {
    if (err.code === "EPERM") return true; // alive, owned by another user
    clearState(dir); // stale
    return false;
  }
  if (isServerProcess(pid, { cheapOnly: true }) === false) { clearState(dir); return false; } // its number was reused
  return true;
}

async function waitUntilStopped(dir, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (isRunning(dir)) {
    if (Date.now() > deadline) return false;
    await sleep(500);
  }
  return true;
}

// ---------------------------------------------------------------- control channel
// `start` owns the server's console (its stdin). It listens on a random 127.0.0.1 port so
// `stop`, `command` and `backup` from another terminal can type into that console. The port and
// a random token are in .mc-local.ctl (only readable by this user). This replaces signals, which
// Windows doesn't have: there, killing the JVM skips the world save.

/** Longest request line the console link reads; anything longer is cut off. */
const CONTROL_MAX = 16_384;

/**
 * send(line) types into the server console (held until it is ready, see startServer); isReady() says whether
 * it is. A command that arrives while it starts is answered "OK starting": it runs as soon as it is ready.
 */
function openControl(dir, proc, saved, { send, isReady, op }) {
  const token = randomBytes(24).toString("hex");
  let holds = 0; // backups in progress: autosave stays off until the last one disconnects
  const server = createServer((sock) => {
    sock.setEncoding("utf8");
    sock.setTimeout(90_000, () => sock.destroy());
    sock.on("error", () => {});
    let buf = "";
    sock.on("data", async (d) => {
      buf += d;
      if (buf.length > CONTROL_MAX) return sock.destroy();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      sock.removeAllListeners("data");
      let msg;
      try { msg = JSON.parse(buf.slice(0, nl)); } catch { return sock.end("ERR bad request\n"); }
      const given = Buffer.from(String(msg.token ?? ""));
      if (given.length !== token.length || !timingSafeEqual(given, Buffer.from(token))) return sock.end("ERR bad token\n");
      if (proc.exitCode !== null) return sock.end("ERR server is not running\n");
      if (msg.op === "save") {
        // Flush every chunk and pause autosave for a consistent backup. Autosave comes back when the
        // backup closes this connection — also when it crashes or is killed, so it can't stay off.
        sock.setTimeout(0); // zipping a big world can take a while
        const limit = setTimeout(() => sock.destroy(), 6 * 3600_000); // …but not forever
        if (holds++ === 0) send("save-off\n");
        sock.on("close", () => {
          clearTimeout(limit);
          if (--holds === 0 && proc.exitCode === null) send("save-on\n");
        });
        const done = saved.next();
        send("save-all flush\n");
        if (!(await done)) return sock.end("ERR the server did not confirm the save in time\n");
        return sock.write("OK\n");
      }
      if (msg.op === "ping") return sock.end("OK\n"); // is this console still there? (mc-local status, command)
      if (typeof msg.op === "string" && op) { // update-when-empty, update-cancel, stats (stats answers from the server's own reply)
        const reply = op(msg);
        if (reply && typeof reply.then === "function") return void reply.then((r) => sock.end(`${r}\n`), (err) => sock.end(`ERR ${err.message}\n`));
        return sock.end(`${reply}\n`);
      }
      const line = String(msg.line ?? "").replace(/[\r\n]+/g, " ").trim();
      if (!line) return sock.end("ERR empty command\n");
      const starting = !isReady();
      send(line + "\n");
      sock.end(starting ? "OK starting\n" : "OK\n");
    });
  });
  server.on("error", (err) => console.error(`(console remote control unavailable: ${err.message})`));
  server.listen(0, "127.0.0.1", () => {
    writeFileSync(controlFile(dir), JSON.stringify({ port: server.address().port, token, pid: proc.pid }), { mode: 0o600 });
  });
  server.unref();
  return server;
}

/**
 * Sends one request to the running `start`. Returns its reply line, or null when it can't be reached.
 * With hold, an OK reply leaves the connection open and returns { reply, release }: the server keeps
 * the request's effect (autosave off) until release() — or until this process exits.
 */
async function sendControl(dir, msg, timeoutMs = 10_000, { hold = false } = {}) {
  let ctl;
  try { ctl = JSON.parse(readFileSync(controlFile(dir), "utf-8")); } catch { return null; }
  if (ctl.pid !== readPid(dir)) return null; // left over from another run
  return new Promise((done) => {
    const sock = createConnection({ host: "127.0.0.1", port: ctl.port });
    let reply = "";
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      if (hold && v === "OK") {
        sock.setTimeout(0);
        return done({ reply: v, release: () => new Promise((ok) => { sock.once("close", ok); sock.end(); }) });
      }
      sock.destroy();
      done(hold ? { reply: v, release: async () => {} } : v);
    };
    sock.setTimeout(timeoutMs, () => finish(null));
    sock.on("error", () => finish(null));
    sock.on("connect", () => sock.write(JSON.stringify({ token: ctl.token, ...msg }) + "\n"));
    sock.on("data", (d) => { reply += d; if (reply.includes("\n")) finish(reply.trim()); });
    sock.on("end", () => finish(reply.trim() || null));
  });
}

// ---------------------------------------------------------------- Java

/** cmd/bat wrappers can only be run through cmd.exe on Windows. */
const javaShell = (java) => IS_WIN && /\.(cmd|bat)$/i.test(java);

/** Relative --java paths (like the downloaded java/…) are relative to the server folder. */
function javaPath(dir, java) {
  return /[\\/]/.test(java) && !isAbsolute(java) ? resolve(dir, java) : java;
}

function spawnJava(java, args, opts) {
  return javaShell(java) ? spawn(`"${java}"`, args, { ...opts, shell: true }) : spawn(java, args, opts);
}

/** Ends a server process for good. On Windows a Java started through a .cmd/.bat runs under cmd.exe, so killing
 *  only the shell leaves the real server running (and holding its pipes): taskkill /T ends the whole tree. */
function hardKill(proc) {
  if (!IS_WIN) return proc.kill("SIGKILL");
  const r = spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 10_000 });
  if (r.error || r.status !== 0) { try { proc.kill("SIGKILL"); } catch {} }
}

/** Lowest Java that runs a Minecraft version, or null if the version isn't recognised. */
function requiredJava(version) {
  if (String(version).toLowerCase() === "latest") return LATEST_JAVA;
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(version || ""));
  if (!m) return null;
  const [major, minor, patch = 0] = m.slice(1).map((x) => Number(x || 0));
  if (major >= 26) return 25; // year-numbered releases (26.1+)
  if (major !== 1) return null;
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21;
  if (minor >= 18) return 17;
  if (minor === 17) return 16;
  return 8;
}

const javaCache = new Map();
/** Runs `java -version`. Returns { major } (null if unparseable) or { error }. */
function probeJava(java) {
  if (javaCache.has(java)) return javaCache.get(java);
  const r = javaShell(java)
    ? spawnSync(`"${java}"`, ["-version"], { encoding: "utf-8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"], shell: true })
    : spawnSync(java, ["-version"], { encoding: "utf-8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
  let result;
  if (r.error) result = { error: r.error };
  else {
    const m = /version "(\d+)(?:\.(\d+))?/.exec(`${r.stderr}${r.stdout}`);
    const major = m ? Number(m[1]) : null;
    result = { major: major === 1 ? Number(m[2]) : major };
  }
  javaCache.set(java, result);
  return result;
}

/** Java 24+ prints eight "WARNING:" lines at every start about Minecraft's own libraries (JNA's System::load,
 *  JOML's sun.misc.Unsafe). They are harmless but look like errors. These flags silence them, but Java 17/21 refuse
 *  to start with an option they don't know, and a later Java may drop one, so each is used only when this Java
 *  accepts it (`java <flag> -version` exits 0). Cached per Java. */
const QUIET_FLAGS = ["--enable-native-access=ALL-UNNAMED", "--sun-misc-unsafe-memory-access=allow"];
const quietCache = new Map();
function quietFlags(java) {
  if (process.env.MC_LOCAL_NO_QUIET_FLAGS) return [];
  if (quietCache.has(java)) return quietCache.get(java);
  const probe = probeJava(java);
  const ok = probe.error || !probe.major || probe.major < 24 ? [] : QUIET_FLAGS.filter((flag) => {
    const r = javaShell(java)
      ? spawnSync(`"${java}"`, [flag, "-version"], { timeout: 20_000, stdio: "ignore", shell: true })
      : spawnSync(java, [flag, "-version"], { timeout: 20_000, stdio: "ignore" });
    return !r.error && r.status === 0;
  });
  quietCache.set(java, ok);
  return ok;
}

/** Null if cfg.java can run cfg.version, else { need, message }. */
function javaProblem(dir, cfg) {
  const need = requiredJava(cfg.version);
  const fix = `Run 'mc-local java' to download Java ${need || 21} into this server folder, or install it from https://adoptium.net/temurin/releases/?version=${need || 21} and pass --java <path>.`;
  const probe = probeJava(javaPath(dir, cfg.java));
  if (probe.error) {
    const why = probe.error.code === "ENOENT" ? "not found" : probe.error.message;
    return { need, message: `Could not run Java ('${cfg.java}'): ${why}. ${fix}` };
  }
  if (need && probe.major && probe.major < need) {
    return { need, message: `Minecraft ${cfg.version} needs Java ${need} or newer, but '${cfg.java}' is Java ${probe.major}. ${fix}` };
  }
  return null;
}

const ADOPTIUM_ARCH = { x64: "x64", arm64: "aarch64", arm: "arm", ia32: "x86", ppc64: "ppc64le", s390x: "s390x" };
function adoptiumOs() {
  if (IS_WIN) return "windows";
  if (process.platform === "darwin") return "mac";
  if (process.platform === "linux") return existsSync("/etc/alpine-release") ? "alpine-linux" : "linux";
  return null;
}

/** Finds bin/java(.exe) inside an extracted JDK/JRE (macOS nests it in Contents/Home). */
function findJavaBinary(root, depth = 0) {
  const exe = join(root, "bin", IS_WIN ? "java.exe" : "java");
  if (existsSync(exe)) return exe;
  if (depth >= 4) return null;
  for (const ent of readdirSync(root, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const found = findJavaBinary(join(root, ent.name), depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * Runs fn while holding the folder's install lock, so two installs started at once (the launcher opened twice)
 * can't leave one's jar with the other's settings. A lock whose process is gone is taken over.
 */
async function withInstallLock(dir, fn) {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, ".mc-local.install");
  // The lock is created first and its pid written a moment later, and another install may release it at any
  // time: an empty lock is one being written (wait), a vanished one is free (try again). Only a lock whose
  // process is gone, or one that stayed empty for 10 s (its writer was killed), is taken over.
  const deadline = Date.now() + 15_000;
  for (let takeovers = 0; ; ) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw new Error(`Can't write to ${dir}: ${err.message}`);
    }
    let text, mtimeMs;
    try {
      text = readFileSync(lock, "utf-8").trim();
      mtimeMs = statSync(lock).mtimeMs;
    } catch (err) {
      if (err.code === "ENOENT") continue; // released just now
      throw new Error(`Can't read ${lock}: ${err.message}`);
    }
    const pid = /^\d+$/.test(text) ? Number(text) : null;
    if (pid === null && Date.now() - mtimeMs < 10_000) {
      if (Date.now() > deadline) throw new Error(`Another install is starting in this folder. Wait for it to finish, then try again.`);
      await sleep(100);
      continue;
    }
    // Alive only if that process is still an mc-local run: a lock written before this boot (power cut) or one
    // whose number now belongs to another program would otherwise block every install for good.
    let alive = false;
    const beforeBoot = mtimeMs < Date.now() - uptime() * 1000 - 600_000; // 10 min margin: a clock that jumps after boot
    if (pid > 0 && pid !== process.pid && !beforeBoot) {
      try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code === "EPERM"; }
      if (alive && isMcLocalProcess(pid) === false) alive = false;
    }
    if (alive || ++takeovers > 3) throw new Error(`Another install is already running in this folder (pid ${pid}). Wait for it to finish, then try again.`);
    // Stale. Remove it only if it is still the same file: another install may have just replaced it with its own.
    try { if (readFileSync(lock, "utf-8").trim() === text) unlinkSync(lock); } catch {}
  }
  // Tests only: MC_LOCAL_LOCK_TRACE names a file that gets "in <pid>" / "out <pid>" lines (appends are atomic), so a
  // race test can prove two installs never held the lock at the same time.
  const trace = (what) => { if (process.env.MC_LOCAL_LOCK_TRACE) appendFileSync(process.env.MC_LOCAL_LOCK_TRACE, `${what} ${process.pid}\n`); };
  trace("in");
  try {
    return await fn();
  } finally {
    trace("out");
    try { if (readFileSync(lock, "utf-8").trim() === String(process.pid)) unlinkSync(lock); } catch {}
  }
}

async function installJava(dir, wanted, flags) {
  const feature = wanted ? positiveInt("java version", wanted, 99) : null;
  if (flags["print-url"]) return fetchJava(dir, feature, flags);
  return withInstallLock(dir, () => fetchJava(dir, feature, flags));
}

/** The newest Temurin JRE from Adoptium's API: { pkg: { link, name, size, checksum (sha256) }, releaseName }. */
async function javaFromAdoptium(feature, os, arch) {
  const api = `https://api.adoptium.net/v3/assets/feature_releases/${feature}/ga?os=${os}&architecture=${arch}` +
    "&image_type=jre&jvm_impl=hotspot&vendor=eclipse&page_size=1&sort_order=DESC";
  const releases = await getFrom(api, (d) => (Array.isArray(d) ? d : null)).catch((err) => {
    throw /HTTP 404/.test(err.message) ? new Error(`Adoptium has no Java ${feature} for ${os}/${arch}.`) : err;
  });
  const pkg = releases[0]?.binaries?.[0]?.package;
  if (!pkg?.link || !pkg.name) throw new Error(`Adoptium has no Java ${feature} for ${os}/${arch}.`);
  return { pkg, releaseName: releases[0].release_name };
}

/** Adoptium's file names spell two architectures differently from its API. */
const GITHUB_ARCH = { x86: "x86-32" };

/**
 * The same release from Adoptium's own GitHub repository (temurin<N>-binaries), for when its API is failing: the
 * newest release's JRE archive for this OS/arch, picked by name, and the sha256 Adoptium publishes beside it.
 * (Without a token GitHub allows 60 API requests an hour per address: one install needs one.)
 */
async function javaFromGitHub(feature, os, arch) {
  const api = `https://api.github.com/repos/adoptium/temurin${feature}-binaries/releases/latest`;
  const release = await getFrom(api, (d) => (Array.isArray(d.assets) && typeof d.tag_name === "string" ? d : null)).catch((err) => {
    if (err.status === 404) throw new Error(`Adoptium has no Java ${feature}.`);
    if (err.status === 403) throw Object.assign(new Error("GitHub turned the request down (it allows 60 an hour per internet address without an account). Try again in an hour."), { hostDown: true });
    throw err;
  });
  const prefix = `OpenJDK${feature}U-jre_${GITHUB_ARCH[arch] || arch}_${os}_hotspot_`;
  const ext = os === "windows" ? ".zip" : ".tar.gz"; // not the .msi/.pkg installers
  const asset = release.assets.find((a) => typeof a?.name === "string" && a.name.startsWith(prefix) && a.name.endsWith(ext) &&
    typeof a.browser_download_url === "string" && a.browser_download_url.startsWith("https://github.com/adoptium/"));
  if (!asset) throw new Error(`Adoptium has no Java ${feature} for ${os}/${arch}.`);
  const checksum = await getHash(`${asset.browser_download_url}.sha256.txt`, 64);
  return { pkg: { link: asset.browser_download_url, name: asset.name, size: Number(asset.size) || 0, checksum }, releaseName: release.tag_name };
}

async function fetchJava(dir, wanted, flags) {
  const cfg = loadConfig(dir, ["java"]);
  const feature = wanted || requiredJava(cfg.version) || 21;
  const os = adoptiumOs();
  const arch = ADOPTIUM_ARCH[process.arch];
  if (!os || !arch) throw new Error(`No ready-made Java for ${process.platform}/${process.arch}. Install Java ${feature} yourself and pass --java <path>.`);
  const { pkg, releaseName } = await firstAnswering([() => javaFromAdoptium(feature, os, arch), () => javaFromGitHub(feature, os, arch)],
    (i) => ["api.adoptium.net", "api.github.com"][i], () => "Adoptium's releases on GitHub");
  if (flags["print-url"]) return console.log(pkg.link);

  const dest = join(dir, "java", `jre-${feature}`);
  // Half-unpacked Javas of installs that were killed (~150 MB each). The install lock is ours, so none is in use.
  try {
    for (const f of readdirSync(join(dir, "java"))) if (/\.new-\d+$/.test(f)) rmSync(join(dir, "java", f), { recursive: true, force: true });
  } catch {}
  const marker = join(dest, ".mc-local-release"); // the checksum of the release unpacked here
  const useJava = (bin, probe) => {
    cfg.java = relative(dir, bin).split("\\").join("/"); // relative: the folder can be moved
    saveConfig(dir, cfg);
    return probe;
  };
  if (!flags.force && existsSync(marker) && readFileSync(marker, "utf-8").trim() === pkg.checksum) {
    const bin = findJavaBinary(dest);
    const probe = bin && probeJava(bin);
    if (probe && !probe.error) {
      useJava(bin, probe);
      return console.log(`Java ${probe.major ?? feature} (${releaseName}) is already installed and up to date: ${bin}`);
    } // broken install: download it again below
  }

  // Replacing the Java the server is running from deletes it under the running JVM: on Windows the files in use
  // can't be deleted, so it stops halfway and leaves a half-deleted Java for the next start.
  const current = javaPath(dir, cfg.java); // a bare "java" (from PATH) is never this folder's
  const inUse = isAbsolute(current) ? relative(dest, current) : "..";
  if (inUse && !inUse.startsWith("..") && !isAbsolute(inUse) && isRunning(dir)) {
    throw new Error(`Stop the server first (${hint("[2]", "mc-local stop")}) — it is running from this Java (${relative(dir, dest)}).`);
  }
  const archive = join(dir, pkg.name.replace(/[^\w.+-]/g, "_"));
  console.log(`Downloading Java ${feature} (${releaseName}, ${os} ${arch}, ${(pkg.size / 1048576).toFixed(0)} MB)…`);
  await download(pkg.link, archive, { sha256: pkg.checksum }, "Java download");
  // Unpack next to the target and swap it in only once it runs: a Java that works is never traded for a broken one.
  const fresh = `${dest}.new-${process.pid}`;
  try {
    rmSync(fresh, { recursive: true, force: true });
    mkdirSync(fresh, { recursive: true });
    // Windows' own bsdtar reads .zip; a GNU tar from Git earlier in PATH would not.
    const tar = IS_WIN ? join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
    const r = spawnSync(tar, ["-xf", archive, "-C", fresh], { stdio: ["ignore", "ignore", "pipe"], encoding: "utf-8" });
    if (r.error || r.status !== 0) throw new Error(`Could not unpack the Java download: ${r.error?.message || (r.stderr || "").trim().split(/\r?\n/)[0] || "tar exit " + r.status}`);
    const unpacked = findJavaBinary(fresh);
    if (!unpacked) throw new Error("The Java download has no bin/java inside");
    const check = probeJava(unpacked);
    if (check.error) throw new Error(`Downloaded Java does not run: ${check.error.message}`);
    writeFileSync(join(fresh, ".mc-local-release"), pkg.checksum + "\n");
    rmSync(dest, { recursive: true, force: true });
    renameSync(fresh, dest);
  } finally {
    try { unlinkSync(archive); } catch {}
    rmSync(fresh, { recursive: true, force: true });
  }
  const bin = findJavaBinary(dest);
  javaCache.clear();
  const probe = probeJava(bin);
  if (probe.error) throw new Error(`Downloaded Java does not run: ${probe.error.message}`);
  useJava(bin, probe);
  console.log(`Java ${probe.major ?? feature} ready: ${bin}`);
}

// ---------------------------------------------------------------- share with friends (bore tunnel)
// Friends outside your home network can't reach your PC directly (router, or the ISP's CGNAT). bore
// (https://github.com/ekzhang/bore, MIT) relays a public address on bore.pub to your server: no account,
// no router settings. The pinned release is checksum-verified like Java and the server jars.

const BORE_VERSION = "v0.6.0";
const BORE_ASSETS = {
  "win32-x64": ["x86_64-pc-windows-msvc.zip", "01709c64fe2787cdc9a21d7030b0f08ad72dff0c36b7ecb72f4f667a55a34b4f"],
  "win32-arm64": ["x86_64-pc-windows-msvc.zip", "01709c64fe2787cdc9a21d7030b0f08ad72dff0c36b7ecb72f4f667a55a34b4f"], // x64 emulation
  "win32-ia32": ["i686-pc-windows-msvc.zip", "23a249d09987f14e114ea126dc19ed00654acf35f8169cbd0f575c8f656ea7c5"],
  "darwin-arm64": ["aarch64-apple-darwin.tar.gz", "65f43a67b90874700538bdb6064c5e92276e64dfba24f5cd72ef24a035eec3bc"],
  "darwin-x64": ["x86_64-apple-darwin.tar.gz", "206db723a382bbc18d2893fc8472868e0b5f41de35975269aab7891ecc8659cc"],
  "linux-x64": ["x86_64-unknown-linux-musl.tar.gz", "e484d1e3acba77169b773f31a5bfb34192d4b660f44a094a658a2522cd2270f7"],
  "linux-arm64": ["aarch64-unknown-linux-musl.tar.gz", "ffc4515f3617420b243758cf36ed6a63208d7dba76b2ec3e90d1f476a9742951"],
  "linux-arm": ["armv7-unknown-linux-musleabihf.tar.gz", "d8c93e3c3d3da043bb9aa19fee1359f2160f5e9d4a146d69995e97307ce9067e"],
};
const shareFile = (dir) => join(dir, ".mc-local.share");
/** Does a process with this number exist (any owner)? */
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === "EPERM"; } };
const tunnelPidFile = (dir) => join(dir, ".mc-local.tunnel");
const readTunnelPid = (dir) => { try { return Number(readFileSync(tunnelPidFile(dir), "utf-8").trim()) || null; } catch { return null; } };
/** Is this pid a tunnel mc-local started: `bore local <port> …` or `ssh … tcp@a.pinggy.io`? false = gone or
 *  another program has the number now; null = this OS won't say. Same ways of asking as isServerProcess. */
function isTunnelProcess(pid) {
  const ours = (cmd) => /pinggy/i.test(cmd) || /(^|[\\/\s])bore(\.exe)?\s+local\s/i.test(cmd);
  if (process.platform === "linux") {
    try { return ours(readFileSync(`/proc/${pid}/cmdline`, "utf-8").split("\0").join(" ")); }
    catch (err) { return err.code === "ENOENT" ? false : null; }
  }
  if (IS_WIN) { // only the image name is cheap to get
    const r = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf-8", windowsHide: true, timeout: 10_000 });
    if (r.status !== 0 || !r.stdout) return null;
    const name = r.stdout.match(/^"([^"]+)"/m)?.[1]?.toLowerCase();
    return name ? /^(bore|ssh)\.exe$/.test(name) : false;
  }
  const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf-8", timeout: 10_000 });
  if (r.error) return null;
  return r.status === 0 ? ours(r.stdout.trim()) : false;
}
/** A tunnel left running by an mc-local that is gone (its window was closed, or it was killed) is closed: nobody
 *  renews it, it would linger until it expires, and the next start opens a new one beside it. Never a process
 *  that is not one of ours. */
function closeLeftoverTunnel(dir) {
  const pid = readTunnelPid(dir);
  if (pid && isTunnelProcess(pid) === true) { try { process.kill(pid); } catch {} }
  forgetFile(tunnelPidFile(dir));
  forgetFile(shareFile(dir));
}
/** The public address, or null. The tunnel deletes the file whenever it reconnects, so it can vanish between a check
 *  and the read. An address whose tunnel is gone (its mc-local was closed and it expired) is not shown. */
const readShare = (dir) => {
  let addr;
  try { addr = readFileSync(shareFile(dir), "utf-8").trim() || null; } catch { return null; }
  const pid = addr && readTunnelPid(dir);
  // Only "that process is gone" hides it; whether it is really our tunnel is asked before anything is closed.
  if (pid && !pidAlive(pid)) { forgetFile(shareFile(dir)); forgetFile(tunnelPidFile(dir)); return null; }
  return addr;
};

/** Where scripts/pinggy-tunnel.sh appends the addresses Pinggy announced (same variable the tunnel and online-test use). */
const tunnelLogFile = () => process.env.MC_TUNNEL_LOG ?? join(homedir(), "minecraft-pinggy-tunnel.log");
/** The newest tcp://host:port the tunnel log announced for a tunnel to <port>, or null. Pinggy prints
 *  "Allocated port N for remote forward to localhost:<port>" before each address: a tunnel to a different port
 *  leads to a different server (two servers on one PC), so its address is never shown for this one.
 *  An address with no such line before it (older logs) is still taken. Nothing is guessed when the log has none. */
function tunnelLogAddress(port) {
  let text;
  try { text = readFileSync(tunnelLogFile(), "utf-8"); } catch { return null; }
  let forward = null, found = null;
  for (const m of text.matchAll(/remote forward to (?:localhost|127\.0\.0\.1):(\d+)|tcp:\/\/([A-Za-z0-9._-]+):(\d+)/g)) {
    if (m[1]) { forward = Number(m[1]); continue; }
    if (port === undefined || forward === null || forward === port) found = { host: m[2], port: Number(m[3]), addr: `${m[2]}:${m[3]}` };
    forward = null;
  }
  return found;
}

// A real Minecraft Server List Ping (handshake + status request), the same check scripts/online-test.mjs does,
// so what status and the menu show is an answer from the tunnel right now — never a remembered or guessed address.
const MC_PING_PROTOCOL = 777;
function mcVarInt(value) {
  const bytes = [];
  let v = value >>> 0;
  do { let b = v & 0x7f; v >>>= 7; if (v !== 0) b |= 0x80; bytes.push(b); } while (v !== 0);
  return Buffer.from(bytes);
}
function mcString(s) { const b = Buffer.from(s, "utf-8"); return Buffer.concat([mcVarInt(b.length), b]); }
function mcPacket(body) { return Buffer.concat([mcVarInt(body.length), body]); }
function mcReadVarInt(buf, off) {
  let num = 0, shift = 0, i = off;
  for (;;) {
    if (i >= buf.length) return null;
    const b = buf[i++];
    num |= (b & 0x7f) << shift;
    shift += 7;
    if (!(b & 0x80)) return [num >>> 0, i];
    if (shift > 35) return null;
  }
}
function mcReadString(buf, off) {
  const r = mcReadVarInt(buf, off);
  if (!r) return null;
  const [len, start] = r;
  if (start + len > buf.length) return null;
  return [buf.subarray(start, start + len).toString("utf-8"), start + len];
}
/** Resolves { ok: true, ms, version, players } or { ok: false, error } — never throws. */
function pingMinecraft(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let buf = Buffer.alloc(0);
    let sock = null;
    const finish = (result) => { if (settled) return; settled = true; clearTimeout(timer); try { sock?.destroy(); } catch {} resolve(result); };
    const timer = setTimeout(() => finish({ ok: false, error: `no answer in ${timeoutMs} ms` }), timeoutMs);
    timer.unref?.();
    try { sock = createConnection({ host, port }); } catch (err) { return finish({ ok: false, error: err.message }); }
    sock.on("connect", () => {
      try {
        const handshake = mcPacket(Buffer.concat([
          Buffer.from([0x00]), mcVarInt(MC_PING_PROTOCOL), mcString(host),
          Buffer.from([(port >> 8) & 0xff, port & 0xff]), mcVarInt(1),
        ]));
        sock.write(Buffer.concat([handshake, mcPacket(Buffer.from([0x00]))]));
      } catch (err) { finish({ ok: false, error: err.message }); }
    });
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      try {
        const lenR = mcReadVarInt(buf, 0);
        if (!lenR) return;
        const [len, start] = lenR;
        if (buf.length < start + len) return;
        const body = buf.subarray(start, start + len);
        const idR = mcReadVarInt(body, 0);
        if (!idR || idR[0] !== 0x00) return finish({ ok: false, error: "unexpected reply" });
        const strR = mcReadString(body, idR[1]);
        if (!strR) return finish({ ok: false, error: "truncated reply" });
        const json = JSON.parse(strR[0]);
        finish({ ok: true, ms: Date.now() - started, version: json.version?.name ?? "?", players: { online: json.players?.online ?? 0, max: json.players?.max ?? 0 } });
      } catch (err) { finish({ ok: false, error: err.message }); }
    });
    sock.on("error", (err) => finish({ ok: false, error: err.code || err.message }));
    sock.on("close", () => { if (!settled) finish({ ok: false, error: "connection closed" }); });
  });
}

/**
 * The public join address to show. mc-local's own --share on tunnel (its .mc-local.share file) while it runs;
 * otherwise the address in the tunnel log — but only when it answers a real Server List Ping right now.
 * Returns null when there is nothing to show; a tunnel that exists but does not answer comes back as up:false.
 */
async function publicAddress(dir, port) {
  const shared = readShare(dir);
  if (shared) return { addr: shared, source: "share" };
  const t = tunnelLogAddress(port);
  if (!t) return null;
  const r = await pingMinecraft(t.host, t.port, Number(process.env.MC_TUNNEL_PING_MS) || 2000);
  return r.ok ? { addr: t.addr, source: "ping", ms: r.ms, version: r.version, players: r.players } : { addr: t.addr, source: "dead" };
}

/** Path of the bore program in <dir>/tools, downloading the pinned, checksum-verified release the first time. */
async function ensureBore(dir) {
  const bin = join(dir, "tools", IS_WIN ? "bore.exe" : "bore");
  if (existsSync(bin)) return bin;
  const asset = BORE_ASSETS[`${process.platform}-${process.arch}`];
  if (!asset) throw new Error(`No ready-made tunnel program for ${process.platform}/${process.arch}.`);
  const [name, sha256] = asset;
  mkdirSync(join(dir, "tools"), { recursive: true });
  const archive = join(dir, "tools", `bore-${BORE_VERSION}-${name}`);
  console.log(`Downloading the tunnel program (bore ${BORE_VERSION}, ~1 MB)…`);
  await download(`https://github.com/ekzhang/bore/releases/download/${BORE_VERSION}/bore-${BORE_VERSION}-${name}`, archive, { sha256 }, "tunnel download");
  // Unpack beside the target and move the program in only when it is whole: an unpack that is cut off
  // (window closed, disk full) must not leave a broken tools/bore that every later start would trust.
  const unpacked = join(dir, "tools", `.bore-${process.pid}`);
  try {
    rmSync(unpacked, { recursive: true, force: true });
    mkdirSync(unpacked);
    const tar = IS_WIN ? join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
    const r = spawnSync(tar, ["-xf", archive, "-C", unpacked], { stdio: "inherit" });
    if (r.error || r.status !== 0) throw new Error(`Could not unpack ${archive}: ${r.error?.message || "tar exit " + r.status}`);
    const fresh = join(unpacked, basename(bin));
    if (!existsSync(fresh)) throw new Error(`Unpacked the tunnel program but found no ${basename(bin)}`);
    if (!IS_WIN) chmodSync(fresh, 0o755);
    renameSync(fresh, bin);
  } finally {
    try { unlinkSync(archive); } catch {}
    rmSync(unpacked, { recursive: true, force: true });
  }
  return bin;
}

/** The join address in a box that stands out from the server's log lines, so it is easy to find and pass on.
 *  Its first line keeps the words "Friends anywhere can join:" (scripts and the README look for them). */
function addressBox(addr, version, note) {
  const lines = [
    `Friends anywhere can join:  ${addr}`,
    "Give this address to your friends.",
    "In Minecraft: Multiplayer → Add Server → paste it.",
    ...(version ? [`They need Minecraft ${version}.`] : []),
    ...(note ? [note] : []),
  ];
  const width = Math.max(...lines.map((l) => [...l].length));
  const bar = "═".repeat(width + 4);
  console.log(`\n  ╔${bar}╗`);
  for (const l of lines) console.log(`  ║  ${l}${" ".repeat(width - [...l].length)}  ║`);
  console.log(`  ╚${bar}╝\n`);
}

/** The ssh program for the Pinggy fallback (built into Windows 10+, macOS and Linux). MC_LOCAL_SSH swaps it (tests). */
const sshProgram = () => process.env.MC_LOCAL_SSH || "ssh";
/** ssh arguments for a free, anonymous Pinggy TCP tunnel to localhost:<port>: no account, no key, no password prompt. */
const pinggyArgs = (port) => [
  "-o", "StrictHostKeyChecking=no", "-o", `UserKnownHostsFile=${IS_WIN ? "NUL" : "/dev/null"}`,
  "-o", "PreferredAuthentications=none", "-o", "NumberOfPasswordPrompts=0",
  "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3", "-o", "ExitOnForwardFailure=yes",
  "-p", "443", "-R", `0:localhost:${port}`, "tcp@a.pinggy.io",
];

/**
 * Keeps a tunnel to the server's port open while the server runs; reconnects if it drops.
 * bore.pub first; when bore cannot open a tunnel while the internet is up (bore.pub down, no bore program for this
 * PC), a free Pinggy tunnel over ssh instead, for the rest of this run. Pinggy's free tunnel ends after 60 minutes
 * and a new one (new address) opens by itself. Prints the public address and keeps it in .mc-local.share for
 * `status` and the menu.
 */
const SHARE_RETRY_MS = Number(process.env.MC_LOCAL_SHARE_RETRY_MS) || 30_000;
const SHARE_MS_PER_S = Number(process.env.MC_LOCAL_SHARE_MS_PER_S) || 1000; // tests shorten the waits
function startShare(dir, port, isRunning, version) {
  let child = null;
  let stopped = false;
  let tries = 0;
  let via = "bore";
  let earlyDrops = 0; // Pinggy tunnels in a row that opened and dropped within a minute
  const say = (m) => console.log(`[mc-local] ${m}`);
  closeLeftoverTunnel(dir); // a tunnel (and its address) left by a run that was closed or killed
  // No internet: said once, then checked quietly; the tunnel opens by itself when it is back (no reconnect tries used).
  let offlineSaid = false;
  const waitForInternet = () => {
    if (!offlineSaid) {
      offlineSaid = true;
      const lan = lanAddress();
      say("No internet: friends anywhere can't join through the tunnel until it is back. " +
        `Friends on your Wi-Fi/LAN still can${lan ? ` (${lan}:${port})` : ""}. The tunnel opens by itself when the internet is back.`);
    }
    setTimeout(async () => {
      if (stopped || !isRunning()) return;
      if (!(await online())) return waitForInternet();
      if (stopped || !isRunning()) return;
      offlineSaid = false;
      tries = 0;
      say("The internet is back: opening the tunnel…");
      connect();
    }, SHARE_RETRY_MS).unref();
  };
  const usePinggy = (why) => {
    via = "pinggy";
    tries = 0;
    say(`${why} Using the free Pinggy tunnel instead…`);
    connect();
  };
  const connect = async () => {
    let bin, args;
    if (via === "bore") {
      try { bin = await ensureBore(dir); } catch (err) {
        if (err.offline) return waitForInternet();
        if (stopped || !isRunning()) return;
        return usePinggy(`The bore tunnel program is not available (${err.message}).`);
      }
      args = ["local", String(port), "--to", "bore.pub"];
    } else { bin = sshProgram(); args = pinggyArgs(port); }
    if (stopped || !isRunning()) return;
    const mine = via;
    child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const childPid = child.pid;
    if (childPid) try { writeFileSync(tunnelPidFile(dir), String(childPid)); } catch {} // so a later run can close it if this one is gone
    let announced = false;
    let missing = false;
    let openedAt = 0;
    let expired = false; // Pinggy says "Time exceeded" when the free 60 minutes are over
    const scan = (d) => {
      const text = String(d).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
      if (/Time exceeded/i.test(text)) expired = true;
      const m = mine === "bore" ? /listening at ([\w.-]+:\d+)/.exec(text) : /tcp:\/\/([A-Za-z0-9.-]+:\d+)/.exec(text);
      if (m && !announced) {
        announced = true;
        openedAt = Date.now();
        tries = 0;
        try { writeFileSync(shareFile(dir), m[1]); } catch {} // only status and the menu read it; the line below still shows it
        addressBox(m[1], version, mine === "bore"
          ? "It changes each start; the menu shows the current one."
          : "Free tunnel: it changes every 60 min; the menu shows the current one.");
      }
    };
    child.stdout.on("data", scan);
    child.stderr.on("data", scan);
    child.on("error", (err) => {
      if (err.code !== "ENOENT") return say(`Sharing is off: ${err.message}`);
      missing = true;
      if (mine === "pinggy") say("Sharing is off: bore.pub is not answering and this PC has no ssh program for the Pinggy tunnel. Friends on your Wi-Fi/LAN can still join.");
    });
    child.on("close", async () => {
      const lived = (Date.now() - openedAt) / SHARE_MS_PER_S; // seconds; taken before the internet check below, which takes time
      try { unlinkSync(shareFile(dir)); } catch {}
      if (readTunnelPid(dir) === childPid) forgetFile(tunnelPidFile(dir));
      if (missing && mine === "pinggy") return;
      if (stopped || !isRunning()) return;
      if (!(await online())) return waitForInternet();
      if (stopped || !isRunning()) return;
      if (mine === "bore" && !announced) return usePinggy("bore.pub is not answering.");
      if (mine === "pinggy" && announced) {
        if (expired || lived >= 59 * 60) {
          earlyDrops = 0;
          say("The free tunnel's time is up; opening a new one (the address will change)…");
          return connect();
        }
        // Dropped before its time: a pause that grows (5 s … 60 s), so a Pinggy that hangs up at once is not hammered.
        earlyDrops = lived < 60 ? earlyDrops + 1 : 1;
        const wait = Math.min(5 * earlyDrops, 60);
        say(`The free tunnel dropped early; opening a new one in ${wait} s (the address will change)…`);
        return void setTimeout(connect, wait * SHARE_MS_PER_S).unref();
      }
      if (++tries > 5) return say(`The tunnel keeps dropping (${mine === "bore" ? "bore.pub" : "Pinggy"} unreachable?); friends outside can't join until the next start.`);
      say(`Tunnel closed; reconnecting (${tries}/5)…`);
      setTimeout(connect, 5000 * tries).unref();
    });
  };
  connect();
  return () => {
    stopped = true;
    try { child?.kill(); } catch {}
    try { unlinkSync(shareFile(dir)); } catch {}
    forgetFile(tunnelPidFile(dir));
  };
}

// ---------------------------------------------------------------- server lifecycle

function readEula(dir) {
  const p = join(dir, "eula.txt");
  return existsSync(p) && /^\s*eula\s*=\s*true\s*$/m.test(readFileSync(p, "utf-8"));
}

const EULA_URL = "https://aka.ms/MinecraftEULA";
/** Written only when the user said yes (--accept-eula, or yes in the menu): Mojang's EULA must be the player's
 *  own choice, so mc-local never accepts it for them. */
function acceptEula(dir) {
  writeFileSync(join(dir, "eula.txt"), `# Accepted by the user with mc-local (--accept-eula) on ${new Date().toISOString()}: ${EULA_URL}\neula=true\n`);
}

/** What players see in their server list until the owner picks a name (first run, or init --motd). */
const DEFAULT_MOTD = "My Minecraft Server";
/** A server name as server.properties needs it: no control characters (they would break the line or show as
 *  boxes), at most 150 characters, and only ASCII in the file: Java reads properties with \uXXXX escapes, so
 *  Arabic letters and § colour codes always arrive as typed. Throws when nothing is left. */
function motdLine(name) {
  const clean = [...String(name).replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim()].slice(0, 150).join("").trim();
  if (!clean) throw new Error("The server name is empty. Type the name players should see, e.g. --motd \"Alex's server\"");
  // Per UTF-16 unit (no /u): an emoji becomes its two \uXXXX halves, which is how Java reads it back.
  const escaped = clean.replace(/\\/g, "\\\\").replace(/[^\x20-\x7e]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  return { clean, escaped };
}
// white-list=false: Minecraft 26.x turns the whitelist ON by itself in a new server.properties, with nobody on it,
// so friends given the join address were all refused ("You are not white-listed"). New servers are open, as the
// README says; `whitelist on` + `whitelist add <name>` (or [P] Players) closes them. Existing files are never changed.
const DEFAULT_PROPERTIES = [
  "online-mode=true",
  "white-list=false",
  `motd=${DEFAULT_MOTD}`,
  "max-players=20",
  "difficulty=normal",
  "gamemode=survival",
  "spawn-protection=0",
  "enable-query=false",
  "enable-rcon=false",
  "broadcast-console-to-ops=true",
];

/** Makes server.properties exist and use the port mc-local shows (Minecraft would default to 25565). */
function syncProperties(dir, port) {
  const p = join(dir, "server.properties");
  if (!existsSync(p)) {
    writeFileSync(p, [`server-port=${port}`, ...DEFAULT_PROPERTIES].join("\n") + "\n");
    return true;
  }
  const text = readFileSync(p, "utf-8");
  if (new RegExp(`^server-port=${port}\\s*$`, "m").test(text)) return false;
  writeFileSync(p, /^server-port=.*$/m.test(text)
    ? text.replace(/^server-port=.*$/m, `server-port=${port}`)
    : text + `${text.endsWith("\n") || !text ? "" : "\n"}server-port=${port}\n`);
  return false;
}

/** One server.properties value (or undefined). */
function readProperty(dir, key) {
  try {
    const m = readFileSync(join(dir, "server.properties"), "utf-8").match(new RegExp(`^${key}=(.*)$`, "m"));
    return m ? m[1].trim() : undefined;
  } catch { return undefined; }
}

/** Sets one server.properties value, adding it when missing. Only while the server is stopped: a running
 *  server writes the file itself. */
function writeProperty(dir, key, value) {
  const p = join(dir, "server.properties");
  const text = existsSync(p) ? readFileSync(p, "utf-8") : "";
  const re = new RegExp(`^${key}=.*$`, "m");
  writeFileSync(p, re.test(text) ? text.replace(re, `${key}=${value}`) : text + `${text.endsWith("\n") || !text ? "" : "\n"}${key}=${value}\n`);
}

/** [G]: the game settings the menu edits, in the order it shows them, and what each one accepts. `live` = the
 *  running server can change it through its console (a command); the rest are read only when it starts. */
const GAME_SETTINGS = [
  { key: "motd", kind: "name" },
  { key: "difficulty", kind: "choice", values: ["peaceful", "easy", "normal", "hard"], live: true },
  { key: "gamemode", kind: "choice", values: ["survival", "creative", "adventure", "spectator"] },
  { key: "max-players", kind: "int", min: 1, max: 1000 },
  { key: "pvp", kind: "bool" },
  { key: "view-distance", kind: "int", min: 3, max: 32 },
  { key: "simulation-distance", kind: "int", min: 3, max: 32 },
  { key: "hardcore", kind: "bool" },
  { key: "online-mode", kind: "bool" },
];

// ---------------------------------------------------------------- worlds (item 25: list, create, switch, rename, delete)

/** The folder the server plays: server.properties level-name (Minecraft's own default is world). */
const levelName = (dir) => (readProperty(dir, "level-name") || "world").trim();

/** Which dimension a world folder is: "" for the overworld, "nether" or "the_end". */
function worldDim(folder) {
  const s = WORLD_SUFFIXES.slice(1).find((x) => folder.endsWith(x));
  return s ? s.slice(1) : "";
}

/** The world a folder belongs to: world_nether → world. */
function worldBase(folder) {
  const dim = worldDim(folder);
  return dim ? folder.slice(0, -(dim.length + 1)) : folder;
}

/** Every world folder in the server folder. A folder with a level.dat is one, and the three classic names count
 *  even without it — a world folder that has lost its level.dat must still be backed up, not silently skipped.
 *  What a delete kept aside (deleted-*) is not one. */
function worldFolders(dir) {
  let names = [];
  try { names = readdirSync(dir).sort(); } catch { return []; }
  return names.filter((n) => !n.startsWith(".") && !n.startsWith("deleted-") &&
    (WORLDS.includes(n) || existsSync(join(dir, n, "level.dat"))));
}

/** The worlds in this folder, each with the size it takes and whether the server plays it. */
function listWorlds(dir) {
  const active = levelName(dir);
  return worldFolders(dir).map((folder) => {
    const base = worldBase(folder);
    let size = 0;
    try { size = filesSize(dir, [folder]); } catch {} // a name that is a file, not a folder: it has no size to show
    return { folder, base, dim: worldDim(folder), active: base === active, size };
  });
}

/** Every world name here: the folders, plus the level-name itself (a world made but not started yet has no folder). */
function worldBaseNames(dir) {
  const bases = [...new Set(worldFolders(dir).map(worldBase))];
  const active = levelName(dir);
  return bases.includes(active) ? bases : [active, ...bases];
}

/** A size as a person reads it: 2.0 KB, 8.4 MB. */
const humanBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

function printWorlds(dir) {
  const active = levelName(dir);
  const worlds = listWorlds(dir);
  console.log(`Worlds in ${dir} — the server plays the one server.properties names (level-name=${active}):`);
  if (!worlds.length) console.log(`  no world folders yet — the first start makes ${active}, or make another: mc-local worlds new <name>`);
  for (const w of worlds) {
    console.log(`  ${w.folder.padEnd(24)} ${(w.active ? "active" : "").padEnd(8)} ${humanBytes(w.size)}${w.dim ? `  (${w.dim})` : ""}`);
    }
  if (!worlds.some((w) => w.active)) console.log(`  ${active} is the world the server plays; Minecraft makes it at the next start.`);
}

/** What a setting is when server.properties has no line for it: what init writes, or Minecraft's own default. */
const PROPERTY_DEFAULTS = { motd: DEFAULT_MOTD, difficulty: "normal", gamemode: "survival", "max-players": "20", pvp: "true", "view-distance": "10", "simulation-distance": "10", hardcore: "false", "online-mode": "true" };

/** Java writes non-ASCII as \uXXXX escapes: shown back as the letters the owner typed. */
const unescapeProperty = (s) => String(s).replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

/** A setting's value as the menu shows it: the motd unescaped, a missing line replaced by its default. */
function propertyShown(dir, rule) {
  const raw = readProperty(dir, rule.key) ?? PROPERTY_DEFAULTS[rule.key];
  return rule.kind === "name" ? unescapeProperty(raw) : raw;
}

/** The value a typed answer becomes for this setting — `{ file, shown }` — or `{ bad }` when it can't be one.
 *  Nothing is written here: the menu says what the setting accepts in its own words and asks again. */
function gameValue(rule, raw) {
  const text = String(raw).trim();
  if (rule.kind === "name") {
    try { const { clean, escaped } = motdLine(text); return { file: escaped, shown: clean }; } catch { return { bad: true }; }
  }
  if (rule.kind === "choice") {
    const v = text.toLowerCase();
    return rule.values.includes(v) ? { file: v, shown: v } : { bad: true };
  }
  if (rule.kind === "int") {
    if (!/^\d+$/.test(text)) return { bad: true };
    const n = Number(text);
    return n >= rule.min && n <= rule.max ? { file: String(n), shown: String(n) } : { bad: true };
  }
  if (saidYes(text)) return { file: "true", shown: "on" };
  if (saidNo(text)) return { file: "false", shown: "off" };
  return { bad: true };
}

/** The player names in whitelist.json / ops.json ([] when missing or unreadable). */
function playerNames(dir, file) {
  try {
    const list = JSON.parse(readFileSync(join(dir, file), "utf-8"));
    return Array.isArray(list) ? list.map((e) => e?.name).filter((n) => typeof n === "string") : [];
  } catch { return []; }
}

/** The values of one field in a JSON list file (banned-ips.json stores "ip", ops.json "name"). [] when unreadable. */
function jsonField(dir, file, key) {
  try {
    const list = JSON.parse(readFileSync(join(dir, file), "utf-8"));
    return Array.isArray(list) ? list.map((e) => e?.[key]).filter((v) => typeof v === "string") : [];
  } catch { return []; }
}

/** An IPv4 or IPv6 address, loosely but strictly enough that nothing else reaches an "ip" command. */
const IP_ADDRESS = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-fA-F:]{2,45})$/;
const isIp = (s) => IP_ADDRESS.test(s) && (s.includes(":") || s.split(".").every((n) => Number(n) <= 255));

/** A Java Edition player name: 3–16 letters, digits or _. Anything else is never put into a command. */
const PLAYER_NAME = /^[A-Za-z0-9_]{3,16}$/;

/** Resolves true if nothing is listening on the port (Minecraft binds every interface). */
/** The first port at or after `preferred` that nothing is holding, trying a bounded range (25565, 25566, …).
 *  Returns { port, problem } — `problem` is the reason the preferred one could not be used, for the message. */
async function freePortNear(preferred) {
  const problem = await portProblem(preferred);
  if (!problem) return { port: preferred, problem: null };
  // Ports below 1024 need administrator rights on every OS, so the search starts at the usual Minecraft port
  // when the wanted one is privileged — trying 2, 3, 4… would only fail 1022 times.
  const from = preferred < 1024 ? 25565 : preferred + 1;
  for (let p = from; p < Math.min(from + 100, 65536); p++) {
    if (!(await portProblem(p))) return { port: p, problem };
  }
  return { port: preferred, problem }; // nothing free nearby: the caller shows the original problem
}

/** Why the server could not listen on this port, in words; null when it can. Only "in use" used to count:
 *  a port the system refuses (below 1024 without admin rights, or one Windows reserves for Hyper-V/WSL)
 *  was taken as free, and Java failed later with a vaguer error. */
function portProblem(port) {
  return new Promise((ok) => {
    const probe = createServer();
    probe.once("error", (err) => ok(
      err.code === "EADDRINUSE" ? `Port ${port} is already in use (another Minecraft server?)`
      : err.code === "EACCES" ? `Port ${port} can't be used by this program: ` +
        (IS_WIN ? "Windows reserves it (Hyper-V, WSL or Docker often hold ranges of ports)" : "ports below 1024 need administrator rights")
      : `Port ${port} can't be opened (${err.code || err.message})`));
    probe.listen({ port, exclusive: true }, () => probe.close(() => ok(null)));
  });
}

async function init(dir, flags, { quiet = false } = {}) {
  mkdirSync(dir, { recursive: true });
  const existed = existsSync(join(dir, "mc-local.json"));
  try { loadConfig(dir, replacedBy(flags)); } catch (err) {
    if (!(err instanceof DamagedConfig)) throw err; // a readable file with a wrong value names its own fix
    const { copy, kept } = repairConfig(dir);
    console.log(`mc-local.json was damaged, so it was repaired. A copy of it is kept as ${basename(copy)}.`);
    const said = describeSettings(kept);
    console.log(said ? `Kept from it: ${said}. Everything else is back to its default.`
      : "Nothing in it that differs from the defaults could be read, so all settings are back to their defaults.");
  }
  const cfg = loadConfig(dir, replacedBy(flags));
  saveConfig(dir, cfg);
  if (flags["accept-eula"] && !readEula(dir)) {
    acceptEula(dir);
    if (!quiet) console.log(`Minecraft EULA accepted (${EULA_URL}): saved in eula.txt`);
  }
  applyFlags(dir, cfg, flags);
  if (syncProperties(dir, cfg.port)) console.log("Created server.properties");
  if (flags.motd !== undefined) {
    const { clean, escaped } = motdLine(flags.motd);
    // A running server writes server.properties itself (and would put the old name back).
    if (isRunning(dir)) throw new Error(`Stop the server first: it rewrites server.properties while it runs. Then set the name again.`);
    writeProperty(dir, "motd", escaped);
    console.log(`Server name set: ${clean}`);
  }
  if (quiet) return;
  if (existed && ["ram", "port", "java", "backup-every", "keep", "share", "auto-restart", "start-timeout", "watchdog", "restart-daily"].some((f) => flags[f] !== undefined)) {
    return console.log(`Settings saved: RAM ${cfg.ram_mb} MB, port ${cfg.port}, ` +
      (cfg.backup_every_min > 0 ? `backup every ${cfg.backup_every_min} min (keep ${cfg.backup_keep})` : "automatic backups off") +
      `, sharing with friends anywhere ${cfg.share ? "on" : "off"}, restart after a crash ${cfg.auto_restart === false ? "off" : "on"}, freeze watch ${cfg.watchdog === false ? "off" : "on"}, ` +
      `start time limit ${startTimeoutMin(cfg) ? startTimeoutMin(cfg) + " min" : "none"}` +
      `${cfg.restart_daily ? `, restart daily at ${cfg.restart_daily}` : ""}.`);
  }
  if (!serverInstalled(dir, cfg)) console.log(hint("No server installed yet.", "No server.jar found. Run: mc-local install paper latest"));
  console.log("Initialized server at", dir);
}

/** Watches server output for "Saved the game" so a `save` request can wait for the flush. */
function saveWatcher() {
  let tail = "";
  const waiters = [];
  return {
    feed(chunk) {
      tail = (tail + chunk).slice(-4096);
      if (/Saved the game/.test(tail)) {
        tail = "";
        for (const w of waiters.splice(0)) w(true);
      }
    },
    next(timeoutMs = 60_000) {
      return new Promise((ok) => {
        waiters.push(ok);
        setTimeout(() => { const i = waiters.indexOf(ok); if (i >= 0) { waiters.splice(i, 1); ok(false); } }, timeoutMs);
      });
    },
  };
}

async function startServer(dir, flags, crashes = []) {
  if (isRunning(dir)) {
    console.log("Server is already running (pid " + readPid(dir) + ").");
    return;
  }
  const waiter = restartWaiter(dir);
  if (waiter) {
    console.log(`The server crashed and starts again by itself in a moment (mc-local pid ${waiter}). To cancel that: mc-local stop`);
    return;
  }
  try { unlinkSync(stoppingFile(dir)); } catch {} // from a stop of an earlier run
  const cfg = applyFlags(dir, loadConfig(dir, replacedBy(flags)), flags);
  if (!serverInstalled(dir, cfg)) {
    throw new Error(MODDED.includes(cfg.type) ? `${cfg.type} is not installed here. Run: mc-local install ${cfg.type} ${cfg.version}`
      : "No server.jar found. Run: mc-local install <type> <version>");
  }
  let problem = javaProblem(dir, cfg);
  if (problem && cfg.java === "java") {
    // No Java chosen and the one on PATH is missing or too old: fetch the right one into this folder, once.
    // (A Java picked with --java is respected: then it's an error below, not a silent swap.)
    const need = problem.need || LATEST_JAVA;
    console.log(`This server needs Java ${need} — getting it automatically into ${join(dir, "java")} (one time)…`);
    await installJava(dir, String(need), {});
    cfg.java = loadConfig(dir).java;
    problem = javaProblem(dir, cfg);
  }
  if (problem) throw new Error(problem.message);
  if (!readEula(dir)) {
    if (!flags["accept-eula"]) {
      throw new Error(`To run a Minecraft server you must agree to Mojang's EULA: ${EULA_URL}\n` +
        `Read it, then ${hint("choose [1] Start again and answer y", "start once with --accept-eula (it is saved in eula.txt)")}.`);
    }
    acceptEula(dir);
    console.log(`Minecraft EULA accepted (${EULA_URL}): saved in eula.txt`);
  }
  // A taken (or refused) port is the most common first bump a real user hits — someone else's Minecraft server is
  // already on 25565. Moving to the next free port keeps "press 1 and play" true; the new port is saved so the
  // sharing address, server.properties and the menu all agree.
  // A port the user asked for on this command line is their intent (a port forward, a firewall rule): refuse loudly
  // rather than quietly using another one. A port that comes from the saved settings is a default, and moving it is
  // exactly what a user wants when another Minecraft server already sits on 25565.
  const wanted = cfg.port;
  const askedHere = flags.port !== undefined;
  const { port: usable, problem: portIssue } = askedHere
    ? { port: wanted, problem: await portProblem(wanted) }
    : await freePortNear(wanted);
  if (portIssue && usable === wanted) {
    throw new Error(`${portIssue}. ${askedHere ? "Pick another port, or leave --port out to let mc-local choose a free one" : hint("[7] Settings", "mc-local init --port <number>")}.`);
  }
  if (portIssue) {
    console.log(`${portIssue}. Using ${usable} instead — saved in your settings, so the join address and sharing use it too.`);
    cfg.port = usable;
    saveConfig(dir, cfg);
  }
  syncProperties(dir, cfg.port);

  const java = javaPath(dir, cfg.java);
  const totalMb = Math.floor(totalmem() / 1048576);
  if (cfg.ram_mb >= totalMb) {
    throw new Error(`RAM is set to ${cfg.ram_mb} MB but this computer has ${totalMb} MB. Use less, e.g. ${hint("[7] Settings →", "--ram")} ${Math.max(1024, Math.floor(totalMb / 2 / 512) * 512)}.`);
  }
  if (cfg.ram_mb > totalMb * 0.75) {
    console.warn(`Warning: ${cfg.ram_mb} MB is most of this computer's ${totalMb} MB; the server reserves it all at start, so other programs may slow down.`);
  }
  // The heap is claimed whole at start (-Xms = -Xmx, AlwaysPreTouch): more than is free now means swapping, or
  // Linux killing the server. macOS's free memory leaves out what it can reclaim, so it isn't a fair measure there.
  const freeMb = Number(process.env.MC_LOCAL_TEST_FREE_MB) || Math.floor(freemem() / 1048576);
  if (process.platform !== "darwin" && cfg.ram_mb > freeMb) {
    console.warn(`Warning: only ${freeMb} MB of memory is free right now, less than the ${cfg.ram_mb} MB the server takes at start. ` +
      `Close other programs, or use less: ${hint("[7] Settings →", "--ram")} ${Math.max(512, Math.floor(freeMb * 0.8 / 256) * 256)}.`);
  }
  const javaArgs = [`-Xmx${cfg.ram_mb}M`, `-Xms${cfg.ram_mb}M`, ...jvmFlags(cfg.ram_mb), ...quietFlags(java),
    ...(MODDED.includes(cfg.type) ? [`@${argsFile(cfg)}`] : cfg.type === "quilt" ? ["-jar", QUILT_LAUNCH] : ["-jar", "server.jar"]), "nogui"];
  console.log(`Starting Minecraft server (${cfg.type} ${cfg.version}, ${cfg.ram_mb} MB, port ${cfg.port})…`);
  console.log("Type server commands here (e.g. 'op <name>'). Type 'stop' to shut it down.");
  // Its own process group on Linux/macOS: Ctrl+C, or closing the terminal, signals the whole group. Java then
  // died at once (exit 130) WITHOUT saving: Minecraft's log had no "Stopping server" line, so up to 5 min of play
  // was lost. Now only mc-local gets the signal, and it types 'stop', which saves every world first.
  // (Windows: a new group would open a second console window; not changed there.)
  const proc = spawnJava(java, javaArgs, { cwd: dir, stdio: ["pipe", "pipe", "inherit"], detached: !IS_WIN });
  proc.stdin.on("error", () => {}); // server may exit before a pending write
  proc.on("error", (err) => {
    console.error(`Could not run Java ('${cfg.java}'): ${err.message}. Install Java or pass --java <path>.`);
    clearState(dir);
    process.exit(1);
  });
  if (!proc.pid) return; // spawn failed; the error handler reports it
  writeFileSync(pidFile(dir), String(proc.pid));
  serverSupervised = true; // from here on a closed terminal must not end mc-local before the server is stopped

  const saved = saveWatcher();
  let ready = false; // saw Minecraft's "Done (…)! For help" line
  // Minecraft fails every console command typed before it is ready ("An unexpected error occurred while trying
  // to execute that command") and forgets it: a `stop` sent while it was starting left it running, and `stop`
  // gave up after 120 s. So every line for the console waits here until the "Done (" line, then goes in order.
  const early = [];
  const toServer = (text) => {
    if (proc.exitCode !== null) return;
    if (ready) proc.stdin.write(text);
    else early.push(text);
  };
  let stopShare = null;
  let head = ""; // a line can arrive split over two chunks
  let lastOutput = ""; // what it printed last: why it ended, if it ends badly
  const startedAt = Date.now();
  let lastOutputAt = Date.now(); // for the freeze watch
  let playersOnline = null; // from the last "list" answer
  let playersMax = null;
  let lastTps = null; // from Paper/Purpur's own "tps" reply; null on servers that do not have it
  const listWaiters = [], tpsWaiters = [];
  let dump = null; // while a thread dump is taken: its text goes to a file, not over the console
  proc.stdout.on("data", (d) => {
    lastOutputAt = Date.now();
    if (dump !== null) { dump += d.toString(); return; }
    process.stdout.write(d);
    const text = d.toString();
    // "list" answers: "There are 2 of a max of 20 players online" (1.13+) or "There are 2/20 players online" (older)
    const count = /There are (\d+) (?:of a max of |\/)\s*(\d+) players online/.exec(text);
    if (count) { playersOnline = Number(count[1]); playersMax = Number(count[2]); for (const w of listWaiters.splice(0)) w(); }
    // Paper/Purpur "tps": "TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0" (colours stripped)
    const tps = /TPS from last 1m, 5m, 15m:\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(text.replace(/\u00a7./g, ""));
    if (tps) { lastTps = Number(tps[1]); for (const w of tpsWaiters.splice(0)) w(); }
    lastOutput = (lastOutput + text).slice(-32_768);
    if (!ready) {
      const seen = head + text; // match before trimming: a big chunk can hold the line anywhere
      if (/Done \(/.test(seen)) {
        ready = true;
        head = "";
        for (const text of early.splice(0)) proc.stdin.write(text);
        if (cfg.share) stopShare = startShare(dir, cfg.port, () => proc.exitCode === null, cfg.type === CUSTOM_TYPE ? null : cfg.version);
        else {
          console.log(`[mc-local] Friends on your Wi-Fi/LAN join ${lanAddress() || "<this PC's IP>"}:${cfg.port}. For friends anywhere: ${hint("[7] Settings → share", "--share on")}.`);
          publicAddress(dir, cfg.port).then((pub) => {
            if (pub?.source === "ping") addressBox(pub.addr, cfg.type === CUSTOM_TYPE ? null : cfg.version, `It answered a ping just now (${pub.ms} ms).`);
          }).catch(() => {});
        }
      }
      else head = seen.slice(-16);
    }
    saved.feed(text);
  });
  const control = openControl(dir, proc, saved, { send: toServer, isReady: () => ready, op: (msg) => controlOp(msg) });

  // This terminal is the server console.
  // Typed lines go in whole; an empty line (Enter on its own) is dropped: Minecraft answers it with
  // "Unknown or incomplete command … <--[HERE]", which looks like something broke.
  let typed = "";
  process.stdin.on("data", (d) => {
    typed += d.toString();
    const lines = typed.split("\n");
    typed = lines.pop();
    for (const line of lines) if (line.trim()) toServer(line + "\n");
  });
  process.stdin.on("end", () => {}); // keep running when stdin closes (e.g. started from a script)

  const saveTimer = setInterval(() => {
    if (ready) toServer("save-all\n"); // not queued up while it starts: the next round comes anyway
  }, 300_000);
  // Scheduled backups run in a child process: zipping a big world here would stall reading the server's
  // output, and a server whose output pipe is full freezes. The child uses the console link like `backup`.
  let backingUp = false;
  const backupTimer = cfg.backup_every_min > 0 && setInterval(() => {
    if (!ready || backingUp || proc.exitCode !== null) return;
    backingUp = true;
    const child = spawn(process.execPath, [SELF, "backup", "--auto", "--dir", dir], { stdio: ["ignore", "pipe", "pipe"] });
    const relay = (d) => { for (const l of d.toString().split(/\r?\n/)) if (l.trim()) console.log(`[mc-local] ${l}`); };
    child.stdout.on("data", relay);
    child.stderr.on("data", relay);
    child.on("error", (err) => { backingUp = false; console.log(`[mc-local] automatic backup failed: ${err.message}`); });
    child.on("exit", () => { backingUp = false; });
  }, cfg.backup_every_min * 60_000);
  if (backupTimer) console.log(`Automatic backups every ${cfg.backup_every_min} min (keeping the newest ${cfg.backup_keep}).`);
  let stopping = false;
  const gracefulStop = () => {
    if (!stopping) console.log("\nStopping the server: saving the world first, this can take a moment…");
    stopping = true;
    toServer("stop\n");
  };
  // A server that never gets to "Done (" (a mod stuck loading, a frozen world) used to sit there for ever, and
  // the menu with it. After start_timeout_min it is stopped the saving way, and the user is told why.
  const timeoutMin = startTimeoutMin(cfg);
  let graceTimer = null;
  const startTimer = timeoutMin > 0 && setTimeout(() => {
    if (ready || proc.exitCode !== null) return;
    stopping = true; // asked for: no automatic restart, no "unexpectedly"
    const last = lastOutput.split(/\r?\n/).filter((l) => l.trim()).slice(-20);
    console.log(`\n[mc-local] The server did not finish starting within ${timeoutMin} min, so it is being stopped (saving first).`);
    if (last.length) console.log("[mc-local] Last lines from the server:\n" + last.map((l) => "    " + l).join("\n"));
    const cause = crashCause(lastOutput + "\n" + newCrashReport(dir, startedAt));
    if (cause) console.log(`[mc-local] Likely cause: ${cause}`);
    console.log("[mc-local] If it is only slow (a big modpack, a slow PC), allow more time: mc-local init --start-timeout 30 (0 = no limit).");
    toServer("stop\n"); // goes in if it does get ready in the meantime
    // Minecraft ignores a typed "stop" before it is ready; on Unix SIGTERM runs Java's shutdown hook, which saves.
    // (On Windows a kill is always hard, so there the typed stop gets the grace period first.)
    if (!IS_WIN) proc.kill("SIGTERM");
    graceTimer = setTimeout(() => {
      if (proc.exitCode !== null || proc.signalCode !== null) return;
      console.log(`[mc-local] The server did not stop by itself, so it was ended (after ${STOP_GRACE_S} s).`);
      hardKill(proc);
    }, STOP_GRACE_S * START_MS_PER_S);
  }, timeoutMin * 60 * START_MS_PER_S);
  // The freeze watch. A frozen server (a deadlock, a stuck mod) used to sit there for ever with players unable
  // to join: nothing crashed, so nothing restarted it.
  let hung = null; // set when it was found frozen: why, in words
  let lastPing = 0;
  const endStuck = () => {
    if (!IS_WIN) proc.kill("SIGTERM"); // Java's shutdown hook tries to save; a frozen server may not manage
    else toServer("stop\n");
    graceTimer = setTimeout(() => {
      if (proc.exitCode !== null || proc.signalCode !== null) return;
      console.log(`[mc-local] The server did not stop by itself, so it was ended (after ${STOP_GRACE_S} s).`);
      hardKill(proc);
    }, STOP_GRACE_S * (hung ? WATCH_MS_PER_S : START_MS_PER_S));
  };
  const watchTimer = cfg.watchdog !== false && setInterval(() => {
    if (!ready || stopping || hung || backingUp || proc.exitCode !== null) return;
    const quiet = (Date.now() - lastOutputAt) / WATCH_MS_PER_S;
    if (quiet >= WATCH_HANG_S) return frozen();
    if (quiet >= WATCH_PING_S && Date.now() - lastPing >= WATCH_PING_S * WATCH_MS_PER_S) {
      lastPing = Date.now();
      toServer("list\n"); // any answer (any output at all) shows it is alive
    }
  }, WATCH_CHECK_S * WATCH_MS_PER_S);
  const frozen = async () => {
    const min = WATCH_HANG_S / 60;
    hung = `it stopped answering (nothing for ${min} min, not even to 'list'): it froze`;
    console.log(`\n[mc-local] The server stopped answering: nothing for ${min} min, not even to 'list'. It looks frozen.`);
    const file = join(dir, "logs", `hang-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.txt`);
    if (await threadDump(file)) {
      hung += `. What it was doing is in ${file} (useful to a mod's author)`;
      console.log(`[mc-local] What it was doing (a thread dump) is saved in ${file}`);
    }
    console.log("[mc-local] Ending it" + (cfg.auto_restart === false ? "." : ", then starting it again."));
    endStuck();
  };
  /** A thread dump of the frozen server: SIGQUIT makes a JVM print one (Unix); jcmd beside java on Windows. */
  const threadDump = async (file) => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      if (!IS_WIN) {
        dump = "";
        proc.kill("SIGQUIT");
        await sleep(2 * WATCH_MS_PER_S); // the JVM prints it from another thread at once
        const text = dump; dump = null;
        if (!/Full thread dump/.test(text)) return false;
        writeFileSync(file, text);
        return true;
      }
      const tool = join(dirname(javaPath(dir, cfg.java)), "jcmd.exe");
      if (!existsSync(tool)) return false; // a JRE (what mc-local downloads) has no jcmd
      const r = spawnSync(tool, [String(proc.pid), "Thread.print"], { encoding: "utf-8", timeout: 30_000 });
      if (!r.stdout) return false;
      writeFileSync(file, r.stdout);
      return true;
    } catch { dump = null; return false; } // no dump is no reason not to end it
  };
  // update --when-empty: nobody is kicked. While players are on, they are told in chat (and reminded); once
  // nobody was on for a minute, the server is stopped the saving way, updated by `mc-local update` (which backs
  // up first) and started again in this window, so the console stays where the owner left it.
  let pendingUpdate = null; // { to, force, emptySince, remindedAt }
  let updating = null; // set when it was stopped to update: the update's flags
  const tell = (text) => toServer(`say ${text}\n`);
  const controlOp = (msg) => {
    // The menu's live header: what the running server itself says right now — players from "list", TPS from
    // Paper/Purpur's own "tps", uptime from when this mc-local started it, RAM from the OS. A value the
    // server does not give (vanilla has no "tps") stays null: nothing is guessed.
    if (msg.op === "stats") {
      if (!ready) return "ERR The server is still starting.";
      const wait = (who, ms, text) => new Promise((ok) => {
        const t = setTimeout(ok, ms);
        if (t.unref) t.unref();
        who.push(() => { clearTimeout(t); ok(); });
      });
      const waits = [wait(listWaiters, 800)];
      toServer("list\n");
      if (["paper", "purpur"].includes(cfg.type)) { waits.push(wait(tpsWaiters, 800)); toServer("tps\n"); }
      return Promise.all(waits).then(() => JSON.stringify({
        uptimeMs: Date.now() - startedAt,
        players: playersOnline === null ? null : { online: playersOnline, max: playersMax },
        ramUsedMb: processRssMb(proc.pid),
        tps: lastTps,
      }));
    }
    if (msg.op === "update-cancel") {
      if (!pendingUpdate) return "NONE";
      pendingUpdate = null;
      forgetFile(pendingUpdateFile(dir));
      tell("The update is cancelled. Keep playing!");
      console.log("[mc-local] The waiting update is cancelled.");
      return "OK";
    }
    if (msg.op === "update-when-empty") {
      if (!ready) return "ERR The server is still starting. Try again once it is up.";
      const to = String(msg.to ?? "").replace(/[^\w.+-]/g, "").slice(0, 40);
      pendingUpdate = { to, force: Boolean(msg.force), emptySince: null, remindedAt: Date.now() };
      writeFileSync(pendingUpdateFile(dir), to);
      tell(`This server will update to Minecraft ${to} as soon as everyone has left. Nobody is kicked.`);
      console.log(`[mc-local] Update to ${to} waiting for everyone to leave (mc-local update --cancel to drop it).`);
      toServer("list\n");
      return "OK";
    }
    return "ERR unknown request";
  };
  const updateTimer = setInterval(() => {
    const u = pendingUpdate;
    if (!u || !ready || stopping || hung || proc.exitCode !== null) return;
    if (playersOnline === 0) {
      u.emptySince ??= Date.now();
      if (Date.now() - u.emptySince >= UPDATE_EMPTY_S * UPDATE_MS_PER_S) {
        pendingUpdate = null;
        updating = { force: u.force };
        stopping = true;
        console.log(`\n[mc-local] Nobody is playing: stopping the server (saving first) to update to ${u.to}…`);
        toServer("stop\n");
        return;
      }
    } else if (playersOnline > 0) {
      u.emptySince = null;
      if (Date.now() - u.remindedAt >= UPDATE_REMIND_S * UPDATE_MS_PER_S) {
        u.remindedAt = Date.now();
        tell(`Reminder: this server updates to Minecraft ${u.to} as soon as everyone has left.`);
      }
    }
    toServer("list\n"); // the answer sets playersOnline for the next round
  }, UPDATE_POLL_S * UPDATE_MS_PER_S);
  // --restart-daily: players are warned in chat, then it is stopped the saving way and started again here.
  // A waiting update --when-empty is done in that restart (everyone is leaving anyway).
  let restarting = false;
  let dailyAt = cfg.restart_daily ? nextDaily(cfg.restart_daily, clockNow()) : null;
  let warned = new Set();
  const dailyTimer = dailyAt && setInterval(() => {
    if (!ready || stopping || hung || proc.exitCode !== null) return;
    const now = clockNow();
    // Never a restart nobody was warned of: past the time with no warning given (it was still starting, or the
    // computer was asleep), or long past it, means it was missed: the next one is tomorrow.
    if ((now >= dailyAt && warned.size === 0) || now > dailyAt + DAILY_MISSED_S * 1000) {
      console.log(`[mc-local] missed the daily restart at ${cfg.restart_daily} (the server was still starting, or this computer was asleep); the next one is tomorrow.`);
      dailyAt = nextDaily(cfg.restart_daily, now);
      warned = new Set();
      return;
    }
    const left = dailyAt - now;
    const also = pendingUpdate ? ` and updates to Minecraft ${pendingUpdate.to}` : "";
    const due = DAILY_WARN_S.filter((w) => left <= w * 1000 && left > 0 && !warned.has(w));
    if (due.length) {
      const w = Math.min(...due);
      for (const x of DAILY_WARN_S) if (x >= w) warned.add(x); // a late start gets one warning, not three at once
      const when = w === 10 ? "10 seconds" : w === 60 ? "1 minute" : `${Math.max(2, Math.round(left / 60_000))} minutes`;
      tell(`The server restarts in ${when}${also} (daily restart). It is back in about a minute.`);
    }
    if (left > 0) return;
    console.log(`\n[mc-local] Daily restart (${cfg.restart_daily}): stopping the server (saving first)${also ? `, updating to ${pendingUpdate.to},` : ""} and starting it again…`);
    if (pendingUpdate) { updating = { force: pendingUpdate.force }; pendingUpdate = null; }
    restarting = true;
    stopping = true;
    toServer("stop\n");
  }, Math.max(50, 5_000 / (CLOCK_SPEED || 1))); // every 5 s: never steps over the 10 s warning
  const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"]; // SIGHUP: terminal window closed
  for (const sig of SIGNALS) process.on(sig, gracefulStop);
  proc.on("exit", (code, signal) => {
    clearInterval(updateTimer);
    if (dailyTimer) clearInterval(dailyTimer);
    if (watchTimer) clearInterval(watchTimer);
    if (startTimer) clearTimeout(startTimer);
    if (graceTimer) clearTimeout(graceTimer);
    stopShare?.();
    clearInterval(saveTimer);
    if (backupTimer) clearInterval(backupTimer);
    control.close();
    clearState(dir);
    const asked = stopping || existsSync(stoppingFile(dir)); // Ctrl+C here, or `mc-local stop` (even --force)
    if (updating && !existsSync(stoppingFile(dir))) { // stopped for update --when-empty (not by `mc-local stop`)
      for (const sig of SIGNALS) process.off(sig, gracefulStop);
      process.stdin.off("data", toServer);
      console.log("Server stopped. Updating…");
      const child = spawn(process.execPath, [SELF, "update", "--dir", dir, ...(updating.force ? ["--force"] : [])],
        { stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, MC_LOCAL_STARTS_AFTER_UPDATE: "1" } });
      const again = (ok) => {
        console.log(ok ? "[mc-local] Update done: starting the server again." : "[mc-local] The update did not finish (see above): starting the server again as it was.");
        startServer(dir, {}, []).catch((err) => { console.error("Error:", err.message); process.exit(1); });
      };
      child.on("error", () => again(false));
      child.on("exit", (c) => again(c === 0));
      return;
    }
    if (restarting && !existsSync(stoppingFile(dir))) { // the daily restart (not a `mc-local stop` meanwhile)
      for (const sig of SIGNALS) process.off(sig, gracefulStop);
      process.stdin.off("data", toServer);
      console.log("Server stopped. Starting it again (daily restart)…");
      startServer(dir, {}, []).catch((err) => { console.error("Error:", err.message); process.exit(1); });
      return;
    }
    try { unlinkSync(stoppingFile(dir)); } catch {}
    // 143 = 128 + SIGTERM: the result of `mc-local stop` on an older mc-local, not a failure.
    // A frozen server ended by the freeze watch is a crash, however it exited.
    const clean = !hung && (code === 0 || code === 143 || signal === "SIGTERM");
    // Why it ended badly, in words (never for a stop that was asked for, or a clean one after it was up).
    const cause = hung ?? (asked || (clean && ready) ? null : crashCause(lastOutput + "\n" + newCrashReport(dir, startedAt), signal));
    const explain = () => { if (cause) console.log(`[mc-local] Likely cause: ${cause}`); };
    if (clean && !ready) { // e.g. Paper exits 0 after "FAILED TO BIND TO PORT"
      console.log("Server stopped before it finished starting — see the messages above.");
      explain();
      process.exit(1);
    }
    if (clean || asked) {
      console.log(clean ? "Server stopped." : `Server stopped (${signal || "exit code " + code}).`);
      process.exit(clean ? 0 : code || 1);
    }
    const why = hung ? "it froze" : signal || "exit code " + code;
    // A crash after it was up (a mod, the watchdog, out of memory): start it again, a few times. A server that
    // fails while starting is not retried: that is a setting or a mod, and it would only fail again.
    const now = Date.now();
    const recent = [...crashes, now].filter((t) => now - t < 10 * 60_000);
    if (!ready || cfg.auto_restart === false || recent.length > RESTART_WAIT_S.length) {
      console.log(`Server exited unexpectedly (${why}).`);
      explain();
      if (ready && cfg.auto_restart !== false) {
        console.log(`It crashed ${recent.length} times in 10 minutes, so it is not started again. See logs/latest.log and crash-reports/.`);
      }
      process.exit(code || 1);
    }
    for (const sig of SIGNALS) process.off(sig, gracefulStop);
    process.stdin.off("data", toServer);
    const wait = RESTART_WAIT_S[recent.length - 1];
    explain();
    console.log(`Server crashed (${why}). Starting it again in ${wait} s (crash ${recent.length} of ${RESTART_WAIT_S.length} in 10 min)… ` +
      "Ctrl+C here, or 'mc-local stop', cancels this.");
    writeFileSync(restartFile(dir), String(process.pid));
    const done = () => { for (const sig of SIGNALS) process.off(sig, cancel); try { unlinkSync(restartFile(dir)); } catch {} };
    const cancel = () => { clearTimeout(timer); done(); console.log("Automatic restart cancelled; the server stays stopped."); process.exit(1); };
    for (const sig of SIGNALS) process.on(sig, cancel);
    const timer = setTimeout(() => {
      done();
      startServer(dir, {}, recent).catch((err) => { console.error("Error:", err.message); process.exit(1); });
    }, wait * MS_PER_S);
  });
}

/** The likely cause of a server that ended badly, in words, from what it printed last (and its newest crash
 *  report); null when nothing known matches. Order matters: the first match is the most specific. */
const CRASH_CAUSES = [
  [/OutOfMemoryError|Cannot allocate memory|insufficient memory for the Java Runtime/i, () =>
    `it ran out of memory. Give it more RAM (${hint("[7] Settings → RAM", "--ram <MB>")}), or use fewer mods / a smaller view-distance.`],
  [/UnsupportedClassVersionError|compiled by a more recent version of the Java Runtime|requires Java \d+/i, () =>
    `the Java it ran on is too old for this server. Get the right one with ${hint("[8] Get Java", "mc-local java")}.`],
  [/FAILED TO BIND TO PORT|Address already in use/i, () =>
    `another program already uses its port. Stop it, or pick another port (${hint("[7] Settings → Port", "--port <number>")}).`],
  [/Incompatible mods? found|Mod resolution failed|Missing or unsupported mandatory dependencies|ModResolutionException|net\.fabricmc\.loader\.impl\.FormattedException|ModLoadingException/i, () =>
    `a mod doesn't match this server (wrong Minecraft version, wrong loader, or a missing library mod). Turn mods off one by one (${hint("[M] Mods", "mc-local mods off <mod>")}) until it starts.`],
  [/Failed to load (?:level|world)|Exception reading .*level\.dat|Corrupt(?:ed)? (?:chunk|region|level)|Couldn't load chunk|Failed to read level data/i, () =>
    `the world looks damaged. Put a backup back (${hint("[6] Back up / restore", "mc-local restore")}); the damaged world is kept aside.`],
  [/A single server tick took|Server watchdog|Considering it to be crashed/i, () =>
    "the server froze (one tick took over a minute) and its watchdog ended it: usually a heavy farm, a mod, or too little RAM or CPU."],
];
function crashCause(output, signal) {
  for (const [re, advice] of CRASH_CAUSES) if (re.test(output)) return advice();
  if (signal === "SIGKILL" && !IS_WIN) return "the system ended it (on Linux this is usually the out-of-memory killer: the computer ran out of memory).";
  return null;
}

/** The text of the newest crash report written since `since` (ms), or "". */
function newCrashReport(dir, since) {
  try {
    const reports = readdirSync(join(dir, "crash-reports")).map((f) => join(dir, "crash-reports", f))
      .filter((f) => statSync(f).mtimeMs >= since).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    return reports.length ? readFileSync(reports[0], "utf-8").slice(0, 65_536) : "";
  } catch { return ""; }
}

/** process.kill with a readable error when the server belongs to another user account. */
function killServer(pid, signal) {
  try { process.kill(pid, signal); } catch (err) {
    if (err.code === "EPERM") throw new Error(`The server (pid ${pid}) runs under another user account; stop it from that account, or as administrator.`);
    if (err.code !== "ESRCH") throw err; // ESRCH: it exited on its own meanwhile
  }
}

async function stopServer(dir, flags = {}) {
  const pid = readPid(dir);
  if (pid === null || !isRunning(dir)) {
    const waiter = restartWaiter(dir);
    if (waiter) { // crashed, and its mc-local waits to start it again: cancel that
      killServer(waiter, "SIGTERM");
      for (let i = 0; i < 50 && restartWaiter(dir); i++) await sleep(100);
      console.log("Cancelled the automatic restart after a crash; the server stays stopped.");
      return;
    }
    closeLeftoverTunnel(dir); // its mc-local is gone too: nothing else would close it
    console.log("Server not running.");
    return;
  }
  // Typing 'stop' into the console saves every world, the same on every OS.
  const reply = await sendControl(dir, { line: "stop" });
  let limit = 120_000;
  if (reply === "OK starting") {
    // It stops as soon as it is ready; a first start (a new world, Forge setting up) can take minutes.
    console.log(`The server (pid ${pid}) is still starting — it stops as soon as it is ready…`);
    limit = 600_000;
  } else if (reply === "OK") {
    console.log("Stopping server (pid " + pid + ")…");
  } else if (isServerProcess(pid) === false) {
    // No console and not a server any more: the server died without cleaning up and another program got its
    // number. Signalling it would stop that program (it used to: SIGTERM, or a hard kill with --force).
    clearState(dir);
    console.log(`Server not running (it ended without cleaning up; process ${pid} is another program now, left alone).`);
    return;
  } else if (!IS_WIN) {
    // No console link (e.g. started by an older mc-local): SIGTERM runs Minecraft's save-and-exit hook.
    killServer(pid, "SIGTERM");
    console.log("Stopping server (pid " + pid + ")…");
  } else if (flags.force) {
    writeFileSync(stoppingFile(dir), String(process.pid)); // a hard kill looks like a crash: this one was asked for
    killServer(pid); // Windows has no SIGTERM: this is a hard kill
    console.log("Killed server (pid " + pid + "); changes since its last save are lost.");
  } else {
    throw new Error(`Can't reach the console of the server (pid ${pid}) to stop it safely. ` +
      "Type 'stop' in its window, or run 'mc-local stop --force' (changes since its last save are lost).");
  }
  if (await waitUntilStopped(dir, limit)) { closeLeftoverTunnel(dir); console.log("Server stopped."); }
  else throw new Error(`Server did not stop within ${limit / 1000} s (pid ${pid}).`);
}

/** `mc-local backup verify [zip]` — check a backup without restoring it: every entry must inflate to the size it
 *  declares and match its CRC, and every world folder in it must hold a level.dat. Read-only: nothing in the server
 *  folder is touched, so it is safe while the server runs. The same checks `restore` makes, run early — on purpose,
 *  because a backup you have never opened is a hope, not a backup. */
function verifyBackup(dir, file) {
  const archive = file ? archiveFile(dir, file) : listBackups(dir)[0]?.path;
  if (!archive) throw new Error(`No backup to verify: there is no backup-*.zip in ${dir}. Make one with: ${hint("[6] then 1", "mc-local backup")}`);
  const name = basename(archive);
  const fd = openSync(archive, "r");
  const worlds = new Map(); // top folder → set of paths inside it
  let files = 0, bytes = 0;
  try {
    const { entries, read } = readZipIndex(fd);
    if (!entries.length) throw new Error("the archive holds nothing");
    for (const e of entries) {
      const parts = safeWorldPath(e.name);
      if (!parts) throw new Error(`it holds '${e.name}', which is not a world folder — this is not one of mc-local's backups, or it is damaged`);
      if (!worlds.has(parts[0])) worlds.set(parts[0], new Set());
      worlds.get(parts[0]).add(parts.slice(1).join("/"));
      if (e.name.endsWith("/")) continue;
      const data = readZipEntry(e, read); // inflates to the declared size and checks the CRC
      files++;
      bytes += data.length;
      if (e.name.endsWith("/level.dat")) {
        const version = levelDataVersion(data);
        if (version === null) throw new Error(`${e.name} can't be read as a world file (damaged)`);
      }
    }
  } catch (err) {
    const why = err instanceof RangeError ? "its index points outside the file"
      : err.message.replace(/^refusing '[^']*': /, "");
    throw new Error(`${name} is damaged: ${why}. Do not rely on it — make a new backup.`);
  } finally {
    closeSync(fd);
  }
  // The same rule restore applies, so a backup that would be refused there is caught here instead.
  for (const [top, paths] of worlds) {
    if (!paths.has("level.dat")) {
      throw new Error(`${name} holds ${top}/ but no ${top}/level.dat, so restoring it would be refused: a corrupted file name can do this. It is not a usable backup.`);
    }
  }
  console.log(`${name} is good: ${worlds.size} world folder${worlds.size === 1 ? "" : "s"} (${[...worlds.keys()].join(", ")}), ` +
    `${files} file${files === 1 ? "" : "s"}, ${(bytes / 1048576).toFixed(1)} MB of data.`);
  console.log(`Every file unpacks to the size it declares and matches its checksum. Nothing was changed; restore it with: ${hint("[6]", "mc-local restore " + name)}`);
}

/** "5 min ago", "3 h ago", "2 days ago". */
function ago(ms) {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  return min < 60 ? `${min} min ago` : min < 2880 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`;
}

/** Resident memory of another process in MB, read from the OS; null when this OS does not give it. */
function processRssMb(pid) {
  try {
    if (process.platform === "linux") {
      const s = readFileSync(`/proc/${pid}/status`, "utf-8");
      const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(s);
      return m ? Math.round(Number(m[1]) / 1024) : null;
    }
    if (process.platform === "darwin") {
      const r = spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf-8", timeout: 2000 });
      const kb = Number(String(r.stdout).trim());
      return Number.isFinite(kb) && kb > 0 ? Math.round(kb / 1024) : null;
    }
  } catch {}
  return null; // Windows: not read (tasklist's wording is localized)
}

/** The running server's own live numbers for the menu header, or null when its console does not answer. */
async function liveStats(dir) {
  const reply = await sendControl(dir, { op: "stats" }, 2500);
  if (!reply || reply.startsWith("ERR ")) return null;
  try { return JSON.parse(reply); } catch { return null; }
}

/** 45 min, 3 h 20 min, 2 d 4 h. */
const uptimeWords = (ms) => {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
};

function lanAddress() {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list || []) if (a.family === "IPv4" && !a.internal) return a.address;
  }
  return null;
}

async function serverStatus(dir) {
  const running = isRunning(dir);
  const consoleReachable = running ? (await sendControl(dir, { op: "ping" }, 2000)) !== null : false;
  const cfg = loadConfig(dir);
  const jarSize = (MODDED.includes(cfg.type) || cfg.type === "quilt") ? (serverInstalled(dir, cfg) ? `${cfg.type} ${cfg.loader}` : "not installed")
    : existsSync(join(dir, "server.jar"))
    ? (statSync(join(dir, "server.jar")).size / 1024 / 1024).toFixed(1) + " MB"
    : "N/A";
  console.log(`Directory: ${dir}`);
  console.log(`Running:   ${running ? "yes" : restartWaiter(dir) ? "no — it crashed and starts again in a moment (mc-local stop cancels)" : "no"}`);
  const pending = running ? pendingUpdate(dir) : null;
  if (pending) console.log(`Update:    to ${pending} waiting for everyone to leave (mc-local update --cancel)`);
  if (cfg.restart_daily) {
    const min = Math.ceil((nextDaily(cfg.restart_daily, clockNow()) - clockNow()) / 60_000);
    console.log(`Restarts:  daily at ${cfg.restart_daily} (next in ${Math.floor(min / 60)} h ${min % 60} min)`);
  }
  console.log(`Type:      ${typeLabel(cfg)}`);
  console.log(`RAM:       ${cfg.ram_mb}MB`);
  console.log(`Port:      ${cfg.port}`);
  console.log(`Java:      ${cfg.java}`);
  console.log(`JAR:       ${jarSize}`);
  console.log(`PID:       ${running ? readPid(dir) : "N/A"}`);
  if (running && !consoleReachable) console.log(`Console:   gone — the mc-local console that started it was closed, so typed commands cannot reach it; "mc-local stop" still saves and stops it.`);
  else if (running) console.log(`Console:   reachable (${hint("[4] Send a command", "mc-local command <cmd>")}, ${hint("[2] Stop", "mc-local stop")})`);
  console.log(`Sharing:   ${cfg.share ? "on — friends anywhere join through bore.pub" : "off"}`);
  console.log(`Backups:   ${cfg.backup_every_min > 0 ? `every ${cfg.backup_every_min} min, keep ${cfg.backup_keep}` : "manual only"}` +
    (cfg.backup_copy_to ? `  (copied to ${cfg.backup_copy_to})` : ""));
  const last = listBackups(dir)[0];
  console.log(`Last:      ${last ? `${last.name} (${ago(last.mtimeMs)})` : "no backup yet — mc-local backup"}`);
  // The world the server plays: its size, seed and spawn point, read from its own level.dat (nothing guessed).
  const world = levelName(dir);
  const worldDir = join(dir, world);
  const levels = worldFolders(dir);
  if (levels.length) {
    let size = 0;
    try { size = filesSize(dir, levels); } catch {}
    const dims = levels.filter((f) => worldBase(f) === world).length;
    console.log(`World:     ${world} (active)${dims > 1 ? ` + ${dims - 1} dimension folder${dims > 2 ? "s" : ""}` : ""}  ${humanBytes(size)}`);
    const info = worldInfo(dir);
    if (info.seed !== null) console.log(`Seed:      ${info.seed}`);
    if (info.spawn) console.log(`Spawn:     ${info.spawn.join(", ")}`);
  } else console.log(`World:     ${world} (no folder yet — the first start makes it)`);
  if (running) {
    const lan = lanAddress();
    console.log(`Join:      localhost:${cfg.port}${lan ? `  (same network: ${lan}:${cfg.port})` : ""}`);
    const shared = readShare(dir);
    if (shared) console.log(`Internet:  ${shared}  (friends anywhere)`);
    else {
      const pub = await publicAddress(dir, cfg.port);
      if (pub?.source === "ping") console.log(`Internet:  ${pub.addr}  (friends anywhere — answered a live ping, ${pub.ms} ms, ${pub.version}, players ${pub.players.online}/${pub.players.max})`);
      else if (pub?.source === "dead") console.log(`Internet:  no answer — ${pub.addr} did not answer a ping (is mc-tunnel running?)`);
      else console.log(`Internet:  ${cfg.share ? "connecting…" : "off (--share on)"}`);
    }
  }
}

/** True when the server is running but its console can no longer be reached: the mc-local window that started it
 *  was closed (or the process was killed), so the private link is dead while Java keeps going. `stop` still works —
 *  SIGTERM makes Minecraft save and exit — but typed commands cannot. */
async function consoleIsGone(dir) {
  if (!isRunning(dir)) return false;
  const reply = await sendControl(dir, { op: "ping" }, 3000);
  return reply === null;
}

async function sendCommand(dir, cmd) {
  if (!cmd.trim()) throw new Error("Usage: mc-local command <server command>   e.g. mc-local command op Steve");
  if (!isRunning(dir)) throw new Error("Server not running.");
  // The console link drops a longer request, which used to read as "started by an older mc-local".
  // Measured like the request: JSON-escaped, beside the 48-character token and its wrapper.
  const size = JSON.stringify({ token: "x".repeat(48), line: cmd }).length + 1;
  if (size > CONTROL_MAX) {
    throw new Error(`That command is too long (${cmd.length} characters; the limit is about ${CONTROL_MAX - 80}).`);
  }
  const reply = await sendControl(dir, { line: cmd });
  if (reply === "OK") return console.log(`Sent: ${cmd.trim()}  (the reply shows in the server console)`);
  if (reply === "OK starting") return console.log(`The server is still starting: ${cmd.trim()} runs as soon as it is ready (the reply shows in the server console).`);
  if (await consoleIsGone(dir)) {
    throw new Error(`The server is still running, but the mc-local console that started it is gone (its window was closed, or the process was killed), so typed commands cannot reach it. ` +
      "The server keeps playing; stop it safely with: mc-local stop (that makes Minecraft save and exit).");
  }
  throw new Error(reply?.startsWith("ERR ") ? reply.slice(4)
    : "Can't reach the server console. If the mc-local window that started it is closed, run: mc-local stop");
}

// ---------------------------------------------------------------- downloads

/** Error codes meaning this computer can't reach the internet (or a name can't be looked up), not a host's fault. */
const NO_CONNECTION = /^(ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN)$/;
/** General hosts used only to ask "is there internet". Never bore.pub: its own delegation can break (lame/REFUSED)
 *  while the internet is fine, and that must look like a tunnel problem, not "No internet". */
const INTERNET_HOSTS = ["github.com", "piston-meta.mojang.com"];
/** True when at least one general host name can be looked up (gives up after 10 s). */
const online = (hosts = INTERNET_HOSTS) => Promise.race([
  (async () => {
    for (const h of hosts) { try { await dnsp.lookup(h); return true; } catch {} }
    return false;
  })(),
  new Promise((r) => setTimeout(r, 10_000, false).unref()),
]);

/** fetch with retries for network errors, 429 and 5xx (download hosts blip now and then). */
async function fetchRetry(url, { tries = 3, timeoutMs = 30_000, init = null } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { ...init, headers: { "User-Agent": USER_AGENT, ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
      if ((res.status === 429 || res.status >= 500) && attempt < tries) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (err) {
      const reason = err.name === "TimeoutError" ? `no response in ${timeoutMs / 1000}s` : err.cause?.code || err.cause?.message || err.message;
      if (attempt >= tries && NO_CONNECTION.test(err.cause?.code ?? "")) {
        throw Object.assign(new Error(`No internet connection? ${new URL(url).host} can't be reached (${err.cause.code}). Check the connection, then try again.`), { offline: true });
      }
      if (attempt >= tries) throw notAnswering(url, reason);
      await sleep(RETRY_MS * attempt);
    }
  }
}

/**
 * A host that is failing itself (HTTP 5xx/429 after the retries, no answer, a dropped connection, an answer that is
 * not its API's): err.hostDown is set, so a caller with an official second source can switch to it. Not set for
 * "no internet" (every host would fail) or a 404 (what was asked for isn't there).
 */
function notAnswering(url, why) {
  return Object.assign(new Error(`${new URL(url).host} is not answering right now (${why}). Nothing was changed; try again later.`), { hostDown: true });
}

/** An HTTP error status as an Error: plain words when the host is failing, the URL and status otherwise. */
function httpError(url, status) {
  if (status === 429 || status >= 500) return Object.assign(notAnswering(url, `HTTP ${status}`), { status });
  return Object.assign(new Error(`${url} → HTTP ${status}`), { status });
}

/** Tries `sources` (each a function asking one host) in order, moving on only while a host is failing; `name` says
 *  which host a source asks, for the note. The last host's error is the one shown. */
async function firstAnswering(sources, name, other) {
  for (let i = 0; ; i++) {
    try {
      return await sources[i]();
    } catch (err) {
      if (!err.hostDown || i + 1 >= sources.length) throw err;
      // stderr: --print-url's stdout stays just the URL
      console.warn(`${name(i)} is not answering right now; using ${other ? other(i + 1) : name(i + 1)} instead…`);
    }
  }
}

async function getJson(url) {
  const res = await fetchRetry(url);
  if (!res.ok) throw httpError(url, res.status);
  try {
    return await res.json();
  } catch {
    throw unexpectedAnswer(url); // e.g. a proxy's or captive portal's HTML page
  }
}

/** The host answered, but not with what its API promises: say which host, not "x is undefined". */
function unexpectedAnswer(url) {
  return Object.assign(new Error(`${new URL(url).hostname} sent an answer mc-local doesn't understand (${url}). Try again in a few minutes; if it keeps happening, update mc-local.`), { hostDown: true });
}

/** getJson, then `pick` the needed part; a missing part or a wrong shape is an unexpected answer. */
async function getFrom(url, pick) {
  const data = await getJson(url);
  let picked;
  try { picked = pick(data); } catch {}
  if (picked === undefined || picked === null) throw unexpectedAnswer(url);
  return picked;
}

/**
 * Streams url to dest (via dest.part) while hashing; verifies any given sha256/sha1/md5. Returns bytes.
 * A connection that drops mid-file, or a file that arrives corrupted, is downloaded again (3 tries in all).
 */
async function download(url, dest, expected = {}, what = "download", tries = 3) {
  // One part file per process: two installs started at once never write into each other's download.
  const part = `${dest}.${process.pid}.part`;
  removeDeadParts(dest);
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetchRetry(url, { timeoutMs: 15 * 60_000 }); // the whole file must arrive in 15 min
    } catch (err) {
      throw Object.assign(new Error(`Download failed: ${err.message}`), { offline: err.offline, hostDown: err.hostDown });
    }
    if (!res.ok || !res.body) { // retrying won't help
      const err = httpError(url, res.status);
      throw Object.assign(new Error(err.hostDown ? `Download failed: ${err.message}` : `Download failed: HTTP ${res.status} (${url})`), { hostDown: err.hostDown });
    }
    const length = Number(res.headers.get("content-length"));
    if (length > 0) {
      try { needSpace(dirname(dest), length, what); } catch (err) { await res.body.cancel().catch(() => {}); throw err; }
    }
    const hashes = Object.fromEntries(["sha512", "sha256", "sha1", "md5"].filter((a) => expected[a]).map((a) => [a, createHash(a)]));
    let bytes = 0;
    let start = Buffer.alloc(0); // the first bytes: a jar is a zip and starts with "PK"
    const hasher = new Transform({
      transform(chunk, _enc, done) {
        if (start.length < 4) start = Buffer.concat([start, chunk.subarray(0, 4 - start.length)]);
        bytes += chunk.length;
        for (const h of Object.values(hashes)) h.update(chunk);
        done(null, chunk);
      },
    });
    let problem = null;
    try {
      await pipeline(Readable.fromWeb(res.body), hasher, createWriteStream(part));
      const bad = Object.entries(hashes).find(([algo, h]) => h.digest("hex") !== expected[algo].toLowerCase());
      if (bad) problem = `it failed its ${bad[0]} check`;
      else if (expected.jar && bytes === 0) problem = "an empty file arrived";
      else if (expected.jar && (start.length < 4 || start.readUInt32LE(0) !== 0x04034b50)) problem = "what arrived is not a jar file";
    } catch (err) {
      if (["ENOSPC", "EACCES", "EPERM", "EROFS"].includes(err.code)) { // the disk, not the network
        try { unlinkSync(part); } catch {}
        throw new Error(err.code === "ENOSPC" ? `Could not save the ${what}: the disk is full. Free some space, then try again.`
          : `Could not save the ${what}: this folder can't be written to (${err.code}). Check its permissions, or use another --dir.`);
      }
      const why = err.name === "TimeoutError" || err.name === "AbortError" ? "it took longer than 15 min" : err.cause?.code || err.message;
      problem = `the connection dropped after ${(bytes / 1048576).toFixed(1)} MB (${why})`;
    }
    if (!problem) {
      renameSync(part, dest); // never leave a half-written file under the real name
      return bytes;
    }
    try { unlinkSync(part); } catch {}
    // hostDown: what this host sends keeps breaking, so a second source of the same (hash-checked) file is worth a try
    if (attempt >= tries) throw Object.assign(new Error(`The ${what} failed ${tries} times — last time ${problem}; nothing was installed. Check your connection and try again.`), { hostDown: true });
    console.log(`The ${what} failed (${problem}); trying again (${attempt + 1}/${tries})…`);
    await sleep(2 * RETRY_MS * attempt);
  }
}

/** download() from the first of `urls` whose host works: the others are official second sources of the same file
 *  (checked with the same hash), tried only when a host is failing. */
function downloadFrom(urls, dest, expected, what) {
  return firstAnswering(urls.map((url) => () => download(url, dest, expected, what)), (i) => new URL(urls[i]).host);
}

/** Free MB on the drive that holds `path` (or its nearest existing parent); Infinity when the OS can't say. */
function diskFreeMb(path) {
  if (process.env.MC_LOCAL_TEST_FREE_DISK_MB) return Number(process.env.MC_LOCAL_TEST_FREE_DISK_MB);
  let p = resolve(path);
  while (!existsSync(p) && dirname(p) !== p) p = dirname(p);
  try { const st = statfsSync(p); return Math.floor((st.bavail * st.bsize) / 1048576); } catch { return Infinity; }
}

/** Refuses up front, before a byte is written, when the drive can't hold what is about to be written: a disk that
 *  fills half-way used to end in Node's ENOSPC text, or a .part file left until the next run. */
function needSpace(path, bytes, what) {
  const needMb = Math.ceil(bytes / 1048576) + 50; // headroom: the server, its logs and the OS keep writing too
  const freeMb = diskFreeMb(path);
  if (freeMb < needMb) {
    throw new Error(`Not enough disk space for the ${what}: it needs about ${needMb} MB, and only ${freeMb} MB is free on that drive. ` +
      "Free some space (old backups are the backup-*.zip files in the server folder), then try again.");
  }
}

/** Total size of the files under the given folders of `root` (what a backup will hold, at most). */
function filesSize(root, folders) {
  let total = 0;
  for (const f of folders) {
    for (const e of readdirSync(join(root, f), { recursive: true, withFileTypes: true })) {
      if (e.isFile()) { try { total += statSync(join(e.parentPath ?? e.path, e.name)).size; } catch {} }
    }
  }
  return total;
}

/** Deletes part files left by downloads that were killed (their process is gone). */
function removeDeadParts(dest) {
  const prefix = basename(dest) + ".";
  let names = [];
  try { names = readdirSync(dirname(dest)); } catch {}
  for (const f of names) {
    if (!f.startsWith(prefix) || !f.endsWith(".part")) continue;
    const pid = Number(f.slice(prefix.length, -".part".length)); // NaN for the plain "x.part" older versions wrote
    let alive = false;
    if (Number.isInteger(pid) && pid > 0) try { process.kill(pid, 0); alive = true; } catch (err) { alive = err.code === "EPERM"; }
    if (!alive) try { unlinkSync(join(dirname(dest), f)); } catch {}
  }
}

/** Resolves "latest" to the newest stable Minecraft version the given server type supports. */
/** Compares dotted version numbers: 1.21.11 is newer than 1.21.9. */
function compareVersions(a, b) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}
const newestOf = (list) => list.reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b));

/** NeoForge's own version → the Minecraft it is for: 21.1.209 → 1.21.1, 21.0.5 → 1.21, 26.3.0.113 → 26.3,
 *  26.1.2.127 → 26.1.2. */
function neoforgeMinecraft(v) {
  const p = v.split(".");
  if (Number(p[0]) >= 26) return p[2] === "0" ? `${p[0]}.${p[1]}` : `${p[0]}.${p[1]}.${p[2]}`;
  return p[1] === "0" ? `1.${p[0]}` : `1.${p[0]}.${p[1]}`;
}
const NEOFORGE_MAVEN = "https://maven.neoforged.net/releases/net/neoforged/neoforge";
const FORGE_MAVEN = "https://maven.minecraftforge.net/net/minecraftforge/forge";
/** Forge before 1.17 starts differently (no argument file); mc-local runs 1.17 and newer. */
const FORGE_OLDEST = "1.17";
/** Stable NeoForge releases (betas and snapshot alphas left out). */
const neoforgeReleases = () => getFrom("https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge",
  (d) => (Array.isArray(d.versions) ? d.versions.filter((v) => typeof v === "string" && /^\d+(\.\d+){2,3}$/.test(v)) : null));
/** Forge's "<minecraft>-recommended" / "<minecraft>-latest" → Forge version. */
const forgePromos = () => getFrom("https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json",
  (d) => (d.promos && typeof d.promos === "object" && !Array.isArray(d.promos) ? d.promos : null));
/** The Minecraft versions Forge has a promoted build for, from 1.17 on. */
const forgeMinecrafts = (promos) => [...new Set(Object.keys(promos).map((k) => /^(\d+\.\d+(?:\.\d+)?)-(?:recommended|latest)$/.exec(k)?.[1]).filter(Boolean))]
  .filter((v) => compareVersions(v, FORGE_OLDEST) >= 0);
/** A checksum file (maven .sha1: 40 hex digits; Adoptium's .sha256.txt: 64, then the file name). */
async function getHash(url, digits = 40) {
  const res = await fetchRetry(url);
  if (!res.ok) throw httpError(url, res.status);
  const text = (await res.text()).trim().split(/\s/)[0].toLowerCase();
  if (text.length !== digits || !/^[0-9a-f]+$/.test(text)) throw unexpectedAnswer(url);
  return text;
}
const getSha1 = (url) => getHash(url, 40);

/** Mojang serves its version files from two official hosts (launchermeta is the older name of the same service). */
const MOJANG_META = ["piston-meta.mojang.com", "launchermeta.mojang.com"];
let mojangMetaFrom = 0; // once a host failed, the rest of this run asks the other one first

/** getFrom a Mojang metadata URL, from piston-meta or else launchermeta (same path, byte-identical files). */
async function fromMojang(url, pick) {
  const u = new URL(url);
  if (!MOJANG_META.includes(u.host)) return getFrom(url, pick);
  const hosts = [...MOJANG_META.slice(mojangMetaFrom), ...MOJANG_META.slice(0, mojangMetaFrom)];
  return firstAnswering(hosts.map((host, i) => async () => {
    const data = await getFrom(`https://${host}${u.pathname}${u.search}`, pick);
    mojangMetaFrom = MOJANG_META.indexOf(host);
    return data;
  }), (i) => hosts[i]);
}

async function latestVersion(type) {
  switch (type) {
    case "paper": {
      // newest group first; skip -pre / -rc
      return getFrom("https://fill.papermc.io/v3/projects/paper", (d) => Object.values(d.versions).flat().find((v) => !v.includes("-")));
    }
    case "fabric":
      return getFrom("https://meta.fabricmc.net/v2/versions/game", (d) => d.find((v) => v.stable).version);
    case "purpur":
      return getFrom("https://api.purpurmc.org/v2/purpur", (d) => d.versions.at(-1)); // oldest first
    case "quilt":
      // Quilt's own meta lists the game versions it supports, newest first; the installer needs a real number.
      return getFrom("https://meta.quiltmc.org/v3/versions/game", (d) => (d.find((v) => v.stable) || d[0]).version);
    case "neoforge": {
      const all = await neoforgeReleases();
      if (!all.length) throw unexpectedAnswer("https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge");
      return neoforgeMinecraft(newestOf(all));
    }
    case "forge": {
      const all = forgeMinecrafts(await forgePromos());
      if (!all.length) throw unexpectedAnswer("https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json");
      return newestOf(all);
    }
    default:
      return "latest"; // vanilla resolves it from its own manifest
  }
}

/** Returns { url, version, sha256?, sha1?, md5? } for the requested server type and version. */
async function resolveDownload(type, requested) {
  const version = requested.toLowerCase() === "latest" ? await latestVersion(type) : requested;
  const found = await resolveExact(type, version);
  return { version: found.version || version, ...found };
}

async function resolveExact(type, version) {
  switch (type) {
    case "paper": {
      // Paper's v2 API was shut down on 2026-07-01; v3 ("Fill") lists builds newest first.
      const builds = await getFrom(`https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(version)}/builds`, (d) => (Array.isArray(d) ? d : null));
      const build = builds.find((b) => b?.channel === "STABLE") || builds[0];
      const dl = build?.downloads?.["server:default"];
      if (!dl?.url) throw new Error(`No Paper build found for ${version}`);
      return { url: dl.url, sha256: dl.checksums?.sha256 };
    }
    case "vanilla": {
      const manifest = await fromMojang("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json", (d) => (Array.isArray(d.versions) && d.latest.release ? d : null));
      const id = version === "latest" ? manifest.latest.release : version;
      const ver = manifest.versions.find((v) => v?.id === id);
      if (!ver?.url) throw new Error(`Unknown vanilla version: ${version}`);
      const pkg = await fromMojang(ver.url, (d) => d.downloads);
      if (!pkg.server?.url) throw new Error(`Vanilla ${id} has no server jar`);
      const { url, sha1 } = pkg.server;
      // The same object (by its sha1) is also at Mojang's older official URL: the second source when piston-data fails.
      const mirrors = /^[0-9a-f]{40}$/.test(sha1 || "") && new URL(url).host === "piston-data.mojang.com"
        ? [`https://launcher.mojang.com/v1/objects/${sha1}/server.jar`] : [];
      return { url, sha1, version: id, mirrors };
    }
    case "fabric": {
      const newest = (url) => getFrom(url, (d) => (d.find((x) => x.stable) || d[0]).version);
      const [loader, installer] = await Promise.all([
        newest("https://meta.fabricmc.net/v2/versions/loader"),
        newest("https://meta.fabricmc.net/v2/versions/installer"),
      ]);
      return { url: `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(version)}/${encodeURIComponent(loader)}/${encodeURIComponent(installer)}/server/jar` };
    }
    case "purpur": {
      // Pin the build the checksum belongs to: "latest" could move between the two requests.
      const b = await getFrom(`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(version)}/latest`, (d) => (d.build ? d : null));
      return { url: `https://api.purpurmc.org/v2/purpur/${encodeURIComponent(version)}/${encodeURIComponent(b.build)}/download`, md5: b.md5 };
    }
    case "neoforge": {
      const builds = (await neoforgeReleases()).filter((v) => neoforgeMinecraft(v) === version);
      if (!builds.length) throw new Error(`No NeoForge for Minecraft ${version} (NeoForge starts at 1.20.2)`);
      const loader = newestOf(builds);
      const url = `${NEOFORGE_MAVEN}/${loader}/neoforge-${loader}-installer.jar`;
      return { url, sha1: await getSha1(`${url}.sha1`), loader };
    }
    case "forge": {
      if (!/^\d+\.\d+(\.\d+)?$/.test(version) || compareVersions(version, FORGE_OLDEST) < 0) {
        throw new Error(`mc-local runs Forge for Minecraft ${FORGE_OLDEST} and newer, not ${version}`);
      }
      const promos = await forgePromos();
      const loader = promos[`${version}-recommended`] || promos[`${version}-latest`];
      if (typeof loader !== "string" || !/^\d[\w.+-]*$/.test(loader)) throw new Error(`No Forge for Minecraft ${version}`);
      const full = `${version}-${loader}`;
      const url = `${FORGE_MAVEN}/${full}/forge-${full}-installer.jar`;
      return { url, sha1: await getSha1(`${url}.sha1`), loader };
    }
    case "quilt": {
      if (!/^\d+(\.\d+)*$/.test(version)) throw new Error(`Quilt needs a Minecraft version like 26.3, not ${version}`);
      // Quilt's own meta still lists the newest Minecraft (26.3) and its loader; the installer comes from its maven.
      // maven-metadata.xml is XML, so it is read as text (the JSON helpers would refuse it).
      const meta = await fetchRetry(`${QUILT_MAVEN}/org/quiltmc/quilt-installer/maven-metadata.xml`, { timeoutMs: 30_000 });
      if (!meta.ok) throw notAnswering(`${QUILT_MAVEN}/org/quiltmc/quilt-installer/maven-metadata.xml`, `HTTP ${meta.status}`);
      const xml = await meta.text();
      const installer = (/<release>([^<]+)<\/release>/.exec(xml) ?? /<latest>([^<]+)<\/latest>/.exec(xml))?.[1];
      const loaders = await getFrom("https://meta.quiltmc.org/v3/versions/loader", (d) => (Array.isArray(d) ? d : null));
      const stable = loaders.filter((l) => typeof l?.version === "string" && !/-(beta|alpha|pre|rc)/i.test(l.version)).map((l) => l.version);
      const loader = newestOf(stable.length ? stable : loaders.map((l) => l.version));
      if (!installer || !loader) throw new Error("Could not read Quilt's version lists just now. Nothing was changed; try again later.");
      const url = `${QUILT_MAVEN}/org/quiltmc/quilt-installer/${installer}/quilt-installer-${installer}.jar`;
      return { url, sha1: await getSha1(`${url}.sha1`), loader };
    }
    default:
      throw new Error(`Unknown type: ${type} (use ${SERVER_TYPES.join(", ")})`);
  }
}

/** Where a Forge/NeoForge install keeps the Java argument file that starts it (named per OS). */
function argsFile(cfg) {
  const name = IS_WIN ? "win_args.txt" : "unix_args.txt";
  return cfg.type === "neoforge" ? `libraries/net/neoforged/neoforge/${cfg.loader}/${name}`
    : `libraries/net/minecraftforge/forge/${cfg.version}-${cfg.loader}/${name}`;
}

/** Is a server of the saved type installed here (server.jar, or Forge/NeoForge's argument file)? */
function serverInstalled(dir, cfg) {
  if (cfg.type === "quilt") return !!cfg.loader && existsSync(join(dir, QUILT_LAUNCH));
  return MODDED.includes(cfg.type) ? !!cfg.loader && existsSync(join(dir, argsFile(cfg))) : existsSync(join(dir, "server.jar"));
}

/** mc-local looks after this Java: none chosen ("java" from PATH), or the one it put in <dir>/java. */
function javaIsManaged(dir, java) {
  return java === "java" || !relative(join(dir, "java"), javaPath(dir, java)).startsWith("..");
}

/**
 * Forge/NeoForge: downloads the installer (sha1-checked), gets the Java it needs, runs it with --installServer
 * in the server folder, and switches the settings over only when the argument file it writes is there. A
 * failed install leaves the settings, and so the server that worked, as they were.
 */
async function installModded(dir, type, target, flags) {
  const cfg = loadConfig(dir, ["type", "version"]);
  const next = { ...cfg, type, version: target.version, loader: target.loader };
  const name = type === "neoforge" ? "NeoForge" : type === "quilt" ? "Quilt" : "Forge";
  if (!flags.force && cfg.type === type && cfg.version === target.version && cfg.loader === target.loader && serverInstalled(dir, next)) {
    return console.log(`${type} ${target.version} (${name} ${target.loader}) is already installed and up to date; nothing downloaded.`);
  }
  let problem = javaProblem(dir, next);
  if (problem && javaIsManaged(dir, next.java)) {
    const need = problem.need || LATEST_JAVA;
    console.log(`${name}'s installer needs Java ${need} — getting it into ${join(dir, "java")} (one time)…`);
    await fetchJava(dir, need, {});
    next.java = loadConfig(dir, ["type", "version"]).java;
    problem = javaProblem(dir, next);
  }
  if (problem) throw new Error(problem.message);

  const installerName = `.mc-local-${type}-installer.jar`;
  const installer = join(dir, installerName);
  const logPath = join(dir, "logs", `mc-local-${type}-install.log`);
  console.log(`Downloading the ${name} ${target.loader} installer (Minecraft ${target.version})…`);
  console.log("From:", target.url);
  try {
    await download(target.url, installer, { sha1: target.sha1, jar: true }, `${name} installer download`);
    console.log(`Installing ${name} — it downloads Minecraft and its libraries (a minute or two)…`);
    mkdirSync(join(dir, "logs"), { recursive: true });
    // Relative names only, from inside the folder: a .cmd Java runs through the shell, where a path with
    // spaces would split. --installServer with no folder installs into the current one.
    // Forge/NeoForge: `--installServer` in the current folder. Quilt: `install server <mc> <loader>` into the
    // current folder, which also fetches Minecraft itself (--download-server).
    const installerArgs = type === "quilt"
      ? ["-jar", installerName, "install", "server", target.version, target.loader, "--install-dir=.", "--download-server"]
      : ["-jar", installerName, "--installServer"];
    const result = await new Promise((done) => {
      const log = createWriteStream(logPath);
      const proc = spawnJava(javaPath(dir, next.java), installerArgs, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
      const dots = setInterval(() => process.stdout.write("."), 3000);
      proc.stdout.pipe(log, { end: false });
      proc.stderr.pipe(log, { end: false });
      const finish = (r) => { clearInterval(dots); process.stdout.write("\n"); log.end(() => done(r)); };
      proc.on("error", (err) => finish({ error: err }));
      proc.on("close", (code) => finish({ code }));
    });
    const marker = type === "quilt" ? QUILT_LAUNCH : argsFile(next);
    if (result.error || result.code !== 0 || !existsSync(join(dir, marker))) {
      let tail = "";
      try { tail = readFileSync(logPath, "utf-8").trim().split(/\r?\n/).slice(-6).map((l) => "  " + l).join("\n"); } catch {}
      const why = result.error ? result.error.message : result.code !== 0 ? `it stopped with exit code ${result.code}` : `it did not write ${marker}`;
      throw new Error(`The ${name} installer failed (${why}); the server was not changed.` + (tail ? `\nLast lines:\n${tail}` : "") + `\nFull log: ${logPath}`);
    }
  } finally {
    for (const f of [installer, `${installer}.log`]) try { unlinkSync(f); } catch {}
  }
  const saved = loadConfig(dir, ["type", "version"]);
  saveConfig(dir, { ...saved, type, version: target.version, loader: target.loader });
  console.log(`Installed ${name} ${target.loader} for Minecraft ${target.version}. Put mods (.jar) in ${join(dir, "mods")}.`);
}

/** Most Fabric mods need Fabric API, and a server missing it crashes on start with a mod-loading error that says
 *  nothing about why. So a Fabric install offers it — with --fabric-api, or asked [Y/n] in the menu — and never
 *  installs it silently, and never fails the install if it cannot be fetched. */
async function offerFabricApi(dir, type, version, flags = {}) {
  if (type !== "fabric") return; // --fabric-api means nothing on another server
  const has = existsSync(join(dir, "mods")) && readdirSync(join(dir, "mods")).some((f) => /fabric-api/i.test(f) && /\.jar$/i.test(f));
  if (has) return;
  const want = Boolean(flags["fabric-api"]); // in the menu the parent asks in its own words, so nothing is asked here
  if (!want) {
    console.log(hint(
      "Note: most Fabric mods also need Fabric API — add it from [M] (Add a mod) when you add your first mod.",
      "Note: most Fabric mods also need Fabric API. Add it with: mc-local modrinth install fabric-api (or pass --fabric-api next time)."));
    return;
  }
  try {
    console.log("Getting Fabric API (most Fabric mods need it)…");
    await modrinthInstall(dir, ["fabric-api"]);
  } catch (err) {
    // The server itself installed fine; this part is an extra, so it must not undo that.
    console.warn(`Note: Fabric API was not added (${err.message}). The server is installed; add it later with: mc-local modrinth install fabric-api`);
  }
}

/** `install custom <file.jar>` — run a server jar the owner already has (a build from elsewhere, a modpack's jar,
 *  an older version kept on disk) instead of downloading one. The file is checked to be a jar, copied beside a
 *  temp name, and renamed into place, so a failed copy never leaves a half-written server.jar. */
async function installCustomJar(dir, file, flags = {}) {
  if (!file) throw new Error("Which jar? Give the file: mc-local install custom <path to server.jar>");
  const from = resolve(dir, file);
  if (!existsSync(from)) throw new Error(`${from} not found`);
  const st = statSync(from);
  if (!st.isFile()) throw new Error(`${from} is not a file: give the server .jar itself, not a folder`);
  if (!/\.jar$/i.test(from)) throw new Error(`${basename(from)} is not a .jar file`);
  if (isRunning(dir)) throw new Error(`Stop the server first (${hint("[2]", "mc-local stop")}) — it is using the jar an install replaces.`);
  // A jar is a zip: read the first bytes rather than trusting the name (a truncated download is the usual mistake).
  const head = Buffer.alloc(4);
  const fd = openSync(from, "r");
  try { readSync(fd, head, 0, 4, 0); } finally { closeSync(fd); }
  if (head.readUInt32LE(0) !== 0x04034b50) {
    throw new Error(`${basename(from)} is not a jar file (its first bytes are not a zip header, so it is damaged or not a jar). Download it again, or pick the real server jar.`);
  }
  needSpace(dir, st.size, "server jar");
  const dest = join(dir, "server.jar");
  const part = `${dest}.${process.pid}.part`;
  try {
    copyFileSync(from, part);
    renameSync(part, dest);
  } catch (err) {
    try { unlinkSync(part); } catch {}
    throw new Error(`Could not copy ${basename(from)} into ${dir} (${err.message}). The previous server.jar was left as it was.`);
  }
  const saved = loadConfig(dir, ["type", "version"]);
  saveConfig(dir, { ...saved, type: CUSTOM_TYPE, version: CUSTOM_TYPE });
  console.log(`Installed ${basename(from)} as this folder's server.jar (${(st.size / 1048576).toFixed(1)} MB).`);
  console.log(`Note: mc-local cannot check which Java your jar needs, so it will not warn about the Java version. If the server fails with a Java error, run ${hint("[8]", "mc-local java 21")} (or 17 / 25) and pass --java.`);
  console.log(`Start it: ${hint("[1]", "mc-local start")}. Mods, worlds, backups and the rest work as usual.`);
}

async function install(dir, type, version, flags) {
  if (!type || !version) throw new Error(`Usage: mc-local install <${SERVER_TYPES.join("|")}|${CUSTOM_TYPE}> <version|latest|path to a .jar>`);
  type = type.toLowerCase(); // "Paper" is how the name is written
  if (type === CUSTOM_TYPE) return installCustomJar(dir, version, flags);
  if (!SERVER_TYPES.includes(type)) throw new Error(`Unknown type: ${type} (use ${SERVER_TYPES.join(", ")}, or ${CUSTOM_TYPE} <file.jar>)`);
  if (!flags["print-url"] && isRunning(dir)) throw new Error(`Stop the server first (${hint("[2]", "mc-local stop")}) — it is using the files an install replaces.`);
  const versionHint = (err) => /HTTP 40[04]/.test(err.message) ? new Error(`${err.message} — is ${version} a valid ${type} version?`) : err;
  const target = await resolveDownload(type, version).catch((err) => { throw versionHint(err); });
  if (flags["print-url"]) {
    console.log(target.url);
    return;
  }
  const before = loadConfigForMenu(dir).cfg;
  const hadServer = serverInstalled(dir, before);
  await withInstallLock(dir, () => fetchJar(dir, type, target, flags, versionHint));
  await offerFabricApi(dir, type, target.version, flags);
  // Mods are made for one Minecraft version and one loader: say so when either just changed.
  const mods = modFiles(dir, { type });
  if (mods.length && hadServer && (before.type !== type || before.version !== target.version)) {
    console.log(`Note: mods/ holds ${mods.length} mod${mods.length > 1 ? "s" : ""} (${mods.slice(0, 3).join(", ")}${mods.length > 3 ? ", …" : ""}). ` +
      `${before.type === type ? `They were made for Minecraft ${before.version}` : `They were set up for ${before.type}`}: ` +
      `the server won't start unless each is a ${type} mod for ${target.version}. Replace or remove the ones that aren't.`);
  }
}

/**
 * Moves the server to the newest Minecraft of its type: backs the worlds up first (Minecraft upgrades a world
 * when it loads it, and an upgraded world can't be opened by the old version again), installs the new jar,
 * then fetches the Java it needs when mc-local manages Java (none chosen, or the one in <dir>/java).
 */
/** The mod files a Fabric/Forge/NeoForge server loads from <dir>/mods. */
function modFiles(dir, cfg) {
  if (!MOD_LOADERS.includes(cfg.type)) return [];
  try { return readdirSync(join(dir, "mods")).filter((f) => f.toLowerCase().endsWith(".jar")); } catch { return []; }
}

const MOD_OFF = ".disabled"; // a mod turned off is <name>.jar.disabled: Fabric, Forge and NeoForge load only .jar files

/** mkdir -p that answers false instead of throwing (a folder that cannot be created is a condition, not a crash). */
const mkdirSafe = (dir) => { try { mkdirSync(dir, { recursive: true }); return true; } catch { return false; } };

/** Every mod file in <dir>/mods, on (.jar) and off (.jar.disabled), sorted by name. */
/** The jars in a content folder (mods/ or plugins/): <name>.jar is on, <name>.jar.disabled is off. */
function contentList(dir, folder = "mods") {
  let entries;
  try { entries = readdirSync(join(dir, folder), { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isFile()).flatMap(({ name: file }) => {
    const lower = file.toLowerCase();
    if (lower.endsWith(".jar")) return [{ file, name: file, on: true }];
    if (lower.endsWith(".jar" + MOD_OFF)) return [{ file, name: file.slice(0, -MOD_OFF.length), on: false }];
    return [];
  }).sort((a, b) => a.name.localeCompare(b.name) || Number(b.on) - Number(a.on));
}
const modList = (dir) => contentList(dir, "mods");

/**
 * mc-local mods [list | off <mod> | on <mod> | remove <mod>]. <mod> is its number in the list, its file name, or
 * the name without .jar. Only names found in mods/ are used, so a typed path can't reach another file.
 */
/** `mods` and `plugins` are the same job on different folders: list, off, on, remove. */
/** `mods` and `plugins` are the same job on different folders: list, off, on, remove. */
function content(dir, { kind, folderName, allowed, wrongAdvice }) {
  return (action = "list", which) => {
    const cfg = loadConfig(dir);
    if (!allowed.includes(cfg.type)) {
      const installed = serverInstalled(dir, cfg);
      throw new Error(installed ? wrongAdvice(cfg) : `No server installed yet — ${kind}s work on ${allowed.join(", ")}. ` +
        hint("Install one with [5].", "Install one with: mc-local install fabric latest"));
    }
    const folder = join(dir, folderName);
    const list = contentList(dir, folderName);
    if (action === "list") {
      if (!list.length) return console.log(`No ${kind}s yet. Put ${kind} files (.jar) made for ${cfg.type} ${cfg.version} in ${folder}`);
      console.log(`${kind[0].toUpperCase()}${kind.slice(1)}s in ${folder} (they must be ${cfg.type} ${kind}s for Minecraft ${cfg.version}):`);
      list.forEach((m, i) => console.log(`  [${i + 1}] ${m.name}${m.on ? "" : "  (off)"}`));
      return console.log(`Turn one off, on or remove it with: mc-local ${kind}s off|on|remove <number or name>`);
    }
    if (!["off", "on", "remove"].includes(action)) throw new Error(`'${kind}s ${action}' is not an action — use: ${kind}s list, ${kind}s off <${kind}>, ${kind}s on <${kind}>, ${kind}s remove <${kind}>.`);
    if (!which) throw new Error(`Which ${kind}? Give its number or name from: mc-local ${kind}s list`);
    const want = which.toLowerCase();
    const found = /^\d+$/.test(which) ? [list[Number(which) - 1]].filter(Boolean)
      : list.filter((m) => [m.file, m.name, m.name.replace(/\.jar$/i, "")].some((n) => n.toLowerCase() === want));
    if (!found.length) throw new Error(`No ${kind} '${which}' in ${folderName}/. See the list with: ${hint(`[${kind === "mod" ? "M" : "X"}]`, `mc-local ${kind}s list`)}`);
    if (found.length > 1) throw new Error(`'${which}' is both on and off (${found.map((m) => m.file).join(" and ")}) — remove one of them.`);
    const [m] = found;
    // The server loads these when it starts and keeps the files open (Windows won't let them be moved then).
    if (isRunning(dir)) throw new Error(`Stop the server first (${hint("[2]", "mc-local stop")}) — ${kind}s are loaded when it starts.`);
    if (action === "remove") {
      // Kept, not deleted: a world backup does not hold mods, so this file would otherwise be gone for good. Loaders
      // ignore subfolders (Fabric and Forge read only the top level, Bukkit only plugins/ itself), so removed/ is
      // never loaded — and the file can be copied back out if the removal was a mistake.
      const aside = join(folder, "removed");
      if (!mkdirSafe(aside)) {
        return console.log(`Removed ${m.name} from ${folderName}/ — the file itself could not be moved aside (${aside} could not be created), so it was deleted.`);
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const stem = m.name.replace(/\.jar$/i, "");
      let to = join(aside, `${stem}-${stamp}.jar`);
      for (let n = 2; existsSync(to); n++) to = join(aside, `${stem}-${stamp}-${n}.jar`);
      renameSync(join(folder, m.file), to);
      return console.log(`Removed ${m.name} from ${folderName}/ — it is kept in ${folderName}/removed/ (${basename(to)}), so a mistake can be undone: copy it back to ${folderName}/.`);
    }
    if (m.on === (action === "on")) return console.log(`${m.name} is already ${action}.`);
    const to = m.on ? m.file + MOD_OFF : m.name;
    if (existsSync(join(folder, to))) throw new Error(`${folderName}/ already has ${to} — remove one of the two first.`);
    renameSync(join(folder, m.file), join(folder, to));
    console.log(m.on ? `Turned ${m.name} off — the server skips it from the next start (the file is now ${to}).`
      : `Turned ${m.name} on — the server loads it from the next start.`);
  };
}

/** mods/ for Fabric, Quilt, Forge and NeoForge. */
const mods = (dir) => content(dir, {
  kind: "mod", folderName: "mods", allowed: MOD_LOADERS,
  wrongAdvice: (cfg) => (["paper", "purpur"].includes(cfg.type)
    ? `A ${cfg.type} server loads plugins, not mods: they live in plugins/. See them with: mc-local plugins list`
    : `A ${cfg.type} server loads neither mods nor plugins.`),
});

/** plugins/ for Paper and Purpur — the same list/off/on/remove as mods. */
const plugins = (dir) => content(dir, {
  kind: "plugin", folderName: "plugins", allowed: ["paper", "purpur"],
  wrongAdvice: (cfg) => (MOD_LOADERS.includes(cfg.type)
    ? `A ${cfg.type} server loads mods, not plugins: they live in mods/. See them with: mc-local mods list`
    : `A ${cfg.type} server loads neither mods nor plugins.`),
});

const stopForWorlds = (dir) => {
  if (isRunning(dir)) throw new Error("Stop the server first (mc-local stop) — it has the world open, and a running server rewrites server.properties.");
};

/** `mc-local worlds import <folder|zip> [--name <name>]` — bring in a world made elsewhere (a singleplayer save,
 *  or a backup folder). It is never switched to and never overwrites a world: the files are unpacked into a staging
 *  folder first and only then renamed into place, so a failure leaves the server folder as it was. */
function importWorld(dir, source, flags = {}) {
  stopForWorlds(dir);
  if (!source) throw new Error("Which world? Give the folder or .zip to import: mc-local worlds import <folder or zip> [--name <name>]");
  const from = resolve(dir, source);
  if (!existsSync(from)) throw new Error(`${from} not found`);
  const st = statSync(from);
  const isZip = st.isFile() && /\.zip$/i.test(from);
  if (!st.isDirectory() && !isZip) throw new Error(`${basename(from)} is neither a folder nor a .zip file`);
  // A folder that holds this server (or is it) cannot be imported into it: the staging folder would be copied into
  // itself, for ever. Refused before anything is created.
  const inside = (child, parent) => {
    const rel = relative(parent, child); // same separator rules and case folding as this OS
    return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
  };
  if (inside(dir, from)) {
    throw new Error(`${from} contains this server (or is it), so importing it would copy the server into itself, for ever. ` +
      `Point at the world folder you want to import — the one holding level.dat — not at a folder that contains this server. Nothing was changed.`);
  }
  const wanted = String(flags.name ?? "").trim();
  const name = wanted || nameFromFolder(basename(from).replace(/\.zip$/i, ""));
  if (!WORLD_NAME.test(name)) throw new Error(`'${name}' can't be a world name: use 1–32 letters, digits, - or _ (pass --name <name>)`);
  const known = worldBaseNames(dir);
  if (known.includes(name)) {
    throw new Error(`A world called ${name} already exists here, and importing never overwrites one. Pick another name (--name ${name}-2), or delete that world first.`);
  }
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  let staging = join(dir, `.import-${ts}`);
  for (let n = 2; existsSync(staging); n++) staging = join(dir, `.import-${ts}-${n}`);
  mkdirSync(staging, { recursive: true });
  let files = 0;
  try {
    if (isZip) {
      const fd = openSync(from, "r");
      try {
        const { entries, read } = readZipIndex(fd);
        const parts = entries.map((e) => safeZipPath(e.name));
        const bad = entries.find((e, i) => !parts[i]);
        if (bad) throw new Error(`refusing '${bad.name}': a zip entry may not point outside the world it holds`);
        // A zip often wraps everything in one folder ("bundle/level.dat"): that folder is the world, not a subfolder.
        const tops = new Set(parts.map((x) => x[0]));
        const wrapped = !parts.some((x) => x.length === 1 && x[0] === "level.dat") && tops.size === 1;
        needSpace(dir, entries.reduce((sum, e) => sum + e.size, 0), "import");
        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          const rel = safeZipPath(e.name).slice(wrapped ? 1 : 0);
          if (!rel.length) continue; // the wrapper folder itself
          const target = join(staging, ...rel);
          if (e.name.endsWith("/")) { mkdirSync(target, { recursive: true }); continue; }
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, readZipEntry(e, read));
          files++;
        }
      } finally { closeSync(fd); }
    } else {
      needSpace(dir, filesSize(from, readdirSync(from, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name))
        + (() => { try { return statSync(join(from, "level.dat")).size; } catch { return 0; } })(), "import");
      copyTree(from, staging);
      files = 1;
    }
    if (!existsSync(join(staging, "level.dat"))) {
      throw new Error(`that ${isZip ? "zip" : "folder"} holds no level.dat, so it is not a Minecraft world. Point at the world's own folder (the one with level.dat in it)`);
    }
    // The file may hold anything: NBT-check it so a wrong pick is refused here rather than at the next start.
    if (!readNbtFile(join(staging, "level.dat"))?.Data) {
      throw new Error("its level.dat can't be read as a Minecraft world file (damaged, or the wrong folder?)");
    }
    renameSync(staging, join(dir, name));
  } catch (err) {
    rmSync(staging, { recursive: true, force: true }); // nothing half-copied stays in the server folder
    throw err;
  }
  console.log(`Imported ${name} from ${basename(from)}${files ? ` (${files} file${files === 1 ? "" : "s"})` : ""}. ` +
    `Nothing was overwritten and the world being played did not change. Play it: mc-local worlds use ${name}`);
}

/** Copies a folder's whole tree, keeping its structure. */
function copyTree(from, to) {
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.name.startsWith(".import-")) continue; // a staging folder of an import in progress: never copy it into one
    const src = join(from, e.name), dst = join(to, e.name);
    if (e.isDirectory()) { mkdirSync(dst, { recursive: true }); copyTree(src, dst); }
    else if (e.isFile()) copyFileSync(src, dst);
  }
}

/** `mc-local worlds …` — list, new, use, rename, delete. Minecraft builds a world at the first start, so "new"
 *  means: name it in server.properties and the next start makes it. Nothing here ever deletes a world outright. */
function worlds(dir, action = "list", a, b, flags = {}) {
  const act = action || "list";
  if (act === "list") return printWorlds(dir);
  if (!["new", "use", "rename", "delete", "import"].includes(act)) {
    throw new Error(`Unknown worlds command: ${act}. Use: mc-local worlds [new <name> | import <folder or zip> | use <name> | rename <old> <new> | delete <name>]`);
  }
  if (act === "new") {
    stopForWorlds(dir);
    const name = String(a ?? "").trim();
    if (!WORLD_NAME.test(name)) throw new Error(`'${name}' can't be a world name: use 1–32 letters, digits, - or _ (no spaces, so it is also a safe folder name)`);
    const known = worldBaseNames(dir);
    if (known.includes(name)) throw new Error(`A world called ${name} already exists here (${known.join(", ")}). Pick another name, or switch to it: mc-local worlds use ${name}`);
    const type = String(flags.type ?? "default");
    if (!WORLD_TYPES[type]) throw new Error(`--type must be ${Object.keys(WORLD_TYPES).join(", ")} (not '${type}')`);
    const seed = flags.seed === undefined ? "" : String(flags.seed).trim();
    if (seed && !/^\S{1,32}$/.test(seed)) throw new Error(`--seed must be one word of at most 32 characters (a number, or text), not '${seed}'`);
    writeProperty(dir, "level-name", name);
    writeProperty(dir, "level-type", WORLD_TYPES[type]);
    writeProperty(dir, "level-seed", seed); // empty = a random seed, and not the old world's seed reused
    console.log(`Created ${name}: it is the world the server plays from now on, and Minecraft builds it at the first start` +
      (seed ? ` with seed ${seed}` : " with a random seed") + ` (${type}). Nothing was deleted.`);
    return;
  }
  if (act === "import") return importWorld(dir, String(a ?? "").trim(), flags);
  if (act === "use") {
    stopForWorlds(dir);
    const name = String(a ?? "").trim();
    const known = worldBaseNames(dir);
    if (!known.includes(name)) throw new Error(`There is no world called ${name} in this folder. Worlds here: ${known.join(", ") || "none"} (make one: mc-local worlds new <name>)`);
    writeProperty(dir, "level-name", name);
    console.log(`Now playing ${name}. Start the server to play it (mc-local start).`);
    return;
  }
  if (act === "rename") {
    stopForWorlds(dir);
    const from = String(a ?? "").trim(), to = String(b ?? "").trim();
    const known = worldBaseNames(dir);
    if (!known.includes(from)) throw new Error(`There is no world called ${from} in this folder. Worlds here: ${known.join(", ") || "none"}`);
    if (!WORLD_NAME.test(to)) throw new Error(`'${to}' can't be a world name: use 1–32 letters, digits, - or _ (no spaces, so it is also a safe folder name)`);
    if (known.includes(to)) throw new Error(`A world called ${to} already exists here — pick another name`);
    // Every folder of that world moves together: arena → pvp, arena_nether → pvp_nether, arena_the_end → …
    const moved = [];
    try {
      for (const f of worldFolders(dir).filter((x) => worldBase(x) === from)) {
        const target = to + f.slice(from.length);
        renameSync(join(dir, f), join(dir, target));
        moved.push([target, f]);
      }
    } catch (err) {
      for (const [target, f] of moved.reverse()) { try { renameSync(join(dir, target), join(dir, f)); } catch {} }
      throw new Error(`Couldn't rename ${from} to ${to} (${err.message}). Nothing was changed.`);
    }
    const wasActive = levelName(dir) === from;
    if (wasActive) writeProperty(dir, "level-name", to);
    console.log(`Renamed ${from} to ${to} (${moved.length} folder${moved.length === 1 ? "" : "s"})${wasActive ? ", and it is still the world the server plays" : ""}.`);
    return;
  }
  // delete: the folder(s) are moved into deleted-<name>-<time>/ — a delete that can't be undone by accident.
  stopForWorlds(dir);
  const name = String(a ?? "").trim();
  const known = worldBaseNames(dir);
  if (!known.includes(name)) throw new Error(`There is no world called ${name} in this folder. Worlds here: ${known.join(", ") || "none"}`);
  const active = levelName(dir);
  if (name === active) {
    throw new Error(`${name} is the world the server plays (level-name=${active}), so it can't be deleted. Switch to another world first (mc-local worlds use <name>), then delete this one.`);
  }
  if (!flags.yes) {
    throw new Error(`Deleting a world is serious: type its name to be sure (the menu asks), or pass --yes: mc-local worlds delete ${name} --yes`);
  }
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  let container = `deleted-${name}-${ts}`;
  for (let n = 2; existsSync(join(dir, container)); n++) container = `deleted-${name}-${ts}-${n}`;
  mkdirSync(join(dir, container));
  const moved = [];
  try {
    for (const f of worldFolders(dir).filter((x) => worldBase(x) === name)) {
      renameSync(join(dir, f), join(dir, container, f));
      moved.push(f);
    }
  } catch (err) {
    for (const f of moved) { try { renameSync(join(dir, container, f), join(dir, f)); } catch {} }
    try { rmSync(join(dir, container), { recursive: true, force: true }); } catch {}
    throw new Error(`Couldn't move ${name} aside (${err.message}). Nothing was deleted.`);
  }
  console.log(`Deleted ${name} (${moved.join(", ")}). It is kept in ${container}/ — move that folder's world folders back to bring the world back.`);
}

async function update(dir, flags) {
  if (!serverInstalled(dir, loadConfigForMenu(dir).cfg)) throw new Error(hint("No server installed yet — choose [5].", "No server installed yet. Run: mc-local install paper latest"));
  if (flags.cancel) {
    if (!isRunning(dir)) return console.log("The server is not running, so no update is waiting.");
    const reply = await sendControl(dir, { op: "update-cancel" });
    if (reply === null) throw new Error("Could not reach the running server's console to cancel the update.");
    return console.log(reply === "OK" ? "The waiting update is cancelled; the server keeps running as it is." : "No update is waiting.");
  }
  // --when-empty while it runs: the running `start` waits for everyone to leave, then saves, updates and starts
  // again in its own window. Stopped: nobody can be playing, so it updates now.
  const later = flags["when-empty"] && !flags["print-url"] && isRunning(dir);
  if (!flags["print-url"] && !later && isRunning(dir)) {
    throw new Error(`Stop the server first (${hint("[2]", "mc-local stop")}) — then update. ` +
      "Or let it update by itself once nobody is playing: mc-local update --when-empty");
  }
  const cfg = loadConfig(dir);
  if (cfg.type === CUSTOM_TYPE) {
    throw new Error(`This server runs a jar you supplied (${hint("type custom", "mc-local install custom")}), so mc-local does not know where a newer one would come from. Get the new jar yourself, then run: ${hint("[5] Install", "mc-local install custom <new-server.jar>")} — worlds, mods and settings are kept.`);
  }
  const target = await resolveDownload(cfg.type, "latest");
  if (flags["print-url"]) return console.log(target.url);
  if (cfg.version === target.version && cfg.loader === target.loader && !flags.force) {
    return console.log(`This server is already the newest (${cfg.type} ${target.version}); nothing to do.`);
  }
  if (later && cfg.version !== target.version && modFiles(dir, cfg).length && !flags.force) {
    // checked now, not in an hour when the players have left: the same message as below
  } else if (later) {
    const reply = await sendControl(dir, { op: "update-when-empty", to: target.version, force: Boolean(flags.force) });
    if (reply === null) throw new Error("Could not reach the running server's console. Stop it, then run: mc-local update");
    if (reply !== "OK") throw new Error(reply.replace(/^ERR /, ""));
    return console.log(`The server will update ${cfg.type} ${cfg.version} → ${target.version} by itself as soon as nobody is playing: ` +
      "it saves, backs up, updates and starts again in its own window. Players are told in chat. Cancel: mc-local update --cancel");
  }
  // Mods are made for one Minecraft version: old ones in mods/ stop the new server from starting.
  const mods = cfg.version !== target.version ? modFiles(dir, cfg) : [];
  if (mods.length && !flags.force) { // also for --when-empty: told now, not when everyone has left
    // Asked, not assumed: which of them already have a build for the target Minecraft. A check that cannot run
    // leaves the message exactly as it was — it must never be the reason an update is refused.
    const compat = cfg.type in MODRINTH_LOADER ? await modCompat(dir, cfg, target.version) : { checked: false };
    let detail = "";
    if (compat.checked) {
      const ready = compat.ready.map((x) => x.file);
      const waiting = compat.waiting.map((x) => x.file);
      if (ready.length) detail += ` ${ready.length} of them already ha${ready.length > 1 ? "ve" : "s"} a build for ${target.version} (${ready.join(", ")}) — install those first: ${hint("[M] then [U]", "mc-local modrinth outdated --update")}.`;
      if (waiting.length) detail += ` ${waiting.length} do${waiting.length > 1 ? "" : "es"} not yet (${waiting.join(", ")}): waiting is the safe choice.`;
      if (compat.unknown.length) detail += ` ${compat.unknown.length} could not be checked (not on Modrinth: ${compat.unknown.join(", ")}).`;
    }
    throw new Error(`${mods.length} mod${mods.length > 1 ? "s" : ""} in mods/ (${mods.slice(0, 3).join(", ")}${mods.length > 3 ? ", …" : ""}) ` +
      `${mods.length > 1 ? "are" : "is"} made for Minecraft ${cfg.version}, so the server would not start on ${target.version}. ` +
      `Nothing was changed.${detail} Get versions of them for ${target.version}, or update anyway with ${hint("[U] and y", "mc-local update --force")} — the old mods are then moved to mods-before-${cfg.version}/.`);
  }
  if (worldFolders(dir).length) {
    console.log(`Backing up the worlds before updating ${cfg.type} ${cfg.version} → ${target.version}…`);
    try {
      await backup(dir);
    } catch (err) {
      throw new Error(`Could not back up the worlds (${err.message}) — nothing was updated.`);
    }
  }
  await withInstallLock(dir, () => fetchJar(dir, cfg.type, target, { ...flags, force: true }, (err) => err));
  if (mods.length) { // only once the new server is in: a failed update leaves everything as it was
    let aside = join(dir, `mods-before-${cfg.version}`);
    for (let n = 2; existsSync(aside); n++) aside = join(dir, `mods-before-${cfg.version}-${n}`);
    try {
      renameSync(join(dir, "mods"), aside);
      console.log(`Moved the ${mods.length} old mod${mods.length > 1 ? "s" : ""} to ${basename(aside)}/ — put versions for ${target.version} in mods/.`);
    } catch (err) {
      console.warn(`Warning: could not move mods/ aside (${err.message}). Remove the old mods before starting, or the server won't start.`);
    }
  }
  const now = loadConfig(dir);
  const problem = javaProblem(dir, now);
  if (problem && javaIsManaged(dir, now.java)) {
    console.log(`Minecraft ${target.version} needs Java ${problem.need || LATEST_JAVA} — getting it into ${join(dir, "java")}…`);
    await installJava(dir, String(problem.need || LATEST_JAVA), {});
  } else if (problem) console.log(`Note: ${problem.message}`);
  console.log(green(`Updated ${cfg.type} ${cfg.version} → ${target.version}.`) +
    (worldFolders(dir).length ? " If anything is wrong, the backup above puts the old worlds back (restore)." : "") +
    (process.env.MC_LOCAL_STARTS_AFTER_UPDATE ? "" : ` Start it: ${hint("[1]", "mc-local start")}`)); // --when-empty starts it itself
}

async function fetchJar(dir, type, target, flags, versionHint) {
  if (INSTALLER_TYPES.includes(type)) return installModded(dir, type, target, flags);
  const cfg = loadConfig(dir, ["type", "version"]);
  const jarPath = join(dir, "server.jar");
  removeDeadParts(jarPath);
  const algo = ["sha256", "sha1", "md5"].find((a) => target[a]); // fabric publishes none: always downloaded (it's tiny)
  if (!flags.force && algo && existsSync(jarPath) &&
      createHash(algo).update(readFileSync(jarPath)).digest("hex") === target[algo].toLowerCase()) {
    cfg.type = type;
    cfg.version = target.version;
    delete cfg.loader;
    saveConfig(dir, cfg);
    return console.log(`${type} ${target.version} is already installed and up to date (${algo} matches); nothing downloaded.`);
  }
  console.log(`Downloading ${type} ${target.version} server JAR…`);
  console.log("From:", target.url);
  let bytes;
  try {
    bytes = await downloadFrom([target.url, ...(target.mirrors || [])], jarPath, { sha256: target.sha256, sha1: target.sha1, md5: target.md5, jar: true }, "downloaded jar");
  } catch (err) {
    throw versionHint(err);
  }
  cfg.type = type;
  cfg.version = target.version;
  delete cfg.loader;
  saveConfig(dir, cfg);
  console.log(`Downloaded ${(bytes / 1024 / 1024).toFixed(1)} MB to ${jarPath}`);
  const problem = javaProblem(dir, cfg);
  if (problem && cfg.java === "java") { // none chosen: start (and the menu) fetch it by themselves
    if (!IN_MENU) console.log(`Java ${problem.need || LATEST_JAVA} will be downloaded into this folder automatically when the server first starts (or now: mc-local java).`);
  } else if (problem) console.log(`Note: ${problem.message}`);
}

// ---------------------------------------------------------------- backup (built-in zip writer)
// Pure Node, so the archive is the same .zip on every OS: no zip/tar binaries needed, and files
// the running server keeps locked (session.lock on Windows) are skipped instead of failing.

const crc32 = zlib.crc32 ?? (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
})();

function dosDateTime(d) {
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** Zips the given top-level folders of root into zipPath. Returns { files, skipped }. ZIP64 when needed. */
function writeZip(zipPath, root, folders) {
  const part = zipPath + ".part";
  const fd = openSync(part, "w");
  const entries = [];
  const skipped = [];
  let offset = 0;
  const put = (buf) => {
    for (let o = 0; o < buf.length;) o += writeSync(fd, buf, o);
    offset += buf.length;
  };
  const add = (name, data, mtime) => {
    const nameBuf = Buffer.from(name, "utf8");
    let method = 0;
    let body = data;
    if (data.length > 0) {
      const z = zlib.deflateRawSync(data);
      if (z.length < data.length) { method = 8; body = z; }
    }
    const e = { nameBuf, method, crc: data.length ? crc32(data) : 0, csize: body.length, size: data.length, offset, ...dosDateTime(mtime) };
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x0800, 6); // names are UTF-8
    h.writeUInt16LE(method, 8);
    h.writeUInt16LE(e.time, 10);
    h.writeUInt16LE(e.date, 12);
    h.writeUInt32LE(e.crc, 14);
    h.writeUInt32LE(e.csize, 18);
    h.writeUInt32LE(e.size, 22);
    h.writeUInt16LE(nameBuf.length, 26);
    put(h);
    put(nameBuf);
    put(body);
    entries.push(e);
  };
  const walk = (rel) => {
    const abs = join(root, rel);
    add(rel + "/", Buffer.alloc(0), statSync(abs).mtime);
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      const r = `${rel}/${ent.name}`;
      if (ent.isDirectory()) walk(r);
      else if (ent.isFile() && ent.name !== "session.lock") { // symlinks are skipped on purpose
        let data;
        try { data = readFileSync(join(root, r)); } catch (err) {
          if (!["EBUSY", "EPERM", "EACCES", "ENOENT"].includes(err.code)) throw err;
          skipped.push(r); // locked or deleted mid-backup
          continue;
        }
        add(r, data, statSync(join(root, r), { throwIfNoEntry: false })?.mtime ?? new Date());
      }
    }
  };
  try {
    for (const f of folders) walk(f);
    const cdStart = offset;
    for (const e of entries) {
      const z64 = e.offset >= 0xffffffff; // entries are < 2 GB each, so only offsets can overflow
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      // "Made by" Unix: Info-ZIP's unzip ignores the UTF-8 flag (and reads names as CP437) for MS-DOS archives.
      h.writeUInt16LE((3 << 8) | (z64 ? 45 : 20), 4);
      h.writeUInt16LE(z64 ? 45 : 20, 6);
      h.writeUInt16LE(0x0800, 8);
      h.writeUInt16LE(e.method, 10);
      h.writeUInt16LE(e.time, 12);
      h.writeUInt16LE(e.date, 14);
      h.writeUInt32LE(e.crc, 16);
      h.writeUInt32LE(e.csize, 20);
      h.writeUInt32LE(e.size, 24);
      h.writeUInt16LE(e.nameBuf.length, 28);
      h.writeUInt16LE(z64 ? 12 : 0, 30);
      const isDir = e.nameBuf.at(-1) === 0x2f;
      h.writeUInt32LE((((isDir ? 0o40755 : 0o100644) << 16) | (isDir ? 0x10 : 0)) >>> 0, 38); // Unix mode + DOS dir bit
      h.writeUInt32LE(z64 ? 0xffffffff : e.offset, 42);
      put(h);
      put(e.nameBuf);
      if (z64) {
        const x = Buffer.alloc(12);
        x.writeUInt16LE(1, 0);
        x.writeUInt16LE(8, 2);
        x.writeBigUInt64LE(BigInt(e.offset), 4);
        put(x);
      }
    }
    const cdSize = offset - cdStart;
    const n = entries.length;
    if (n >= 0xffff || cdStart >= 0xffffffff || cdSize >= 0xffffffff) {
      const z64End = offset;
      const r = Buffer.alloc(56);
      r.writeUInt32LE(0x06064b50, 0);
      r.writeBigUInt64LE(44n, 4);
      r.writeUInt16LE(45, 12);
      r.writeUInt16LE(45, 14);
      r.writeBigUInt64LE(BigInt(n), 24);
      r.writeBigUInt64LE(BigInt(n), 32);
      r.writeBigUInt64LE(BigInt(cdSize), 40);
      r.writeBigUInt64LE(BigInt(cdStart), 48);
      put(r);
      const loc = Buffer.alloc(20);
      loc.writeUInt32LE(0x07064b50, 0);
      loc.writeBigUInt64LE(BigInt(z64End), 8);
      loc.writeUInt32LE(1, 16);
      put(loc);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Math.min(n, 0xffff), 8);
    end.writeUInt16LE(Math.min(n, 0xffff), 10);
    end.writeUInt32LE(Math.min(cdSize, 0xffffffff), 12);
    end.writeUInt32LE(Math.min(cdStart, 0xffffffff), 16);
    put(end);
    closeSync(fd);
  } catch (err) {
    try { closeSync(fd); } catch {}
    try { unlinkSync(part); } catch {}
    throw new Error(err.code === "ENOSPC" ? "Backup failed: the disk filled up while writing it (nothing was kept). Free some space, then try again."
      : "Backup failed: " + err.message);
  }
  renameSync(part, zipPath);
  return { files: entries.length, skipped };
}

/** The archive the user named, checked to be a file: a folder (or a vanished path) is a plain mistake, and Node's
 *  EISDIR/ENOENT text is not something a player should have to read. Used by restore and backup verify. */
function archiveFile(dir, file) {
  const p = resolve(dir, file);
  const st = statSync(p, { throwIfNoEntry: false });
  if (!st) throw new Error(`${p} not found`);
  if (st.isDirectory()) throw new Error(`${p} is a folder, not a .zip backup: give the backup-*.zip file itself (or leave the name out to use the newest).`);
  return p;
}

/** Copies a finished backup to the second location in the settings, if there is one, and checks the copy with a
 *  sha256 hash. A backup on the same disk as the world is not a backup against that disk failing — this is the copy
 *  that is. A copy that fails never fails the backup: the local file is already safe, so the message says exactly
 *  what exists and what does not. */
async function copyBackup(backupPath) {
  const dir = dirname(backupPath);
  const target = loadConfig(dir).backup_copy_to;
  if (!target) return;
  const name = basename(backupPath);
  // The same folder is not a second location: saying "copied and checked" there would tell the player their backup
  // is safe from a disk failure when it is on the very disk that holds the world.
  if (resolve(target) === resolve(dir)) {
    console.warn(`Warning: --copy-to names this server's own folder, so there is no second copy — the backup is only on this disk. ` +
      "Pick another folder (another disk, a USB drive, a network share): mc-local init --copy-to <folder>");
    return;
  }
  // The folder itself may be created, but not a whole tree: "/media/usb2/…" typed as "/media/usb22/…" would
  // otherwise quietly make a folder nobody mounts.
  try {
    if (!existsSync(target)) {
      if (!existsSync(dirname(target))) throw new Error(`its parent folder ${dirname(target)} does not exist`);
      mkdirSync(target, { recursive: true });
      console.log(`Made the copy folder ${target}.`);
    }
    if (!statSync(target).isDirectory()) throw new Error("it is a file, not a folder");
    const dest = join(target, name);
    const part = `${dest}.${process.pid}.part`;
    const hash = () => createHash("sha256").update(readFileSync(backupPath)).digest("hex");
    const before = hash();
    copyFileSync(backupPath, part);
    if (createHash("sha256").update(readFileSync(part)).digest("hex") !== before) throw new Error("the copy does not match the backup (a failing disk?)");
    renameSync(part, dest); // whole or not at all
    console.log(`Also copied to ${dest} (checked with sha256).`);
  } catch (err) {
    try { const p = join(target, `${name}.${process.pid}.part`); if (existsSync(p)) unlinkSync(p); } catch {}
    console.warn(`Warning: the backup was made, but it was NOT copied to ${target} (${err.message}). ` +
      "It exists only on this disk. Fix the path with: mc-local init --copy-to <folder>");
  }
}

/** Deletes the oldest automatic backups beyond `keep`. Manual backups are never touched. */
/** The time an automatic backup was taken, from its own file name (backup-auto-<ISO>.zip). The name is used, not the
 *  file's modified time: a copy made later keeps its meaning only in the name. null when the name does not say. */
function backupTime(name) {
  const m = /^backup-auto-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-\d+)?\.zip$/.exec(name);
  if (!m) return null;
  const at = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
  return Number.isNaN(at) ? null : at;
}

/**
 * Which automatic backups to keep: the newest of every hour for a day, of every day for a week, of every week for four.
 * Anything older than four weeks goes. This is what makes an hourly schedule usable — a month of hourly backups would
 * be 720 files, while this is about 24 + 7 + 4.
 */
const RETENTION = [
  { withinMs: 24 * 3600_000, bucket: (d) => d.toISOString().slice(0, 13) },        // yyyy-mm-ddThh
  { withinMs: 7 * 24 * 3600_000, bucket: (d) => d.toISOString().slice(0, 10) },     // yyyy-mm-dd
  { withinMs: 28 * 24 * 3600_000, bucket: (d) => `${d.getUTCFullYear()}-w${Math.floor(d.getUTCDate() / 7)}-${d.getUTCMonth()}` },
  { withinMs: Infinity, bucket: () => null },                                      // too old: no bucket, so not kept
];

/** The files to delete under the retention rule, given {name, path, at} sorted newest first. */
function expiredByRetention(backups, now = Date.now()) {
  const kept = new Set(); // one bucket per period
  const del = [];
  for (const b of backups) {
    const age = now - b.at;
    const rule = RETENTION.find((r) => age < r.withinMs);
    const bucket = rule.bucket(new Date(b.at));
    if (bucket === null || bucket === undefined) { del.push(b); continue; }
    if (kept.has(bucket)) { del.push(b); continue; }
    kept.add(bucket);
  }
  return del;
}

/** Deletes old automatic backups in `folder` by the retention rule, and never more than `keep` of them at all.
 *  Manual backups are never touched. Runs on the server folder and on the second location, so neither grows forever. */
function pruneAutoBackups(folder, keep) {
  let names = [];
  try { names = readdirSync(folder).filter((f) => f.startsWith("backup-auto-") && f.endsWith(".zip")); } catch { return; }
  const autos = names
    .map((name) => ({ name, path: join(folder, name), at: backupTime(name) }))
    .filter((b) => b.at !== null)
    .sort((a, b) => b.at - a.at);
  // Two rules, both applied: the time-based tiers, and the plain "keep the newest N" cap the user set.
  const drop = new Set(expiredByRetention(autos).map((b) => b.name));
  for (const b of autos.slice(Math.max(keep, 1))) drop.add(b.name);
  let removed = 0;
  for (const b of autos) {
    if (!drop.has(b.name)) continue;
    try { unlinkSync(b.path); removed++; } catch {}
  }
  if (removed) console.log(`Retention: removed ${removed} old automatic backup${removed === 1 ? "" : "s"} from ${folder}.`);
}

/**
 * Removes what a backup or restore that was killed left behind (a half-written backup-*.zip.part, a
 * .restore-* staging folder): otherwise each one sits in the server folder for good, as large as the world.
 * Only things untouched for a while are removed, so one that is still being written is left alone.
 */
function removeLeftovers(dir, pattern, olderThanMs) {
  let names = [];
  try { names = readdirSync(dir); } catch {}
  for (const f of names) {
    if (!pattern.test(f)) continue;
    const st = statSync(join(dir, f), { throwIfNoEntry: false });
    if (!st || Date.now() - st.mtimeMs < olderThanMs) continue;
    try {
      rmSync(join(dir, f), { recursive: true, force: true });
      console.log(`Removed ${f}, left over from a ${f.startsWith(".restore-") ? "restore" : "backup"} that did not finish.`);
    } catch {}
  }
}

async function backup(dir, { auto = false } = {}) {
  const all = worldFolders(dir); // every world in the folder, not only the one being played
  if (!all.length) throw new Error("No world/ directory found (a world folder holds a level.dat).");
  const worlds = all;
  needSpace(dir, filesSize(dir, worlds), "backup"); // a zip is at most the size of what it holds
  removeLeftovers(dir, /^backup-.*\.zip\.part$/, 15 * 60_000); // a backup in progress writes all the time
  let hold = null;
  if (isRunning(dir)) {
    hold = await sendControl(dir, { op: "save" }, 90_000, { hold: true });
    if (hold?.reply === "OK") {
      console.log("Saved the world and paused autosave for the backup…");
    } else {
      console.warn("Warning: the server is running — chunks it hasn't saved yet won't be in this backup.");
      console.warn("For a consistent copy, type 'save-all' in the server console first, or stop the server.");
    }
  }
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const base = join(dir, `backup-${auto ? "auto-" : ""}${ts}`);
  let backupPath = `${base}.zip`;
  // A manual and an automatic backup can start in the same second: never share a file.
  for (let n = 2; existsSync(backupPath) || existsSync(backupPath + ".part"); n++) backupPath = `${base}-${n}.zip`;
  let result;
  try {
    result = writeZip(backupPath, dir, worlds);
  } finally {
    await hold?.release(); // the server turns autosave back on
  }
  if (result.skipped.length) console.warn(`Skipped ${result.skipped.length} file(s) in use: ${result.skipped.slice(0, 5).join(", ")}`);
  const size = statSync(backupPath).size;
  console.log(`Backup saved: ${backupPath} (${(size / 1024 / 1024).toFixed(1)} MB)`);
  await copyBackup(backupPath);
  if (auto) {
    const cfg = loadConfig(dir);
    pruneAutoBackups(dir, cfg.backup_keep);
    if (cfg.backup_copy_to && existsSync(cfg.backup_copy_to)) pruneAutoBackups(cfg.backup_copy_to, cfg.backup_keep);
  }
}

// ---------------------------------------------------------------- restore (built-in zip reader)

/** Lists a zip's entries from its central directory (ZIP64 aware), reading only what it needs. */
function readZipIndex(fd) {
  const size = fstatSync(fd).size;
  const read = (pos, len) => {
    const b = Buffer.alloc(len);
    let got = 0;
    while (got < len) {
      const n = readSync(fd, b, got, len - got, pos + got);
      if (n === 0) break;
      got += n;
    }
    return b.subarray(0, got);
  };
  const tailLen = Math.min(size, 65_557); // EOCD (22) + max comment (65535)
  const tail = read(size - tailLen, tailLen);
  const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("it is not a zip file, or it was cut off (copied or downloaded only in part)");
  let count = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdStart = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdStart === 0xffffffff) {
    const locPos = size - tailLen + eocd - 20;
    const loc = read(locPos, 20);
    if (loc.readUInt32LE(0) !== 0x07064b50) throw new Error("broken ZIP64 archive");
    const rec = read(Number(loc.readBigUInt64LE(8)), 56);
    if (rec.readUInt32LE(0) !== 0x06064b50) throw new Error("broken ZIP64 archive");
    count = Number(rec.readBigUInt64LE(32));
    cdSize = Number(rec.readBigUInt64LE(40));
    cdStart = Number(rec.readBigUInt64LE(48));
  }
  const cd = read(cdStart, cdSize);
  const entries = [];
  for (let p = 0; entries.length < count; ) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error("broken central directory");
    const flags = cd.readUInt16LE(p + 8);
    const e = {
      method: cd.readUInt16LE(p + 10), crc: cd.readUInt32LE(p + 16),
      csize: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), offset: cd.readUInt32LE(p + 42),
    };
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    e.name = cd.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x0800 ? "utf8" : "latin1");
    // ZIP64 extra field: the 0xffffffff fields follow, in order size, csize, offset.
    for (let x = p + 46 + nameLen; x < p + 46 + nameLen + extraLen; ) {
      const id = cd.readUInt16LE(x);
      const len = cd.readUInt16LE(x + 2);
      if (id === 1) {
        let q = x + 4;
        for (const k of ["size", "csize", "offset"]) if (e[k] === 0xffffffff) { e[k] = Number(cd.readBigUInt64LE(q)); q += 8; }
      }
      x += 4 + len;
    }
    if (flags & 1) throw new Error(`${e.name} is encrypted`);
    entries.push(e);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, read };
}

/** Tag ids in NBT, the format Minecraft writes its .dat files in. */
const NBT_END = 0, NBT_BYTE = 1, NBT_INT = 3, NBT_LONG = 4, NBT_INT_ARRAY = 11, NBT_COMPOUND_TYPE = 10;

/** A minimal NBT reader (no dependency; enough for level.dat and the world's data/*.dat files). Each value comes
 *  back as `{ t, v }` so that the tag type survives: a game rule stored as a Byte is a true/false rule, the same
 *  0/1 stored as an Int is a number. A Long stays a BigInt — a Minecraft seed is a 64-bit number, and turning it
 *  into a double would print a seed that never existed. Reads gzipped or raw bytes.
 *  Everything a file says about its own length is checked against the bytes actually left before anything is
 *  allocated, so a damaged or crafted file gives an error instead of a hang or an out-of-memory. */
const NBT_MAX_BYTES = 256 * 1024 * 1024; // a real level.dat is far smaller; this only stops a decompression bomb
const NBT_MAX_DEPTH = 512;
function readNbt(input) {
  let buf = input;
  try { buf = zlib.gunzipSync(buf, { maxOutputLength: NBT_MAX_BYTES }); } catch (err) {
    if (err.code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength/.test(err.message)) throw new Error("the file unpacks to more than 256 MB, which no world file does (damaged?)");
  }
  if (buf.length > NBT_MAX_BYTES) throw new Error("the file is bigger than 256 MB (damaged?)");
  let p = 0;
  const need = (n) => { if (n < 0 || p + n > buf.length) throw new Error("the file ends in the middle of a value (damaged)"); };
  const u2 = () => { need(2); const v = buf.readUInt16BE(p); p += 2; return v; };
  const i4 = () => { need(4); const v = buf.readInt32BE(p); p += 4; return v; };
  /** A count read from the file, checked against what is left: a lie is an error, never a huge allocation.
   *  Note (measured, 2026-11-28): every tag type consumes at least one byte, so a lying count already fails on the
   *  first read past the end — this check is defence in depth, not the thing that prevents the hang, and removing it
   *  changes no test's result. It stays because it makes the intent explicit and keeps the failure message honest. */
  const count = (minBytesEach) => {
    const n = i4();
    if (n < 0 || n * minBytesEach > buf.length - p) throw new Error("the file claims more values than it holds (damaged)");
    return n;
  };
  const readStr = () => { const n = u2(); need(n); const s = buf.subarray(p, p + n).toString("utf8"); p += n; return s; };
  function payload(t, depth = 0) {
    if (depth > NBT_MAX_DEPTH) throw new Error("the file nests deeper than any world file (damaged)");
    switch (t) {
      case 1: { need(1); return { t: 1, v: buf.readInt8(p++) }; }
      case 2: { need(2); const v = buf.readInt16BE(p); p += 2; return { t: 2, v }; }
      case 3: return { t: 3, v: i4() };
      case 4: { need(8); const v = buf.readBigInt64BE(p); p += 8; return { t: 4, v }; } // exact: a Long stays a BigInt
      case 5: { need(4); const v = buf.readFloatBE(p); p += 4; return { t: 5, v }; }
      case 6: { need(8); const v = buf.readDoubleBE(p); p += 8; return { t: 6, v }; }
      case 7: { const n = count(1); const v = buf.subarray(p, p + n); p += n; return { t: 7, v }; }
      case 8: return { t: 8, v: readStr() };
      case 9: { // a list of values of one type (an empty list has a type of 0)
        need(1); const et = buf[p++];
        if (et === NBT_END) { const n = i4(); if (n !== 0) throw new Error("the file has a list of nothing with entries (damaged)"); return { t: 9, v: [] }; }
        const n = count(1);
        const v = [];
        for (let i = 0; i < n; i++) v.push(payload(et, depth + 1));
        return { t: 9, v };
      }
      case 10: return { t: 10, v: compound(depth + 1) };
      case 11: { const n = count(4); const v = []; for (let i = 0; i < n; i++) v.push(i4()); return { t: 11, v }; }
      case 12: { const n = count(8); const v = []; for (let i = 0; i < n; i++) { need(8); v.push(buf.readBigInt64BE(p)); p += 8; } return { t: 12, v }; }
      default: throw new Error(`unknown NBT tag ${t} (damaged file?)`);
    }
  }
  function compound(depth = 0) {
    if (depth > NBT_MAX_DEPTH) throw new Error("the file nests deeper than any world file (damaged)");
    const obj = Object.create(null); // a key from the file can never become "constructor" or "__proto__" here
    for (;;) {
      need(1);
      const t = buf[p++];
      if (t === NBT_END) return obj;
      obj[readStr()] = payload(t, depth);
    }
  }
  need(1);
  if (buf[p++] !== NBT_COMPOUND_TYPE) throw new Error("not an NBT file");
  readStr(); // the root compound's name: always empty in Minecraft's files
  return compound();
}

/** The .dat file at `path` read as NBT, or null when it is missing or damaged (never a guess). */
function readNbtFile(path) {
  try { return existsSync(path) ? readNbt(readFileSync(path)) : null; } catch { return null; }
}

/** The world the server plays, as a folder. */
const worldPath = (dir) => join(dir, levelName(dir));

/** The world's seed, spawn point and format version, read from the world's own files. Minecraft has moved these
 *  three times, so each is looked for where every version put it rather than guessed from a version number:
 *    seed  — data/minecraft/world_gen_settings.dat (`seed`), else level.dat Data.WorldGenSettings.seed (1.16-1.21.4),
 *            else Data.RandomSeed (before 1.16);
 *    spawn — level.dat Data.spawn.pos (an IntArray or a list of three), else SpawnX/SpawnY/SpawnZ.
 *  A value that is not there is null, so status says nothing rather than something made up. */
function worldInfo(dir) {
  const out = { seed: null, spawn: null, version: null };
  const world = worldPath(dir);
  const level = readNbtFile(join(world, "level.dat"));
  const data = level?.Data?.v ?? null;
  const gen = readNbtFile(join(world, "data", "minecraft", "world_gen_settings.dat"));
  /** A seed as an exact decimal string (a Long stays a BigInt all the way to the screen), or null. */
  const asSeed = (node) => (node && [NBT_BYTE, NBT_INT, NBT_LONG].includes(node.t) ? String(node.v) : null);
  out.seed = asSeed(gen?.data?.v?.seed) ?? asSeed(gen?.seed)
    ?? asSeed(data?.WorldGenSettings?.v?.seed) ?? asSeed(data?.RandomSeed);
  const raw = data?.spawn?.v?.pos;
  const pos = raw?.t === NBT_INT_ARRAY ? raw.v : raw?.t === 9 ? raw.v.map((x) => x?.v) : null;
  if (Array.isArray(pos) && pos.length === 3 && pos.every((x) => typeof x === "number")) {
    out.spawn = pos.map((x) => Math.round(x));
  } else if ([data?.SpawnX?.v, data?.SpawnY?.v, data?.SpawnZ?.v].every((x) => typeof x === "number")) {
    out.spawn = [data.SpawnX.v, data.SpawnY.v, data.SpawnZ.v];
  }
  out.version = data?.DataVersion?.v ?? null;
  return out;
}

/** A rule name as both formats spell it, for matching only: minecraft:keep_inventory and keepInventory are the
 *  same rule, and 26.x renamed several. */
const ruleKey = (name) => String(name).replace(/^minecraft:/i, "").replace(/[^A-Za-z0-9]/g, "").toLowerCase();

/** The rules owners change most, in both spellings 1.21 and 26.x use (only the ones the world actually has are
 *  offered, so this list never invents a rule). */
const COMMON_RULES = new Set([
  "keepinventory", "dodaylightcycle", "advancetime", "doweathercycle", "advanceweather",
  "domobspawning", "spawnmobs", "spawnmonsters", "mobgriefing", "donaturalregeneration", "naturalregeneration",
  "naturalhealthregeneration", "falldamage", "firedamage", "drowningdamage", "pvp", "randomtickspeed",
  "doimmediaterespawn", "immediaterespawn", "sendcommandfeedback", "commandblockoutput", "showdeathmessages",
  "announceadvancements", "keepprojectiles", "dotiledrops", "blockdrops", "entitydrops",
]);

/** The world's saved game rules, name → { value, kind } (`kind` is "bool" for a rule Minecraft stored as a Byte
 *  and "number" for one stored as an Int). 26.x keeps them in data/minecraft/game_rules.dat, 1.21 and earlier in
 *  level.dat's Data.GameRules. null when the world has no saved rules yet — which is the truth, not "none set". */
function savedGameRules(dir) {
  const world = worldPath(dir);
  const rules = {};
  let found = false;
  const direct = readNbtFile(join(world, "data", "minecraft", "game_rules.dat"));
  for (const [name, node] of Object.entries(direct?.data?.v ?? {})) {
    if (typeof node?.v !== "number") continue;
    const bool = node.t === NBT_BYTE;
    rules[name] = { value: bool ? (node.v ? "true" : "false") : String(node.v), kind: bool ? "bool" : "number" };
    found = true;
  }
  if (!found) {
    for (const [name, node] of Object.entries(readNbtFile(join(world, "level.dat"))?.Data?.v?.GameRules?.v ?? {})) {
      if (typeof node?.v !== "string") continue;
      rules[name] = { value: node.v, kind: /^(true|false)$/i.test(node.v) ? "bool" : "number" };
      found = true;
    }
  }
  return found ? rules : null;
}

/** What a typed answer becomes for this rule: "true"/"false" for a true/false rule, a whole number otherwise.
 *  null when it can't be one — nothing is sent to the server then. */
function ruleValue(rule, raw) {
  const text = String(raw).trim();
  if (rule.kind === "bool") {
    if (/^(true|on|yes|1)$/i.test(text)) return "true";
    if (/^(false|off|no|0)$/i.test(text)) return "false";
    return null;
  }
  return /^-?\d{1,10}$/.test(text) ? String(Number(text)) : null;
}

/** `mc-local gamerules [set <rule> <value>]` — the world's own rules, and (while the server runs) changing one
 *  through its console. A rule is part of the world, not server.properties: Minecraft writes it when it saves,
 *  so it is set by the running server itself, never by editing a file under it. */
async function gamerules(dir, action = "list", rule, value) {
  const act = action || "list";
  const rules = savedGameRules(dir);
  if (!rules) {
    throw new Error(`This world has no game rules yet: Minecraft writes them when it saves. Start the server once (${hint("[1]", "mc-local start")}), stop it, then come back.`);
  }
  if (act !== "set") {
    if (act !== "list") throw new Error(`Unknown gamerules command: ${act}. Use: mc-local gamerules [set <rule> <value>]`);
    const names = Object.keys(rules).sort();
    console.log(`Game rules of ${levelName(dir)} (${names.length}) — change one while the server runs: mc-local gamerules set <rule> <value>`);
    for (const name of names) console.log(`  ${name.padEnd(40)} ${rules[name].value}`);
    return;
  }
  if (!isRunning(dir)) {
    throw new Error(`Start the server first: a game rule belongs to the world, and Minecraft writes it when it saves, so changing it while the server is stopped means editing its save file. Start it (${hint("[1]", "mc-local start")}), set the rule, and it is saved.`);
  }
  const key = Object.keys(rules).find((n) => n === rule) ?? Object.keys(rules).find((n) => ruleKey(n) === ruleKey(rule));
  if (!key) {
    const near = Object.keys(rules).filter((n) => ruleKey(n).includes(ruleKey(rule))).slice(0, 5);
    throw new Error(`There is no game rule called ${rule} in this world${near.length ? `. Did you mean: ${near.join(", ")}?` : `. See them all: ${hint("[G] then [0]", "mc-local gamerules")}`}`);
  }
  // Only a plain rule name is ever sent: the name comes from the world's own file, and this keeps a damaged one
  // from turning into several console arguments.
  if (!/^[A-Za-z0-9_:.\-]+$/.test(key)) throw new Error(`The world's rule name '${key}' is not a plain rule name, so it is not sent to the console.`);
  const v = ruleValue(rules[key], value);
  if (v === null) {
    throw new Error(rules[key].kind === "bool"
      ? `${key} is a true or false rule: give true or false (not '${value}')`
      : `${key} takes a whole number (not '${value}')`);
  }
  await sendCommand(dir, `gamerule ${key} ${v}`);
  console.log(`Game rule sent: ${key} = ${v}. The server answers in its console window, and saves it with the world.`);
}

/** One zip entry's bytes, inflation capped at the size the entry declares and checked against its CRC. Shared by
 *  restore and worlds import, so a crafted zip is refused the same way in both. */
function readZipEntry(e, read) {
  const head = read(e.offset, 30);
  if (head.readUInt32LE(0) !== 0x04034b50) throw new Error(`${e.name}: broken entry`);
  const start = e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  const raw = read(start, e.csize);
  let data = null;
  if (e.method === 0) data = raw;
  else if (e.method === 8) {
    // Never inflate past the size the entry declares: a crafted zip could otherwise expand to gigabytes.
    try { data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, e.size) }); }
    catch { throw new Error(`${e.name} is damaged (does not unpack to its stated size)`); }
  }
  if (!data) throw new Error(`${e.name}: unsupported compression method ${e.method}`);
  if (data.length !== e.size || crc32(data) !== e.crc) throw new Error(`${e.name} is damaged (checksum mismatch)`);
  return data;
}

/** A file or folder name inside a zip, checked so it can only ever land inside the folder it is unpacked into. */
function safeZipPath(name) {
  if (name.includes("\\") || name.includes("\0") || /^[a-z]:/i.test(name) || name.startsWith("/")) return null;
  const parts = name.split("/").filter((x) => x !== "");
  if (!parts.length || parts.some((x) => x === "." || x === "..")) return null;
  return parts;
}

/** A world name made from a folder's name: "My Singleplayer World" → "My_Singleplayer_World". */
function nameFromFolder(basenameHint) {
  const clean = String(basenameHint).trim().replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);
  return WORLD_NAME.test(clean) ? clean : "imported";
}

/** A datapack name as the console wants it: a plain name, no quotes and no spaces, so it is always one argument. */
const PACK_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/** Which datapacks the world has on and off, from level.dat's Data.DataPacks (Minecraft's own record: it is what
 *  the game loads at start). null when the world has no such record yet — the truth, not "nothing installed". */
function savedDataPacks(dir) {
  const packs = readNbtFile(join(worldPath(dir), "level.dat"))?.Data?.v?.DataPacks?.v;
  if (!packs) return null;
  const texts = (node) => (node?.t === 9 ? node.v.map((x) => x?.v).filter((v) => typeof v === "string") : []);
  const enabled = texts(packs.Enabled), disabled = texts(packs.Disabled);
  return enabled.length || disabled.length ? { enabled, disabled } : null;
}

/** The datapacks in the world's datapacks folder: a .zip file or a folder holding pack.mcmeta. */
function packFiles(dir) {
  const root = join(worldPath(dir), "datapacks");
  let names = [];
  try { names = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  return names
    .filter((e) => (e.isFile() && /\.zip$/i.test(e.name)) || (e.isDirectory() && existsSync(join(root, e.name, "pack.mcmeta"))))
    .map((e) => e.name)
    .sort();
}

/** How a pack is named in the console: "file/<name>" for one in the world's folder, bare for a built-in. */
const packId = (name) => (/^file\//.test(name) ? name : `file/${name}`);

/** Is this pack file on? Minecraft records a zip as "file/pack.zip" but a folder as "file/pack", so both spellings
 *  count — otherwise a pack the world has on is shown as off. */
const isPackOn = (saved, file) => saved.enabled.includes(packId(file)) || saved.enabled.includes(packId(file.replace(/\.zip$/i, "")));
const isPackRecorded = (saved, file) => isPackOn(saved, file) || saved.disabled.includes(packId(file)) || saved.disabled.includes(packId(file.replace(/\.zip$/i, "")));

/** `mc-local datapacks [enable|disable <pack>]` — what the world has, and turning one on or off. A pack is recorded
 *  in the world by the running server, so it is always changed there; reading needs no server. */
async function datapacks(dir, action = "list", name) {
  const act = action || "list";
  if (!["list", "enable", "disable"].includes(act)) {
    throw new Error(`Unknown datapacks command: ${act}. Use: mc-local datapacks [list | enable <pack> | disable <pack>]`);
  }
  const saved = savedDataPacks(dir);
  if (!saved) {
    throw new Error(`This world has no datapacks recorded yet: Minecraft writes them when it saves. Start the server once (${hint("[1]", "mc-local start")}), stop it, then come back.`);
  }
  const found = packFiles(dir);
  if (act === "list") {
    const state = (id) => (saved.enabled.includes(id) ? "on" : "off");
    const known = [...new Set([...saved.enabled, ...saved.disabled])];
    console.log(`Datapacks of ${levelName(dir)} — packs live in ${join(worldPath(dir), "datapacks")}:`);
    for (const f of found) console.log(`  ${f.padEnd(34)} ${state(packId(f))}`);
    for (const id of known.filter((x) => x.startsWith("file/")).map((x) => x.slice(5))) {
      if (found.some((f) => f === id || f.replace(/\.zip$/i, "") === id)) continue; // on disk: already listed above
      console.log(`  ${id.padEnd(34)} ${saved.enabled.includes(packId(id)) ? "on" : "off"}   (recorded, but no file in the folder now)`);
    }
    const builtin = known.filter((x) => !x.startsWith("file/"));
    if (builtin.length) console.log(`  built-in: ${builtin.map((x) => `${x} (${state(x)})`).join(", ")}`);
    if (!found.length && !builtin.length) console.log("  none — put a datapack (.zip or a folder with pack.mcmeta) in that folder");
    return;
  }
  // enable / disable: the running server is the only thing that may record a change to the world
  if (!isRunning(dir)) {
    throw new Error(`Start the server first: Minecraft records datapacks in the world when it saves, so it switches them on and off itself. Start it (${hint("[1]", "mc-local start")}), then change the pack; the change is saved with the world.`);
  }
  const known = [...new Set([...saved.enabled, ...saved.disabled])];
  const bare = known.filter((x) => !x.startsWith("file/"));
  const inFolder = found.map((f) => f.replace(/\.zip$/i, ""));
  const asked = String(name ?? "").trim().replace(/\.zip$/i, "");
  const isBuiltin = bare.includes(asked);
  const file = found.find((f) => f === asked || f.replace(/\.zip$/i, "") === asked);
  if (!isBuiltin && !file) {
    const choices = [...inFolder, ...bare];
    throw new Error(`There is no datapack called ${asked} in this world${choices.length ? `. Here: ${choices.join(", ")}` : " (its datapacks folder is empty)"}`);
  }
  const id = isBuiltin ? asked : packId(file);
  if (!PACK_NAME.test(id.split("/").pop())) throw new Error(`'${id}' is not a plain pack name, so it is not sent to the console.`);
  // Quoted: the console takes the pack as one argument even if a future name holds a space.
  await sendCommand(dir, `datapack ${act} "${id}"`);
  console.log(`Datapack ${act === "enable" ? "turned on" : "turned off"}: ${file ?? id}. The server answers in its console, and records it in the world when it saves.`);
}

// ---------------------------------------------------------------- Modrinth (mods and plugins, item 33)

const MODRINTH_API = "https://api.modrinth.com/v2";
/** Which Modrinth loader a server type installs for. Purpur runs Paper plugins; vanilla takes none. */
const MODRINTH_LOADER = { fabric: "fabric", quilt: "quilt", forge: "forge", neoforge: "neoforge", paper: "paper", purpur: "paper" };

/** The folder a server type's content goes in, and what to call it in words. */
const contentFolder = (type) => (["paper", "purpur"].includes(type) ? { folder: "plugins", word: "plugin" } : { folder: "mods", word: "mod" });

/** One Modrinth API call. null when the project is unknown (404); plain words for anything else. Nothing is
 *  invented: a page that is not JSON is reported, never parsed as if it were. */
async function modrinthApi(path) {
  let res;
  try {
    res = await fetchRetry(`${MODRINTH_API}${path}`, { timeoutMs: 30_000 });
  } catch (err) {
    throw new Error(`Modrinth could not be reached (${err.message}). It needs the internet. Nothing was changed; try again when you are back online.`);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Modrinth answered HTTP ${res.status}. Nothing was changed; try again later.`);
  try { return await res.json(); } catch {
    throw new Error("Modrinth answered something that is not JSON — an unusual reply, perhaps a proxy or a broken page in between. Nothing was changed.");
  }
}

/** A Modrinth API call that sends JSON (the hash lookups are POSTs). Same plain-word errors as modrinthApi. */
async function modrinthApiPost(path, body) {
  let res;
  try {
    res = await fetchRetry(`${MODRINTH_API}${path}`, {
      timeoutMs: 30_000,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    });
  } catch (err) {
    throw new Error(`Modrinth could not be reached (${err.message}). It needs the internet. Nothing was changed; try again when you are back online.`);
  }
  if (!res.ok) throw new Error(`Modrinth answered HTTP ${res.status} to a ${path} lookup. Nothing was changed; try again later.`);
  try { return await res.json(); } catch {
    throw new Error("Modrinth answered something that is not JSON — an unusual reply, perhaps a proxy or a broken page in between. Nothing was changed.");
  }
}

/** The sha512 of a file: the check Modrinth's own records use, so a file can be recognised without trusting its name. */
const fileSha512 = (p) => createHash("sha512").update(readFileSync(p)).digest("hex");

/** The Minecraft version to search and install for: the configured one, or the newest for "latest". */
async function modrinthMinecraft(dir, cfg) {
  if (cfg.version && cfg.version !== "latest") return cfg.version;
  const newest = await latestVersion(cfg.type).catch(() => null);
  if (!newest?.version) throw new Error(`Could not work out the newest Minecraft version for ${cfg.type}. Set one first: ${hint("[5] Install", "mc-local install " + cfg.type + " <version>")}`);
  return newest.version;
}

/** The Modrinth setup for this server, or a plain refusal for a server that takes no mods or plugins. */
function modrinthSetup(dir, cfg) {
  const loader = MODRINTH_LOADER[cfg.type];
  if (!loader) {
    throw new Error(`${cfg.type} has no mods or plugins: only fabric, forge, neoforge (mods) and paper, purpur (plugins) take them. Nothing was changed.`);
  }
  const { folder, word } = contentFolder(cfg.type);
  return { loader, folder, word, target: join(dir, folder) };
}

/** A mod's readiness for another Minecraft version, without changing anything: for each file in mods/, is it on
 *  Modrinth, and does that project have a build for `target`? Never throws — a check that cannot run (no network, a
 *  changed API) is reported as `checked: false`, so an update is never blocked by the check itself. */
async function modCompat(dir, cfg, target) {
  const target_ = String(target);
  const { loader, folder, target: folderPath } = modrinthSetup(dir, cfg);
  const files = existsSync(folderPath) ? readdirSync(folderPath).filter((f) => /\.jar$/i.test(f)).sort() : [];
  const out = { checked: false, target: target_, folder, ready: [], waiting: [], unknown: [], files };
  if (!files.length) return out;
  let known;
  try {
    known = await modrinthApiPost("/version_files", { hashes: files.map((f) => fileSha512(join(folderPath, f))), algorithm: "sha512" });
  } catch { return out; } // no network, or not Modrinth's day: the caller keeps its own words
  out.checked = true;
  for (const f of files) {
    const version = known?.[fileSha512(join(folderPath, f))];
    if (!version?.project_id) { out.unknown.push(f); continue; }
    let builds;
    try {
      builds = await modrinthApi(`/project/${encodeURIComponent(version.project_id)}/version?game_versions=${encodeURIComponent(JSON.stringify([target_]))}&loaders=${encodeURIComponent(JSON.stringify([loader]))}`);
    } catch { out.checked = false; return out; }
    const name = version.name ?? f;
    if (Array.isArray(builds) && builds.length) out.ready.push({ file: f, name, newest: builds[0].version_number ?? "" });
    else out.waiting.push({ file: f, name });
  }
  return out;
}

/** `mc-local modrinth compat [version]` — a preview of what an update would do to the mods, changing nothing. */
async function modrinthCompat(dir, versionArg) {
  const cfg = loadConfig(dir);
  const { folder } = modrinthSetup(dir, cfg);
  const target = versionArg && versionArg !== "latest" ? versionArg : await modrinthMinecraft(dir, cfg);
  const r = await modCompat(dir, cfg, target);
  if (!r.files.length) return console.log(`No .jar files in ${folder}/ — nothing to check.`);
  if (!r.checked) throw new Error(`Could not ask Modrinth about the files in ${folder}/ just now. Nothing was changed; try again when the connection is back.`);
  console.log(`${folder}/ against Minecraft ${target}:`);
  for (const x of r.ready) console.log(`  ${x.file.padEnd(32)} ${green("ready")}${x.newest ? dim(` — ${x.newest}`) : ""}`);
  for (const x of r.waiting) console.log(`  ${x.file.padEnd(32)} ${red("not yet")} — ${x.name} has no build for ${target} on ${cfg.type}`);
  for (const f of r.unknown) console.log(`  ${f.padEnd(32)} ${dim("not on Modrinth — cannot be checked")}`);
  if (!r.waiting.length) console.log(green(`Every mod on Modrinth has a build for ${target}.`));
  else console.log(`\n${r.waiting.length} mod(s) have no build for ${target} yet: an update to it would stop the server from starting until they catch up. You can wait, or update anyway and they are moved aside.`);
}

/** `mc-local modrinth outdated` — which installed files have a newer version on Modrinth, judged by each file's own
 *  sha512 against Modrinth's records (a name proves nothing). Read-only, so it is safe while the server runs;
 *  `--update` installs the newer ones, and that needs the server stopped. */
async function modrinthOutdated(dir, flags = {}) {
  const cfg = loadConfig(dir);
  const { loader, folder, target } = modrinthSetup(dir, cfg);
  const minecraft = await modrinthMinecraft(dir, cfg);
  const files = existsSync(target) ? readdirSync(target).filter((f) => /\.jar$/i.test(f)).sort() : [];
  if (!files.length) return console.log(`No .jar files in ${folder}/ — nothing to check. Add one: mc-local modrinth install <slug>`);
  const hashes = new Map(files.map((f) => [f, fileSha512(join(target, f))]));
  // Which project+version each file is. Modrinth simply leaves out a hash it does not know.
  const known = await modrinthApiPost("/version_files", { hashes: [...hashes.values()], algorithm: "sha512" });
  const unknown = files.filter((f) => !known?.[hashes.get(f)]);
  const knownFiles = files.filter((f) => known?.[hashes.get(f)]);
  if (!knownFiles.length) {
    console.log(`None of the ${files.length} file(s) in ${folder}/ are on Modrinth (${files.join(", ")}), so there is nothing to compare. Nothing was changed.`);
    return;
  }
  // The newest version of each project for this server's loader and Minecraft.
  const newest = await modrinthApiPost("/version_files/update", {
    hashes: knownFiles.map((f) => hashes.get(f)), algorithm: "sha512",
    loaders: [loader], game_versions: [minecraft],
  });
  const rows = knownFiles.map((f) => {
    const current = known[hashes.get(f)];
    const next = newest?.[hashes.get(f)] ?? null;
    const name = current.files?.find((x) => x.primary)?.filename ?? current.version_number ?? "?";
    return { file: f, current, next, name, update: next && next.id !== current.id };
  });
  const todo = rows.filter((r) => r.update);
  console.log(`${folder}/ — checked against Modrinth for ${loader} on Minecraft ${minecraft}:`);
  for (const r of rows) {
    console.log(r.update
      ? `  ${r.file.padEnd(32)} ${r.current.version_number} → ${green(String(r.next.version_number))}  (update available)`
      : `  ${r.file.padEnd(32)} ${r.current.version_number}  ${dim("up to date")}`);
  }
  for (const f of unknown) console.log(`  ${f.padEnd(32)} ${dim("not on Modrinth — left alone (added by hand, or from another site)")}`);
  if (!todo.length) return console.log(green("Everything from Modrinth is up to date. Nothing was changed."));
  if (!flags.update) return console.log(`\n${todo.length} update(s) available. Install them: ${hint("[M] then [U]", "mc-local modrinth outdated --update")}`);
  if (isRunning(dir)) throw new Error(`Stop the server first (${hint("[2]", "mc-local stop")}): the files are loaded when it starts, and on Windows they are locked while it runs.`);
  for (const r of todo) {
    // Reuse the install path, so the sha512 check, the dependency install and the .disabled handling stay in one place.
    const slug = r.current.project_id;
    console.log(`Updating ${r.file} → ${r.next.version_number}…`);
    await modrinthInstall(dir, [slug]);
  }
  console.log(green(`Updated ${todo.length} file(s). Start the server (${hint("[1]", "mc-local start")}) to load them.`));
}

/** `mc-local modrinth search <words>` — what Modrinth has for this server's Minecraft and loader. */
async function modrinthSearch(dir, query, flags = {}) {
  const cfg = loadConfig(dir);
  const { loader, word } = modrinthSetup(dir, cfg);
  const minecraft = await modrinthMinecraft(dir, cfg);
  const q = String(query ?? "").trim();
  if (!q) throw new Error("What should be searched for? mc-local modrinth search <words>");
  const found = await modrinthApi(`/search?query=${encodeURIComponent(q)}&limit=15&facets=${encodeURIComponent(JSON.stringify([[`categories:${loader}`], [`versions:${minecraft}`]]))}`);
  const hits = Array.isArray(found?.hits) ? found.hits : [];
  console.log(`Modrinth: ${word}s for ${loader} on Minecraft ${minecraft} matching "${q}" (${found?.total_hits ?? hits.length} found):`);
  if (!hits.length) return console.log(`  nothing found. Try other words, or see whether it exists for ${minecraft} yet.`);
  for (const h of hits) console.log(`  ${String(h.slug).padEnd(28)} ${h.title}  ${dim(`${h.downloads?.toLocaleString?.("en-US") ?? "?"} downloads`)}`);
  console.log(dim(`  Install one: mc-local modrinth install <slug>`));
}

/** Installs one project, then its required dependencies (never optional ones), each checked with its own sha512. */
async function modrinthInstall(dir, slugs, flags = {}) {
  const cfg = loadConfig(dir);
  const { loader, folder, word, target } = modrinthSetup(dir, cfg);
  if (isRunning(dir)) throw new Error(`Stop the server first (${hint("[2]", "mc-local stop")}): it loads ${word}s when it starts, and on Windows the files are locked while it runs.`);
  const minecraft = await modrinthMinecraft(dir, cfg);
  const asked = slugs.map((x) => String(x).trim()).filter(Boolean);
  if (!asked.length) throw new Error(`Which ${word}? mc-local modrinth install <slug> [<slug> …]  (find one: mc-local modrinth search <words>)`);
  mkdirSync(target, { recursive: true });
  const done = new Set();
  const installOne = async (slugOrId, why = null, depth = 0) => {
    if (depth > 5) throw new Error(`Dependencies nest more than 5 deep from ${slugOrId}; nothing more was installed.`);
    if (done.has(slugOrId)) return;
    done.add(slugOrId);
    const project = await modrinthApi(`/project/${encodeURIComponent(slugOrId)}`);
    if (!project) throw new Error(`There is no Modrinth project called ${slugOrId}.${why ? ` (it is a required dependency of ${why})` : ""} Nothing was changed.`);
    const name = project.title ?? project.slug;
    // A client-only mod does not crash a server here and there: it stops it from starting at all.
    if (project.server_side === "unsupported") {
      throw new Error(`${name} is a client-only ${word} (Modrinth says it does not work on a server). Installing it would stop your server from starting, so it was not installed.`);
    }
    const versions = await modrinthApi(`/project/${encodeURIComponent(project.id ?? slugOrId)}/version?game_versions=${encodeURIComponent(JSON.stringify([minecraft]))}&loaders=${encodeURIComponent(JSON.stringify([loader]))}`);
    if (!Array.isArray(versions) || !versions.length) {
      throw new Error(`${name} has no version for Minecraft ${minecraft} on ${loader}. Nothing was installed. (Its page may still have one for another loader or an older Minecraft.)`);
    }
    const v = versions[0]; // Modrinth lists newest first
    const file = (v.files ?? []).find((f) => f.primary) ?? (v.files ?? [])[0];
    if (!file?.url || !file.hashes?.sha512) {
      throw new Error(`${name} ${v.version_number ?? ""} has no download with a sha512 to check. mc-local only installs files it can verify, so nothing was installed.`);
    }
    const dest = join(target, file.filename);
    if (/[\\/]/.test(file.filename) || file.filename.startsWith(".")) {
      throw new Error(`${name}'s file name "${file.filename}" is not a plain file name, so it was not saved.`);
    }
    // The same file already there and matching: nothing to do.
    if (existsSync(dest) && createHash("sha512").update(readFileSync(dest)).digest("hex") === file.hashes.sha512.toLowerCase()) {
      console.log(`${name} ${v.version_number ?? ""} is already installed (${file.filename}); nothing downloaded.`);
    } else {
      // Two versions of one mod in the folder is what stops a modded server. Which files belong to this project is
      // asked of Modrinth (its whole version list), never guessed from a name: each old one is kept aside as
      // <name>.disabled — which loaders skip — and never deleted.
      const history = await modrinthApi(`/project/${encodeURIComponent(project.id ?? slugOrId)}/version`);
      const mine = new Set((Array.isArray(history) ? history : []).flatMap((x) => (x.files ?? []).map((f) => f.filename)));
      for (const other of mine) {
        if (other === file.filename || !existsSync(join(target, other))) continue;
        renameSync(join(target, other), join(target, `${other}.disabled`));
        console.log(`Replaced ${other}: it is kept aside as ${other}.disabled (loaders skip it), and ${file.filename} goes in its place.`);
      }
      needSpace(dir, file.size ?? 0, `${word} download`);
      console.log(`Downloading ${name} ${v.version_number ?? ""} (${((file.size ?? 0) / 1048576).toFixed(1)} MB)…`);
      try {
        await download(file.url, dest, { sha512: file.hashes.sha512, jar: true }, `${name} ${file.filename}`);
      } catch (err) {
        throw new Error(`${name}: ${err.message} Nothing was installed for it.`);
      }
      console.log(green(`Installed ${file.filename} in ${folder}/`));
    }
    // Required dependencies, each in turn. Optional ones are the player's choice, so they are only mentioned.
    for (const dep of v.dependencies ?? []) {
      if (dep.dependency_type !== "required" || !dep.project_id) continue;
      const before = done.size;
      await installOne(dep.project_id, name, depth + 1);
      if (done.size > before) console.log(dim(`  (${name} needs it)`));
    }
    for (const dep of (v.dependencies ?? []).filter((d) => d.dependency_type === "optional" && d.project_id)) {
      console.log(dim(`  Optional for ${name}: ${dep.project_id} (not installed; add it yourself if you want it)`));
    }
  };
  for (const slug of asked) await installOne(slug);
  console.log(`Done. Start the server (${hint("[1]", "mc-local start")}) to load ${folder}/.`);
}

/** ops.json as Minecraft keeps it: the operator level lives in that file, not in a command (vanilla `/op` always
 *  sets 4), which is why changing a level means writing the file — only while the server is stopped, since a running
 *  server owns it and writes it back on its own schedule. */
function readOps(dir) {
  const p = join(dir, "ops.json");
  if (!existsSync(p)) return [];
  let list;
  try { list = JSON.parse(readFileSync(p, "utf-8")); } catch {
    throw new Error(`ops.json can't be read (it is damaged). Minecraft also refuses to start with a broken one, so fix or remove it: ${p}`);
  }
  if (!Array.isArray(list)) throw new Error(`ops.json does not hold a list of operators (damaged). Fix or remove it: ${p}`);
  return list;
}

/** `mc-local ops [list]` / `mc-local ops set <name> <level>` — who is an operator, and their level 1-4. */
function ops(dir, action = "list", name, level) {
  const list = readOps(dir);
  const act = action || "list";
  if (act !== "set") {
    if (act !== "list") throw new Error(`Unknown ops command: ${act}. Use: mc-local ops [list | set <name> <level 1-4>]`);
    if (!list.length) return console.log(`No operators in ${dir}. Make one while the server runs (${hint("[P] Players", "mc-local command op <name>")}), then set a level here.`);
    console.log(`Operators of ${dir} — the level is 1 (can bypass spawn protection) to 4 (full, that is what /op sets):`);
    for (const o of list) console.log(`  ${String(o.name).padEnd(20)} ${o.level ?? 4}`);
    return;
  }
  if (isRunning(dir)) {
    throw new Error(`Stop the server first (${hint("[2]", "mc-local stop")}): an operator level is stored in ops.json, and a running server writes that file itself, so a change now would be lost.`);
  }
  if (!PLAYER_NAME.test(String(name ?? ""))) throw new Error(`'${name}' is not a Minecraft player name (3-16 letters, numbers or _)`);
  const lvl = String(level ?? "").trim();
  if (!/^[1-4]$/.test(lvl)) throw new Error(`The level must be 1, 2, 3 or 4 (not '${lvl}'). 1 = can bypass spawn protection, 4 = full operator rights (what /op gives).`);
  const entry = list.find((o) => o?.name === name);
  if (!entry) {
    throw new Error(`${name} is not an operator here. Make them one while the server runs (${hint("[P] Players → op", "mc-local command op " + name)}), stop it, then set the level — mc-local never invents a UUID or adds an operator offline.`);
  }
  entry.level = Number(lvl);
  const p = join(dir, "ops.json");
  const tmp = `${p}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(list, null, 2)); // written to a temp file and renamed: never a half-written ops.json
  renameSync(tmp, p);
  console.log(`Operator level of ${name} set to ${lvl}. It applies the next time the server starts.`);
}

/** A PNG's size from its own header (the IHDR chunk, always first): the signature, then the width and height as
 *  big-endian 32-bit numbers. null when the file is not a PNG or is too short to say — never a guess. */
function pngSize(bytes) {
  const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(SIG)) return null;
  if (bytes.subarray(12, 16).toString("latin1") !== "IHDR") return null; // the first chunk must be IHDR
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** `mc-local icon <file.png>` — the picture players see beside the server name. Minecraft wants exactly 64×64. */
function icon(dir, file) {
  if (!file) throw new Error("Which picture? Give a PNG: mc-local icon <file.png> (it must be 64×64 pixels)");
  const from = resolve(dir, file);
  const st = statSync(from, { throwIfNoEntry: false });
  if (!st) throw new Error(`${from} not found`);
  if (st.isDirectory()) throw new Error(`${from} is a folder, not a PNG file: give the picture itself. Nothing was changed.`);
  const bytes = readFileSync(from);
  const size = pngSize(bytes);
  if (!size) throw new Error(`${basename(from)} is not a PNG (its first bytes are not a PNG header), or it is too short to read. Minecraft needs a 64×64 PNG.`);
  if (size.width !== 64 || size.height !== 64) {
    throw new Error(`${basename(from)} is ${size.width}×${size.height} pixels; Minecraft needs exactly 64×64. Resize it (any image editor, or an online resizer) and try again.`);
  }
  // A running server has the icon open, and would keep showing the old one until it restarts.
  if (isRunning(dir)) throw new Error(`Stop the server first (${hint("[2]", "mc-local stop")}): it reads server-icon.png when it starts, so a new picture is shown only after a restart.`);
  const dest = join(dir, "server-icon.png");
  // Something else already sits where the icon goes: say what and why, never a bare EISDIR/EPERM from Node.
  const there = statSync(dest, { throwIfNoEntry: false });
  if (there?.isDirectory()) throw new Error(`${dest} is a folder, so the icon cannot go there. Move or delete that folder, then try again (nothing was changed).`);
  try {
    copyFileSync(from, dest);
  } catch (err) {
    throw new Error(`Could not write ${dest} (${err.code === "EACCES" || err.code === "EPERM" ? "no permission to write in that folder" : err.message}). Nothing was changed.`);
  }
  console.log(`Server icon set from ${basename(from)} (64×64). Players see it beside the server name once the server starts.`);
}

/** Rejects names that could escape the target folder or touch anything but a world folder. A world folder is
 *  any safe top-level name (level-name may be anything); restore() also requires a level.dat inside it. */
function safeWorldPath(name) {
  if (name.includes("\\") || name.includes("\0") || /^[a-z]:/i.test(name) || name.startsWith("/")) return null;
  const parts = name.split("/").filter((x) => x !== "");
  if (!parts.length || parts.some((x) => x === "." || x === "..")) return null;
  return WORLD_NAME.test(parts[0]) ? parts : null;
}

function listBackups(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^backup-.*\.zip$/.test(f))
    .map((f) => ({ name: f, path: join(dir, f), ...statSync(join(dir, f)) }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** The world format version in a level.dat (gzipped NBT): the Int tag "DataVersion" (26.3 = 5023). null when
 *  it can't be read: an old world without one, or not a level.dat. */
function levelDataVersion(gz) {
  let nbt;
  try { nbt = zlib.gunzipSync(gz); } catch { return null; }
  const tag = Buffer.from([3, 0, 11, ...Buffer.from("DataVersion")]); // TAG_Int, name length 11, name
  const at = nbt.indexOf(tag);
  return at >= 0 && at + tag.length + 4 <= nbt.length ? nbt.readInt32BE(at + tag.length) : null;
}

async function restore(dir, file, flags = {}) {
  if (isRunning(dir)) throw new Error("Stop the server first (mc-local stop) — it has the world open.");
  const archive = file ? archiveFile(dir, file) : listBackups(dir)[0]?.path;
  if (!archive) throw new Error("No backup-*.zip in this folder. Make one with 'mc-local backup', or pass the zip's path.");
  removeLeftovers(dir, /^\.restore-/, 60 * 60_000);
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  // Names that are free right now: two restores in the same second must not collide (seen in the x100 stress).
  const free = (name) => { let n = name; for (let i = 2; existsSync(join(dir, n)); i++) n = `${name}-${i}`; return n; };
  const staging = join(dir, free(`.restore-${ts}`));
  const fd = openSync(archive, "r");
  const restored = new Set();
  let backupVersion = null;
  try {
    const { entries, read } = readZipIndex(fd);
    needSpace(dir, entries.reduce((sum, e) => sum + e.size, 0), "restore"); // the backup is unpacked beside the world
    // Every entry must sit in a world folder, and every world folder in the archive must hold a level.dat: that is
    // what tells a world apart from mods/, plugins/ or anything else a crafted zip could aim at.
    const tops = new Map();
    for (const e of entries) {
      const parts = safeWorldPath(e.name);
      if (!parts) throw new Error(`refusing '${e.name}': backups may only contain world folders (letters, digits, - or _)`);
      if (!tops.has(parts[0])) tops.set(parts[0], new Set());
      tops.get(parts[0]).add(parts.slice(1).join("/"));
    }
    for (const [top, files] of tops) {
      // A world folder that lost its level.dat can still be backed up and restored — that was the point of allowing
      // the classic names. But a level.dat that is missing from the ARCHIVE while the world ON DISK has one means
      // the archive is damaged: a corrupted entry name (e.g. "kevel.dat") is enough to produce exactly that, and
      // restoring it would replace a working world with an unplayable one while saying it worked.
      const onDiskHasLevel = existsSync(join(dir, top, "level.dat"));
      if (!files.has("level.dat") && (onDiskHasLevel || !WORLDS.includes(top))) {
        throw new Error(onDiskHasLevel
          ? `refusing '${top}/': the backup holds no ${top}/level.dat, so it is damaged (a corrupted file name can do this). Nothing was changed.`
          : `refusing '${top}/': it holds no level.dat, so it is not a world folder`);
      }
    }
    for (const e of entries) {
      const parts = safeWorldPath(e.name);
      if (!parts) throw new Error(`refusing '${e.name}': backups may only contain world folders`);
      const isDir = e.name.endsWith("/");
      // A bare "world" file would be swapped in where the world folder belongs.
      if (parts.length === 1 && !isDir) throw new Error(`refusing '${e.name}': it is a file, but ${parts[0]} must be a folder`);
      restored.add(parts[0]);
      const target = join(staging, ...parts);
      if (isDir) { mkdirSync(target, { recursive: true }); continue; }
      const data = readZipEntry(e, read);
      if (e.name === `${levelName(dir)}/level.dat`) backupVersion = levelDataVersion(data);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
    }
    if (!restored.size) throw new Error("the backup has no world folders");
    // A world saved by a newer Minecraft than the one this world is on can't be opened by it, or is damaged
    // when it tries. Going the other way (an older backup) is normal: Minecraft upgrades it on start.
    const current = existsSync(join(dir, levelName(dir), "level.dat")) ? levelDataVersion(readFileSync(join(dir, levelName(dir), "level.dat"))) : null;
    if (!flags.force && backupVersion !== null && current !== null && backupVersion > current) {
      throw new Error(`the backup was saved by a newer Minecraft (world format ${backupVersion}) than this world (${current}), ` +
        `and an older server can't open it safely. Update the server first (${hint("[U] Update", "mc-local update")}), ` +
        `or restore it anyway with: mc-local restore ${basename(archive)} --force`);
    }
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    // A damaged index makes the reads above land outside the file: Node then says "offset is out of range" or
    // "outside buffer bounds", which tells nobody what is wrong. (Disk errors keep their own message.)
    const why = err instanceof RangeError ? "the backup is damaged (its index points outside the file)"
      : err.code === "ENOSPC" ? "the disk filled up while unpacking it. Free some space, then try again"
      : err.message.replace(/\.$/, "");
    throw new Error(`Can't restore ${basename(archive)}: ${why}. Nothing was changed.`);
  } finally {
    closeSync(fd);
  }
  // Everything unpacked and checked: now swap folders. Renames can't run out of disk space, but on Windows
  // one can fail when another program has a world folder open: then undo the ones already done.
  const kept = [];
  const done = []; // undo steps, newest last
  try {
    for (const w of restored) {
      if (existsSync(join(dir, w))) {
        const aside = free(`${w}.before-restore-${ts}`);
        renameSync(join(dir, w), join(dir, aside));
        done.push([join(dir, aside), join(dir, w)]);
        kept.push(aside);
      }
      renameSync(join(staging, w), join(dir, w));
      done.push([join(dir, w), join(staging, w)]);
    }
  } catch (err) {
    // Undo newest first. An undo can fail too (the same program still holds the folder): then the user must be
    // told where their world is. It used to be skipped in silence and the message still said "Nothing was changed".
    const stuck = [];
    for (const [from, to] of done.reverse()) {
      try { renameSync(from, to); } catch { if (!from.startsWith(staging)) stuck.push([basename(from), basename(to)]); }
    }
    rmSync(staging, { recursive: true, force: true });
    const why = err.code === "EPERM" || err.code === "EBUSY" ? "a world folder is open in another program (close it and try again)" : err.message;
    const kept = stuck.filter(([from]) => from.includes(".before-restore-"));
    if (!kept.length) throw new Error(`Can't restore ${basename(archive)}: ${why}. Nothing was changed.`);
    throw new Error(`Can't restore ${basename(archive)}: ${why}. It could not be fully undone either, but nothing was lost: ` +
      kept.map(([from, to]) => `your ${to} is kept as ${from}`).join(", ") +
      `. Close the program holding it, then rename ${kept.length > 1 ? "them" : "it"} back (or run restore again).`);
  }
  rmSync(staging, { recursive: true, force: true });
  console.log(`Restored ${[...restored].join(", ")} from ${basename(archive)}.`);
  if (kept.length) console.log(`The previous worlds were kept as ${kept.join(", ")} — delete them once you're happy.`);
}

// ---------------------------------------------------------------- several servers (item 44)

/** Server folders under `root`: a folder holding mc-local.json is a server. Sorted, so the list is stable. */
function serverDirs(root) {
  let names = [];
  try { names = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  return names
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && existsSync(join(root, e.name, "mc-local.json")))
    .map((e) => e.name)
    .sort();
}

/** Is this a launcher root — a folder of servers rather than a server itself? True only when it has no
 *  mc-local.json of its own AND at least one folder inside that does. A server folder never counts, so the
 *  launchers (which pass --dir <root>/server) behave exactly as before. */
const isLauncherRoot = (dir) => !existsSync(join(dir, "mc-local.json")) && serverDirs(dir).length > 0;

/** The `servers` command: what is in this folder, in plain words. */
function servers(root) {
  const names = serverDirs(root);
  if (!names.length) {
    if (existsSync(join(root, "mc-local.json"))) {
      const cfg = loadConfigForMenu(root).cfg;
      return console.log(`This folder is a server: ${typeLabel(cfg)}, port ${cfg.port}, ${isRunning(root) ? "running" : "stopped"} (${root}).`);
    }
    return console.log(`No servers here (${root}). A server is a folder holding mc-local.json. Make one: mc-local menu --dir ${root}`);
  }
  console.log(`${names.length} server${names.length === 1 ? "" : "s"} in ${root}:`);
  for (const name of names) {
    const dir = join(root, name);
    const { cfg, broken } = loadConfigForMenu(dir);
    const state = broken ? "settings damaged" : isRunning(dir) ? `running (pid ${readPid(dir)})` : "stopped";
    console.log(`  ${name.padEnd(20)} ${typeLabel(cfg).padEnd(24)} port ${String(cfg.port).padEnd(6)} ${state}`);
  }
  console.log(dim(`  Open one: mc-local menu --dir ${join(root, names[0])}   (or: mc-local menu --dir ${root} to pick)`));
}

// ---------------------------------------------------------------- interactive menu

const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (COLOR ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const amber = paint("1;38;5;214");
const green = paint("32");
const red = paint("31");
const dim = paint("2");

/** Line input that can be paused so a child process (the server console) gets the keyboard. */
function lineInput() {
  const lines = [];
  let buf = "";
  let ended = false;
  let waiting = null;
  const flush = () => {
    if (!waiting || (!lines.length && !ended)) return;
    const w = waiting;
    waiting = null;
    w(lines.length ? lines.shift() : null);
  };
  process.stdin.setEncoding("utf8");
  const onData = (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) lines.push(buf.slice(0, i).replace(/\r$/, ""));
    flush();
  };
  const onEnd = () => { ended = true; flush(); };
  process.stdin.on("data", onData);
  process.stdin.on("end", onEnd);
  return {
    ask(q) {
      process.stdout.write(q);
      process.stdin.resume();
      return new Promise((r) => { waiting = r; flush(); });
    },
    pause: () => process.stdin.pause(),
    /** Hands the keyboard over for good: its listeners go, so the next reader sees only what is typed next. */
    close() {
      process.stdin.removeListener("data", onData);
      process.stdin.removeListener("end", onEnd);
      process.stdin.pause();
    },
  };
}

/** The menu's words, in English. */
const MENU_TEXT = {
  en: {
    pressEnter: "\n  Press Enter to return to the menu… ",
    javaAuto: (n) => `\n  Installing Java ${n} for this server automatically (one time, ~60 MB)…`,
    javaAsk: (n) => `\n  Download Java ${n} into this folder now (~60 MB)? [Y/n] `,
    noServer: "\n  No server installed yet — choose [5] first.",
    noServerShort: "  No server installed yet — choose [5] first.",
    consoleHint: "\n  Server console — type 'stop' to save and return to the menu.\n",
    consoleHintNoMenu: "\n  Server console — type server commands here; 'stop' saves the world and shuts it down.\n",
    welcome: "\n  Welcome! There's no Minecraft server in this folder yet.",
    setupAsk: "  Set up the newest Minecraft server and its Java now?\n" +
      "    Enter = the official Minecraft server (the server.jar from minecraft.net/download/server)\n" +
      "    P     = Paper (faster, runs plugins)      N = not now\n  [Enter/P/N] ",
    shareAskFirst: "\n  Let friends anywhere join over the internet (free tunnel, bore.pub — no router setup)? [Y/n] ",
    serverNameAsk: (cur) => `\n  Server name players see in their server list [${cur}]: `,
    shareNote1: "  Anyone with the address can try to join. Online mode keeps out cracked accounts; for friends only,",
    shareNote2: "  start the server and type: whitelist on   then   whitelist add <name>",
    shareNote3: "  Press [1] to start. The address to give your friends then shows in a box, and on this menu as \"Friends:\".",
    title: "MINECRAFT SERVER",
    folder: "Folder :", status: "Status :", server: "Server :", java: "Java   :", join: "Join   :", friends: "Friends:",
    running: (pid) => `● RUNNING (pid ${pid})`, stopped: "○ stopped",
    notInstalled: "not installed — choose [5]", ram: "RAM", port: "Port",
    needsJava: (n) => `  ✗ needs Java ${n} — choose [8]`,
    live: "Live   :",
    livePlayers: (on, max) => `players ${on}/${max}`,
    liveRam: (mb) => `RAM used ${mb} MB`,
    liveTps: (v) => `TPS ${v}`,
    liveUptime: (u) => `up ${u}`,
    lan: (a) => `   same Wi-Fi/LAN: ${a}`,
    anywhere: "   anywhere in the world (Multiplayer → Add Server)",
    anywherePing: (ms) => `   anywhere in the world (answered a live ping, ${ms} ms)`,
    friendsDown: "           friends anywhere: the tunnel address did not answer a ping (is mc-tunnel running?)",
    tunnelWait: "           friends anywhere: tunnel connecting…",
    shareOff: "           friends anywhere: turn on sharing in [7] Settings",
    settingsBroken: "Settings: ✗",
    brokenFix: "           Fix it in [7] Settings, or [R] to reset all settings to the defaults.",
    m1: "Start server", m2: "Stop server", m3: "Restart server", m4: "Send a command",
    m5: "Install / change version", m6: "Back up / restore", m7: "Settings (RAM, port, backups, sharing, restarts)",
    m8: "Get Java automatically", m9: "Open server folder", mP: "Players (whitelist, operators)",
    mU: "Update to the newest Minecraft (backs up first)", m0: "Exit",
    mR: "Repair the settings (what can be read is kept; the old file too)",
    mB: "Back to the server list",
    pickTitle: "CHOOSE A SERVER",
    pickNew: "Make a new server here", pickName: "  Name for the new server (letters, digits, - or _): ",
    pickBadName: (n) => `  '${n}' can't be a server name: use 1-32 letters, digits, - or _`,
    pickTaken: (n) => `  There is already a server called ${n} here.`,
    pickMade: (n) => `  Made ${n}.`,
    eula: "  Running a server means you accept the Minecraft EULA: https://aka.ms/MinecraftEULA",
    eulaAsk1: "Before the first start you must agree to Mojang's Minecraft EULA (the rules for running a server):",
    eulaAsk2: "  Have you read it, and do you agree? [y/N]: ",
    eulaNo: "  Not started: the server can't run until you agree to the EULA. Choose [1] again when you are ready.",
    choose: "Choose",
    invalid: "  Not a valid choice.",
    resetDone: (f) => `  Settings repaired. The old file is kept as ${f}.`,
    resetKept: (what) => `  Kept from it: ${what}. Everything else is back to its default.`,
    resetHint: "  Nothing in it that differs from the defaults could be read: set RAM, port and sharing again in [7] if you had changed them.",
    already: "  Already running — use [4] to send commands or [2] to stop.",
    notRunning: "  Server is not running.",
    cmdAsk: "  Command (e.g. op Steve, whitelist add Alex, say hi): ",
    stopFirst: "  Stop the server first ([2]).",
    typeNote: { paper: "  (recommended: fast, supports plugins)", fabric: "  (mods)", forge: "  (mods — Forge)", neoforge: "  (mods — NeoForge)" },
    typeAsk: "\n  Server type [1]: ",
    fabricApiAsk: "  Most Fabric mods need Fabric API. Add it to mods/ now? [Y/n] ",
    typeBad: (n, names) => `  Not a valid choice — type 1-${n} or a name (${names}).`,
    verAsk: "  Minecraft version (Enter = the newest, or e.g. 1.21.11): ",
    backupNow: "Make a backup now", safeRunning: "  (safe while running)", restore: "Restore",
    backupVerify: "Check the newest backup (nothing is restored)",
    chooseOne: "\n  Choose [1]: ",
    replaceAsk: (n) => `  Replace the current worlds with ${n}? (they are kept aside) [y/N] `,
    ramAsk: (cur, has) => `  RAM in MB [${cur}] (this computer has ${has} MB; 2048–4096 is typical): `,
    portAsk: (cur) => `  Port [${cur}]: `,
    everyAsk: (cur) => `  Automatic backup every N minutes, 0 = off [${cur}]: `,
    keepAsk: (cur) => `  Keep how many automatic backups [${cur}]: `,
    shareAsk: (yn) => `  Let friends anywhere join over the internet (free tunnel, bore.pub)? [${yn}]: `,
    restartApply: "  Restart the server ([3]) to apply.",
    shareUnchanged: "  Sharing not changed — answer y or n.",
    restartAsk: (yn) => `  Restart the server by itself after a crash? [${yn}]: `,
    restartUnchanged: "  Restart after a crash not changed — answer y or n.",
    moreAsk: "  More settings (start time limit, freeze watch, daily restart)? [y/N]: ",
    timeoutAsk: (cur) => `  Stop a server that never finishes starting after N minutes, 0 = no limit [${cur}]: `,
    watchAsk: (yn) => `  Restart a server that stops answering (frozen)? [${yn}]: `,
    watchUnchanged: "  Freeze watch not changed — answer y or n.",
    dailyAsk: (cur) => `  Restart every day at HH:MM (24-hour), off = never [${cur || "off"}]: `,
    dailyAt: (at) => `  Restarts every day at ${at}`,
    updateRunning: "\n  The server is running. Update it:",
    updateEmpty: "Update when nobody is playing (players are told in chat; it saves, backs up, updates and starts again)",
    updateStopNow: "Stop it now and update (players are disconnected)",
    updateWaiting: (v) => `\n  An update to ${v} waits until nobody is playing.`,
    updateCancelAsk: "  Cancel the waiting update? [y/N]: ",
    updateWaitHeader: (v) => `  Update to ${v} waits until nobody is playing ([U] to cancel)`,
    javaVerAsk: (n) => `  Java version [${n}]: `,
    updateAsk: (t, v) => `  Update ${t} ${v} to the newest version? The worlds are backed up first. [Y/n] `,
    updateModsAsk: (t, v, n) => `  Update ${t} ${v} to the newest version? Your ${n} mod(s) are made for ${v}: if Minecraft changes, they are moved to\n  mods-before-${v}/ and you put new versions in mods/. The worlds are backed up first. [y/N] `,
    updateModsWaiting: (list, v) => `  No build for ${v} yet: ${list} — updating now would leave the server unable to start until they catch up. Waiting is the safe choice.`,
    updateModsReady: (list, v) => `  Already have a build for ${v}: ${list} — install those first if you update ([M] then [U]).`,
    wl: "  Whitelist :", allowed: "  Allowed   :", ops: "  Operators :", nobody: "nobody yet",
    banned: "  Banned    :", bannedIps: "  Banned IPs:",
    wlOn: "on", wlOff: "off", wlOnNote: " — only the players below can join", wlOffNote: " — anyone with the address can try to join",
    p1: "Allow a player (whitelist add)", p2: "Remove a player from the whitelist",
    p3: (on) => `Turn the whitelist ${on ? "off" : "on"}`, p4: "Make a player an operator (op)",
    p5: "Remove an operator (deop)", back: "Enter = back", choosePlain: "\n  Choose: ",
    p6: "Ban a player", p7: "Pardon a player (unban)", p8: "Ban an IP address", p9: "Pardon an IP address",
    ipAsk: "  IP address (e.g. 192.168.1.20): ",
    opLevelAsk: "  Operator level 1-4 (Enter = 4, what /op gives): ",
    opLevelLater: (n, lvl) => `  ${n} is now a level-4 operator. The running server owns ops.json, so for level ${lvl}: stop it ([2]), then run  mc-local ops set ${n} ${lvl}`,
    opLevelBad: (n, lvl) => `  '${lvl}' is not a level from 1 to 4, so ${n} keeps level 4.`,
    ipBad: (n) => `  '${n}' is not an IP address, so nothing was sent.`,
    wlTurned: (on) => `  Whitelist turned ${on ? "on" : "off"}. It applies when the server starts.`,
    addSelf: "  Add your own name too ([1]), or you can't join either.",
    startFirstPlayers: "  Start the server first ([1]) — Minecraft checks the player's account when you add them.",
    nameAsk: "  Player name: ",
    nameBad: (n) => `  '${n}' is not a Minecraft player name (3-16 letters, numbers or _).`,
    folderAt: (d) => `  Folder: ${d}`,
    mM: "Mods (turn on/off, remove)",
    mX: "Plugins (turn on/off, remove)",
    modsIn: (ty, v, d, kind = "mods") => `  ${kind === "plugins" ? "Plugins" : "Mods"} in ${d} — they must be ${ty} ${kind} for Minecraft ${v}:`,
    modsNone: "  No mods yet. Put mod files (.jar) in that folder ([9] opens the server folder), then restart.",
    pluginsNone: "  No plugins yet. Put plugin files (.jar) in that folder ([9] opens the server folder), then restart.",
    modOn: "on", modOff: "off",
    modsStopFirst: "  Stop the server first ([2]) to change mods — they are loaded when it starts.",
    modPick: "\n  Mod number, [A] to add one, [U] for updates (Enter = back): ",
    modsAdd: "Add a mod from Modrinth (search, then install)",
    modsOutdated: "Check for updates on Modrinth",
    modsUpdateAsk: "\n  Install the newer versions now? The old files are kept aside as .disabled. [y/N] ",
    modsSearchAsk: "  Search Modrinth for: ",
    modsSlugAsk: "  Install which one? Type its slug from the list (Enter = none): ",
    modTurnOff: "Turn it off", modTurnOn: "Turn it on", modRemove: "Remove it",
    modRemoveAsk: (n) => `  Delete ${n}? (to keep the file, turn it off instead) [y/N] `,
    mG: "Game settings (name, difficulty, players, view distance)",
    gsTitle: "GAME SETTINGS",
    gs: {
      motd: "Server name", difficulty: "Difficulty", gamemode: "Game mode", "max-players": "Max players",
      pvp: "PvP", "view-distance": "View distance", "simulation-distance": "Simulation distance",
      hardcore: "Hardcore", "online-mode": "Online mode",
    },
    gsList: {
      motd: "a name (§ colours work)", difficulty: "peaceful, easy, normal, hard",
      gamemode: "survival, creative, adventure, spectator", "max-players": "1-1000", pvp: "on/off",
      "view-distance": "3-32", "simulation-distance": "3-32", hardcore: "on/off", "online-mode": "on/off",
    },
    gsNow: "  (applies now)", gsRestart: "  (after a restart)",
    gsPick: "\n  Setting number (Enter = back): ",
    gsAsk: (label, list, cur) => `  ${label} — ${list} [${cur}]: `,
    gsBad: (label, list) => `  Not a valid ${label}: ${list}. Nothing was changed.`,
    gsSaved: (label, v) => `  Saved: ${label} = ${v}. It applies the next time the server starts.`,
    gsLive: (label, v) => `  Applied now: ${label} = ${v}.`,
    gsStopFirst: (label) => `  Stop the server first ([2]) to change ${label}: while it runs, Minecraft keeps these values in memory and writes server.properties itself, so a change now can be lost. Start it again ([1]) to apply it.`,
    gsUnchanged: "  Nothing changed.",
    gsOn: "on", gsOff: "off",
    gsOfflineWarn: "  Careful: with online mode off, anyone can join with a cracked account. Keep it on unless you know every player.",
    gsHardcoreWarn: "  Careful: in hardcore, a player who dies can only watch from then on.",
    mW: "Worlds (list, create, switch, rename, delete)",
    wsTitle: "WORLDS",
    wsNone: "  No world folders yet — the first start makes one.",
    wsActive: "active",
    wsPlays: (n) => `  The server plays: ${n}`,
    ws1: "Create a new world", ws2: "Switch to another world", ws3: "Rename a world", ws4: "Delete a world",
    ws5: "Import a world (a folder or .zip)",
    ws6: "Datapacks (turn on/off)",
    dpTitle: "DATAPACKS",
    dpNone: "  This world has no datapacks recorded yet: Minecraft writes them when it saves. Start the server once (and stop it), then come back.",
    dpNoFiles: "  No packs in world/datapacks yet — put a .zip there, or a folder with pack.mcmeta in it.",
    dpBuiltin: (list) => `  Built-in: ${list}`,
    dpTurnOn: "Turn it on", dpTurnOff: "Turn it off",
    wsImportAsk: "  Folder or .zip to import (e.g. .minecraft/saves/My World): ",
    wsImportName: "  Name for it here (Enter = from the file name): ",
    wsNewAsk: "  New world name (letters, digits, - or _): ",
    wsSeedAsk: "  Seed (Enter = random): ",
    wsTypeAsk: "  Type — default, flat, amplified or large_biomes [default]: ",
    wsUseAsk: (n) => `  World to play (${n}): `,
    wsRenAsk: (n) => `  World to rename (${n}): `,
    wsRenTo: "  New name: ",
    wsDelAsk: (n) => `  World to delete (${n}): `,
    wsDelConfirm: (n) => `  Type '${n}' to delete it — it is kept aside, not destroyed: `,
    wsDelNo: "  Not deleted: the name did not match.",
    gsRules: "Game rules (keepInventory, doDaylightCycle, mobGriefing, …)",
    gsIcon: "Server icon (a 64×64 PNG)",
    iconAsk: "  Path to a 64×64 PNG (Enter = back): ",
    grTitle: "GAME RULES",
    grNone: "  This world has no game rules saved yet: Minecraft writes them when it saves. Start the server once (and stop it), then come back.",
    grHint: (n) => `  Type a number, or another rule's name (${n} in all). Enter = back`,
    grAsk: (name, cur, kind) => `  ${name} — ${kind === "bool" ? "true or false" : "a whole number"} [${cur}]: `,
    grStartFirst: "  The server must be running: it applies the rule and saves it. Start it ([1]), then change the rule.",
  },
};
/** Yes/no answers the menu accepts: y/yes, n/no, on/off — the same rule as before, with no other language. */
const saidNo = (a) => /^(n|off)/i.test(a);
const saidYes = (a) => /^(y|on)/i.test(a);

/** `menu` — one server, or a launcher root holding several: then it asks which one first. */
async function menu(dir, { autoStart = false } = {}) {
  if (!isLauncherRoot(dir)) return void await menuFor(dir, { autoStart });
  let input = lineInput();
  const ask = async (q) => { const a = await input.ask(q); if (a === null) process.exit(0); return a.trim(); };
  for (;;) {
    const names = serverDirs(dir);
    if (!names.length) return void await menuFor(dir); // every server was removed while we were here
    const t = MENU_TEXT.en;
    console.log(`\n  ${amber(t.pickTitle)}  ${dim(dir)}`);
    names.forEach((n, i) => {
      const d = join(dir, n);
      const { cfg, broken } = loadConfigForMenu(d);
      const state = broken ? "settings damaged" : isRunning(d) ? `running (pid ${readPid(d)})` : "stopped";
      console.log(`  ${amber(`[${i + 1}]`)} ${n.padEnd(20)} ${dim(typeLabel(cfg))}  port ${cfg.port}  ${state}`);
    });
    console.log(`  ${amber("[N]")} ${t.pickNew}   ${amber("[0]")} ${t.m0}`);
    const pick = await ask(`\n  ${t.choose} ${amber(`1-${names.length}, N`)}: `);
    if (pick === "0" || pick.toLowerCase() === "q") { input.close(); return; }
    if (pick.toLowerCase() === "n") {
      const name = await ask(t.pickName);
      if (!name) continue;
      if (!WORLD_NAME.test(name)) { console.log(red(t.pickBadName(name))); continue; }
      const target = join(dir, name);
      if (existsSync(join(target, "mc-local.json"))) { console.log(red(t.pickTaken(name))); continue; }
      mkdirSync(target, { recursive: true });
      await init(target, {}, { quiet: true });
      console.log(green(t.pickMade(name)));
      input.close(); // the server's menu reads the keyboard from here
      const back = await menuFor(target, { fromRoot: true });
      if (!back) return;
      input = lineInput();
      continue;
    }
    const chosen = /^\d+$/.test(pick) ? names[Number(pick) - 1] : null;
    if (!chosen) { console.log(red(t.invalid)); continue; }
    input.close(); // the server's menu reads the keyboard from here
    const back = await menuFor(join(dir, chosen), { fromRoot: true });
    if (!back) return;
    input = lineInput(); // back from that server: listen again
  }
}

/** The menu for one server. Returns true when the user asked to go back to the server picker (a launcher root). */
async function menuFor(dir, { fromRoot = false, autoStart = false } = {}) {
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, "mc-local.json"))) await init(dir, {}, { quiet: true });
  const input = lineInput();
  let childRunning = false;
  process.on("SIGINT", () => { if (!childRunning) { console.log(); process.exit(0); } }); // Ctrl+C in the server goes to the server
  /** The menu's words. English only. */
  const T = () => MENU_TEXT.en;

  const run = (command, ...args) => new Promise((done) => {
    input.pause();
    childRunning = true;
    const child = spawn(process.execPath, [SELF, command, "--dir", dir, ...args], { stdio: "inherit", env: { ...process.env, MC_LOCAL_MENU: "1" } });
    child.on("error", (err) => { childRunning = false; console.error(red(err.message)); done(1); });
    child.on("exit", (code) => { childRunning = false; javaCache.clear(); done(code ?? 1); });
  });
  const pauseForKey = async () => { if ((await input.ask(dim(T().pressEnter))) === null) process.exit(0); };
  const askLine = async (q) => { const a = await input.ask(q); if (a === null) process.exit(0); return a.trim(); };

  /** Makes sure the server has a Java that runs it. No Java chosen → installs the right one (Java 25 for the newest
   *  Minecraft) without asking; a Java the user picked (--java / [8]) is only replaced if they say yes. */
  const offerJava = async (cfg) => {
    const problem = javaProblem(dir, cfg);
    if (!problem) return true;
    const need = String(problem.need || LATEST_JAVA);
    if (cfg.java === "java") {
      console.log(amber(T().javaAuto(need)));
    } else {
      console.log("\n  " + red(problem.message));
      const yes = await askLine(T().javaAsk(need));
      if (saidNo(yes)) return false;
    }
    return (await run("java", need)) === 0 && !javaProblem(dir, loadConfig(dir));
  };

  const startHere = async (args = ["start"]) => {
    const cfg = loadConfig(dir);
    if (!serverInstalled(dir, cfg)) { console.log(red(T().noServer)); return 1; }
    if (!(await offerJava(cfg))) return 1;
    if (!readEula(dir)) { // the EULA is the player's own choice: asked once, never accepted for them
      console.log("\n  " + T().eulaAsk1);
      console.log("  " + amber(EULA_URL));
      if (!saidYes(await askLine(T().eulaAsk2))) { console.log(red(T().eulaNo)); return 1; }
      args = [...args, "--accept-eula"];
    }
    console.log(amber(autoStart ? T().consoleHintNoMenu : T().consoleHint));
    return run(...args);
  };

  /** [G]: the game rules in server.properties, in plain words — every answer is checked before it is written,
   *  and a value the running server would overwrite is refused instead of silently lost. */
  const gameSettings = async () => {
    for (;;) {
      const t = T();
      const up = isRunning(dir);
      const shown = (rule) => {
        const v = propertyShown(dir, rule);
        return rule.kind === "bool" ? (v === "true" ? t.gsOn : v === "false" ? t.gsOff : v) : v;
      };
      console.log(`\n  ${amber(t.gsTitle)}  ${dim("· server.properties")}`);
      GAME_SETTINGS.forEach((rule, i) => {
        const mark = up ? dim(rule.live ? t.gsNow : t.gsRestart) : "";
        console.log(`  ${amber(`[${i + 1}]`)} ${t.gs[rule.key].padEnd(20)} ${shown(rule)}${mark}`);
      });
      console.log(`  ${amber("[0]")} ${t.gsRules}   ${amber("[N]")} ${t.gsIcon}`);
      console.log(`  ${dim(t.back)}`);
      const pick = await askLine(t.gsPick);
      if (!pick) return;
      if (pick === "0") { await gameRulesScreen(); continue; }
      if (pick.toLowerCase() === "n") {
        const file = await askLine(t.iconAsk);
        if (file) await run("icon", "--", file);
        continue;
      }
      const rule = /^\d+$/.test(pick) ? GAME_SETTINGS[Number(pick) - 1] : null;
      if (!rule) { console.log(red(t.invalid)); continue; }
      const label = t.gs[rule.key];
      const list = t.gsList[rule.key];
      // A value Minecraft reads only at start can't be changed under a running server: it keeps these in memory
      // and writes server.properties itself, so the edit could disappear without a word.
      if (up && !rule.live) { console.log(red(t.gsStopFirst(label))); continue; }
      const typed = await askLine(t.gsAsk(label, list, shown(rule)));
      if (!typed) { console.log(dim(t.gsUnchanged)); continue; }
      const v = gameValue(rule, typed);
      if (v.bad) { console.log(red(t.gsBad(label, list))); continue; }
      if (rule.key === "online-mode" && v.file === "false") console.log(amber(t.gsOfflineWarn));
      if (rule.key === "hardcore" && v.file === "true") console.log(amber(t.gsHardcoreWarn));
      // The file first (so it is right even if the console can't be reached), then the running server's own
      // command for the one setting it can change live: difficulty.
      writeProperty(dir, rule.key, v.file);
      if (up && rule.live) {
        await run("command", "--", `${rule.key} ${v.file}`);
        console.log(green(t.gsLive(label, v.shown)));
      } else console.log(green(t.gsSaved(label, v.shown)));
    }
  };

  /** [W] → [6]: the world's datapacks — what is there and which are on, and turning one on or off. */
  const dataPacksScreen = async () => {
    for (;;) {
      const t = T();
      const saved = savedDataPacks(dir);
      if (!saved) { console.log(red(t.dpNone)); return; }
      const found = packFiles(dir);
      const state = (f) => (isPackOn(saved, f) ? green(t.modOn) : dim(t.modOff));
      console.log(`\n  ${amber(t.dpTitle)}  ${dim("· " + levelName(dir))}`);
      if (!found.length) console.log(dim(t.dpNoFiles));
      found.forEach((f, i) => console.log(`  ${amber(`[${i + 1}]`)} ${f.padEnd(32)} ${state(f)}`));
      const builtin = [...saved.enabled, ...saved.disabled].filter((x) => !x.startsWith("file/"));
      if (builtin.length) console.log(dim(t.dpBuiltin(builtin.map((b) => `${b} ${saved.enabled.includes(b) ? t.modOn : t.modOff}`).join(", "))));
      const pick = await askLine(t.gsPick);
      if (!pick) return;
      if (!/^\d+$/.test(pick) || !found[Number(pick) - 1]) { console.log(red(t.invalid)); continue; }
      const file = found[Number(pick) - 1];
      const on = isPackOn(saved, file);
      console.log(`  ${amber("[1]")} ${on ? t.dpTurnOff : t.dpTurnOn}   ${dim(t.back)}`);
      const act = await askLine(t.choosePlain);
      if (!act) continue;
      if (act !== "1") { console.log(red(t.invalid)); continue; }
      // Asked now: the server may have started or stopped since the screen was drawn.
      if (!isRunning(dir)) { console.log(red(t.grStartFirst)); continue; }
      await run("datapacks", "--", on ? "disable" : "enable", file);
    }
  };

  /** [W]: worlds — what is here, make one, play another, rename, delete. Each action runs the `worlds` command
   *  itself, so the checks live in one place and a refusal can't be dodged from the menu. */
  const worldsScreen = async () => {
    for (;;) {
      const t = T();
      const active = levelName(dir);
      const here = listWorlds(dir);
      console.log(`\n  ${amber(t.wsTitle)}  ${dim("· " + dir)}`);
      if (!here.length) console.log(dim(t.wsNone));
      for (const w of here) {
        console.log(`  ${dim("·")} ${w.folder.padEnd(22)} ${(w.active ? green(t.wsActive) : "").padEnd(8)} ${humanBytes(w.size)}${w.dim ? dim(`  (${w.dim})`) : ""}`);
      }
      console.log(dim(t.wsPlays(active)));
      console.log();
      console.log(`  ${amber("[1]")} ${t.ws1}`);
      console.log(`  ${amber("[2]")} ${t.ws2}`);
      console.log(`  ${amber("[3]")} ${t.ws3}`);
      console.log(`  ${amber("[4]")} ${t.ws4}`);
      console.log(`  ${amber("[5]")} ${t.ws5}`);
      console.log(`  ${amber("[6]")} ${t.ws6}   ${dim(t.back)}`);
      const pick = await askLine(t.gsPick);
      if (!pick) return;
      const names = worldBaseNames(dir).join(", ");
      if (pick === "1") {
        const name = await askLine(t.wsNewAsk);
        if (!name) continue;
        const seed = await askLine(t.wsSeedAsk);
        const type = await askLine(t.wsTypeAsk);
        const args = ["worlds"];
        if (seed) args.push(`--seed=${seed}`); // "=": half of all seeds are negative numbers
        if (type) args.push(`--type=${type}`);
        await run(...args, "--", "new", name);
        continue;
      }
      if (pick === "2") {
        const name = await askLine(t.wsUseAsk(names));
        if (name) await run("worlds", "--", "use", name);
        continue;
      }
      if (pick === "3") {
        const from = await askLine(t.wsRenAsk(names));
        if (!from) continue;
        const to = await askLine(t.wsRenTo);
        if (to) await run("worlds", "--", "rename", from, to);
        continue;
      }
      if (pick === "6") { await dataPacksScreen(); continue; }
      if (pick === "5") {
        const path = await askLine(t.wsImportAsk);
        if (!path) continue;
        const as = await askLine(t.wsImportName);
        await run("worlds", ...(as ? [`--name=${as}`] : []), "--", "import", path);
        continue;
      }
      if (pick === "4") {
        const name = await askLine(t.wsDelAsk(names));
        if (!name) continue;
        // Typed twice on purpose: the folder is kept aside, but this still has to be a decision, not a slip.
        if ((await askLine(t.wsDelConfirm(name))).trim() !== name) { console.log(red(t.wsDelNo)); continue; }
        await run("worlds", "--yes", "--", "delete", name);
        continue;
      }
      console.log(red(t.invalid));
    }
  };

  /** [G] → [0]: the world's game rules. Read from the world's own save (never a hardcoded list), and changed
   *  through the running server's console, because a rule is part of the world, not server.properties. */
  const gameRulesScreen = async () => {
    for (;;) {
      const t = T();
      const rules = savedGameRules(dir);
      if (!rules) { console.log(red(t.grNone)); return; }
      const names = Object.keys(rules); // the order Minecraft wrote them in
      const common = names.filter((n) => COMMON_RULES.has(ruleKey(n)));
      const shown = common.length ? common : names.slice(0, 20);
      console.log(`\n  ${amber(t.grTitle)}  ${dim("· " + levelName(dir))}`);
      shown.forEach((n, i) => console.log(`  ${amber(`[${i + 1}]`)} ${n.padEnd(38)} ${rules[n].value}`));
      console.log(dim(t.grHint(names.length)));
      const pick = await askLine(t.gsPick);
      if (!pick) return;
      const name = /^\d+$/.test(pick) ? shown[Number(pick) - 1] : names.find((n) => ruleKey(n) === ruleKey(pick));
      if (!name) { console.log(red(t.invalid)); continue; }
      const typed = await askLine(t.grAsk(name, rules[name].value, rules[name].kind));
      if (!typed) { console.log(dim(t.gsUnchanged)); continue; }
      if (!isRunning(dir)) { console.log(red(t.grStartFirst)); continue; } // asked now: it may have started or stopped
      await run("gamerules", "--", "set", name, typed);
    }
  };

  if (autoStart) {
    // --start: straight into the console (the launcher's "just run my server"), and out when it stops.
    // Checked before the first-run offer, so a folder with no server is refused in words, not asked a question
    // the person did not come for.
    if (!serverInstalled(dir, loadConfigForMenu(dir).cfg)) {
      console.log(red(T().noServer));
      process.exitCode = 1; // the .bat launcher pauses on a non-zero code, so the reason stays on screen
      input.close();
      return false;
    }
    const code = await startHere();
    if (code) process.exitCode = code; // a server that failed to start must not exit 0: the launcher would close
    input.close();
    return false;
  }

  // First run: one Enter sets up the newest official Minecraft server (Mojang's server.jar, the file
  // minecraft.net/download/server links to, checksum-checked) and the Java it needs; P picks Paper instead.
  if (!serverInstalled(dir, loadConfigForMenu(dir).cfg) && !isRunning(dir)) {
    console.log(amber(T().welcome));
    const yes = await askLine(T().setupAsk);
    if (!saidNo(yes) && (await run("install", /^p/i.test(yes.trim()) ? "paper" : "vanilla", "latest")) === 0) {
      await offerJava(loadConfig(dir));
      const share = await askLine(T().shareAskFirst);
      if (!saidNo(share)) {
        await run("init", "--share", "on");
        console.log(dim(T().shareNote1));
        console.log(dim(T().shareNote2));
        console.log(amber(T().shareNote3));
      }
      const name = await askLine(T().serverNameAsk(DEFAULT_MOTD)); // Enter keeps the default
      if (name.trim()) await run("init", `--motd=${name}`);
      await pauseForKey();
    }
  }

  for (;;) {
    const { cfg, broken } = loadConfigForMenu(dir);
    const t = MENU_TEXT.en;
    let running = isRunning(dir);
    const hasJar = serverInstalled(dir, cfg);
    const problem = hasJar ? javaProblem(dir, cfg) : null;
    const lan = lanAddress();
    if (COLOR) process.stdout.write("\x1b[2J\x1b[H");
    const line = amber("  " + "═".repeat(50));
    console.log(`\n${line}\n  ${amber(t.title)}  ${dim("· mc-local")}\n${line}`);
    console.log(`  ${t.folder} ${dir}`);
    console.log(`  ${t.status} ${running ? green(t.running(readPid(dir))) : dim(t.stopped)}`);
    console.log(`  ${t.server} ${hasJar ? typeLabel(cfg) : red(t.notInstalled)}   ${t.ram} ${cfg.ram_mb} MB   ${t.port} ${cfg.port}`);
    console.log(`  ${t.java} ${cfg.java}${problem ? red(t.needsJava(problem.need || "?")) : hasJar ? green("  ✓") : ""}`);
    if (running) {
      console.log(`  ${t.join} ${amber(`localhost:${cfg.port}`)}${lan ? dim(t.lan(`${lan}:${cfg.port}`)) : ""}`);
      const live = await liveStats(dir);
      if (live) {
        const parts = [];
        if (live.players) parts.push(t.livePlayers(live.players.online, live.players.max));
        if (live.ramUsedMb !== null && live.ramUsedMb !== undefined) parts.push(t.liveRam(live.ramUsedMb));
        if (live.tps !== null && live.tps !== undefined) parts.push(t.liveTps(String(live.tps)));
        if (typeof live.uptimeMs === "number") parts.push(t.liveUptime(uptimeWords(live.uptimeMs)));
        if (parts.length) console.log(`  ${t.live} ${parts.join("   ")}`);
      }
      const shared = readShare(dir);
      const pub = shared ? null : await publicAddress(dir, cfg.port);
      if (shared) console.log(`  ${t.friends} ${amber(shared)}${dim(t.anywhere)}`);
      else if (pub?.source === "ping") console.log(`  ${t.friends} ${amber(pub.addr)}${dim(t.anywherePing(pub.ms))}`);
      else if (pub?.source === "dead") console.log(dim(t.friendsDown));
      else console.log(dim(cfg.share ? t.tunnelWait : t.shareOff));
    }
    if (cfg.restart_daily && !broken) console.log(dim(t.dailyAt(cfg.restart_daily)));
    const waitingUpdate = running ? pendingUpdate(dir) : null;
    if (waitingUpdate) console.log(amber(t.updateWaitHeader(waitingUpdate)));
    if (broken) {
      console.log(red(`  ${t.settingsBroken} ${broken}`));
      console.log(dim(t.brokenFix));
    }
    console.log(dim("  " + "─".repeat(50)));
    const item = (k, text, width = 0) => `${amber(`[${k}]`)} ${width ? text.padEnd(width) : text}`;
    console.log(`  ${item(1, t.m1, 22)}${item(5, t.m5)}`);
    console.log(`  ${item(2, t.m2, 22)}${item(6, t.m6)}`);
    console.log(`  ${item(3, t.m3, 22)}${item(7, t.m7)}`);
    console.log(`  ${item(4, t.m4, 22)}${item(8, t.m8)}`);
    console.log(`  ${item(9, t.m9, 22)}${item("P", t.mP)}`);
    const modded = hasJar && MOD_LOADERS.includes(cfg.type);
    if (modded) console.log(`  ${item("M", t.mM)}`);
    if (hasJar && ["paper", "purpur"].includes(cfg.type)) console.log(`  ${item("X", t.mX)}`);
    console.log(`  ${item("G", t.mG)}`);
    console.log(`  ${item("W", t.mW)}`);
    console.log(`  ${item("U", t.mU)}   ${item(0, t.m0)}`);
    if (broken) console.log(`  ${item("R", t.mR)}`);
    if (fromRoot) console.log(`  ${item("B", t.mB)}`);
    console.log(dim(t.eula));
    const choice = (await askLine(`\n  ${t.choose} ${amber("0-9")}: `)).toLowerCase();
    console.log();
    running = isRunning(dir); // asked again: it may have started or stopped since the menu was drawn

    // A setting that goes bad (the file is edited by hand, even while the menu is open) is explained here and
    // the menu stays: it used to end the menu with the error.
    try {
    switch (choice) {
      case "r": {
        if (!broken) { console.log(red(t.invalid)); break; }
        const { copy, kept } = repairConfig(dir); // what can still be read is kept; the old file is copied aside
        await init(dir, {}, { quiet: true });
        console.log(green(t.resetDone(basename(copy))));
        const said = describeSettings(kept);
        console.log(said ? t.resetKept(said) : dim(t.resetHint));
        break;
      }
      case "1":
        if (running) console.log(t.already);
        else await startHere();
        break;
      case "2":
        await run("stop");
        break;
      case "3":
        if (running && (await run("stop")) !== 0) break; // still running: don't start a second copy
        await startHere();
        break;
      case "4": {
        if (!running) { console.log(t.notRunning); break; }
        const cmd = await askLine(t.cmdAsk);
        if (cmd) await run("command", "--", cmd); // "--": a command may start with a dash
        break;
      }
      case "5": {
        if (running) { console.log(t.stopFirst); break; }
        SERVER_TYPES.forEach((x, i) => console.log(`  ${amber(`[${i + 1}]`)} ${x}${dim(t.typeNote[x] || "")}`));
        const typed = (await askLine(t.typeAsk)).toLowerCase();
        // Enter = paper; else its number or its name. Anything else used to fall back to paper, so typing
        // "fabric" quietly installed Paper.
        const type = !typed ? SERVER_TYPES[0] : /^\d+$/.test(typed) ? SERVER_TYPES[Number(typed) - 1] : SERVER_TYPES.find((x) => x === typed);
        if (!type) { console.log(red(t.typeBad(SERVER_TYPES.length, SERVER_TYPES.join(", ")))); break; }
        const ver = (await askLine(t.verAsk)) || "latest";
        if ((await run("install", "--", type, ver)) === 0) { // "--": what was typed may start with a dash
          // Most Fabric mods need Fabric API; asking here keeps the answer in the menu's own words.
          const needsApi = type === "fabric" && !(existsSync(join(dir, "mods")) && readdirSync(join(dir, "mods")).some((f) => /fabric-api/i.test(f)));
          if (needsApi && !saidNo(await askLine(t.fabricApiAsk))) await run("modrinth", "install", "fabric-api");
          await offerJava(loadConfig(dir));
        }
        break;
      }
      case "6": {
        const backups = listBackups(dir);
        console.log(`  ${amber("[1]")} ${t.backupNow}${running ? dim(t.safeRunning) : ""}`);
        backups.slice(0, 8).forEach((b, i) =>
          console.log(`  ${amber(`[${i + 2}]`)} ${t.restore} ${b.name}  ${dim(`${(b.size / 1048576).toFixed(1)} MB`)}`));
        if (backups.length) console.log(`  ${amber("[V]")} ${t.backupVerify}`);
        const typed = (await askLine(t.chooseOne)).trim();
        if (typed.toLowerCase() === "v") {
          // Read-only: verifying is safe while the server runs, so it is offered here even then.
          if (!backups.length) { console.log(red(t.invalid)); break; }
          await run("backup", "verify");
          break;
        }
        const pick = /^\d*$/.test(typed) ? Number(typed || 1) : NaN; // digits only: Number() also reads 0x2 and 2e0
        if (pick === 1) await run("backup");
        else if (backups[pick - 2] && pick >= 2 && pick <= 9) {
          if (running) { console.log(t.stopFirst); break; }
          const ok = await askLine(t.replaceAsk(backups[pick - 2].name));
          if (saidYes(ok)) await run("restore", "--", backups[pick - 2].path);
        } else console.log(red(t.invalid));
        break;
      }
      case "7": {
        const ramHint = Math.floor(totalmem() / 1048576);
        const ram = await askLine(t.ramAsk(cfg.ram_mb, ramHint));
        const port = await askLine(t.portAsk(cfg.port));
        const every = await askLine(t.everyAsk(cfg.backup_every_min));
        const keep = Number(every) > 0 ? await askLine(t.keepAsk(cfg.backup_keep)) : "";
        const share = await askLine(t.shareAsk(cfg.share ? "Y/n" : "y/N"));
        const restart = await askLine(t.restartAsk(cfg.auto_restart === false ? "y/N" : "Y/n"));
        const args = ["init"];
        // Anything but a yes or a no leaves sharing as it is: "on" used to turn it off.
        if (saidYes(share) || saidNo(share)) args.push("--share", saidYes(share) ? "on" : "off");
        else if (share) console.log(red(t.shareUnchanged));
        if (saidYes(restart) || saidNo(restart)) args.push("--auto-restart", saidYes(restart) ? "on" : "off");
        else if (restart) console.log(red(t.restartUnchanged));
        if (saidYes(await askLine(t.moreAsk))) { // the self-healing settings, kept out of the everyday questions
          const limit = await askLine(t.timeoutAsk(startTimeoutMin(cfg)));
          const watch = await askLine(t.watchAsk(cfg.watchdog === false ? "y/N" : "Y/n"));
          const daily = (await askLine(t.dailyAsk(cfg.restart_daily))).trim();
          if (limit) args.push(`--start-timeout=${limit}`);
          if (saidYes(watch) || saidNo(watch)) args.push("--watchdog", saidYes(watch) ? "on" : "off");
          else if (watch) console.log(red(t.watchUnchanged));
          if (daily) args.push(`--restart-daily=${/^(n|no|never)$/i.test(daily) ? "off" : daily}`); // whole words: "noon" is not a no
        }
        if (ram) args.push(`--ram=${ram}`); // "=": a typed -5 is a wrong number, not an option
        if (port) args.push(`--port=${port}`);
        if (every) args.push(`--backup-every=${every}`);
        if (keep) args.push(`--keep=${keep}`);
        if (args.length > 1 && (await run(...args)) === 0 && running) console.log(amber(t.restartApply));
        break;
      }
      case "8": {
        const need = requiredJava(cfg.version) || 21;
        const v = await askLine(t.javaVerAsk(need));
        await run("java", "--", v || String(need));
        break;
      }
      case "u": {
        if (!serverInstalled(dir, cfg)) { console.log(red(t.noServerShort)); break; }
        // Asked first, so a "no" changes nothing. Mods are for this Minecraft version: the update moves them aside.
        // `picked`: the update was already chosen from a list, so only the mods warning is asked.
        const confirm = async (picked = false) => {
          const mods = modFiles(dir, cfg);
          if (mods.length) {
            // Before asking, say which mods already have a build for the new Minecraft and which do not: that is
            // what makes "wait" or "go ahead" an informed choice. A check that cannot run just says nothing.
            try {
              const newest = await resolveDownload(cfg.type, "latest");
              if (cfg.type in MODRINTH_LOADER && newest?.version && newest.version !== cfg.version) {
                const compat = await modCompat(dir, cfg, newest.version);
                if (compat.checked && compat.waiting.length) {
                  console.log(red(t.updateModsWaiting(compat.waiting.map((x) => x.file).join(", "), newest.version)));
                }
                if (compat.checked && compat.ready.length) {
                  console.log(dim(t.updateModsReady(compat.ready.map((x) => x.file).join(", "), newest.version)));
                }
              }
            } catch { /* the update itself will explain anything that is wrong */ }
            return saidYes(await askLine(t.updateModsAsk(cfg.type, cfg.version, mods.length))) ? ["--force"] : null;
          }
          return picked || !saidNo(await askLine(t.updateAsk(cfg.type, cfg.version))) ? [] : null;
        };
        if (isRunning(dir)) {
          const waiting = pendingUpdate(dir);
          if (waiting) {
            console.log(t.updateWaiting(waiting));
            if (saidYes(await askLine(t.updateCancelAsk))) await run("update", "--cancel");
            break;
          }
          console.log(t.updateRunning);
          console.log(`  ${item(1, t.updateEmpty)}`);
          console.log(`  ${item(2, t.updateStopNow)}   ${dim(t.back)}`);
          const act = await askLine(t.choosePlain);
          if (!act) continue;
          if (act !== "1" && act !== "2") { console.log(red(t.invalid)); break; }
          const extra = await confirm(true);
          if (!extra) break;
          if (act === "1") await run("update", "--when-empty", ...extra);
          else if ((await run("stop")) === 0) await run("update", ...extra);
          break;
        }
        const extra = await confirm();
        if (extra) await run("update", ...extra);
        break;
      }
      case "m":
      case "x": {
        const isPlugins = choice === "x";
        if (isPlugins ? !["paper", "purpur"].includes(cfg.type) : !modded) { console.log(red(t.invalid)); break; }
        const kind = isPlugins ? "plugin" : "mod";
        const list = contentList(dir, isPlugins ? "plugins" : "mods");
        console.log(t.modsIn(cfg.type, cfg.version, join(dir, isPlugins ? "plugins" : "mods"), isPlugins ? "plugins" : "mods"));
        if (!list.length) console.log(dim(isPlugins ? t.pluginsNone : t.modsNone));
        list.forEach((m, i) => console.log(`  ${amber(`[${i + 1}]`)} ${m.name}  ${m.on ? green(t.modOn) : dim(t.modOff)}`));
        console.log(`  ${amber("[A]")} ${t.modsAdd}   ${amber("[U]")} ${t.modsOutdated}`);
        if (isRunning(dir)) { console.log(amber(t.modsStopFirst)); break; } // asked now: it may have started since
        const pick = await askLine(t.modPick);
        if (!pick) continue;
        if (pick.toLowerCase() === "u") {
          // Read-only check, so it works while the server runs; installing the newer files needs it stopped.
          await run("modrinth", "outdated");
          if (isRunning(dir)) break; // the check said what it found; it cannot be installed now
          const yes = await askLine(t.modsUpdateAsk);
          if (saidYes(yes)) await run("modrinth", "outdated", "--update");
          break;
        }
        if (pick.toLowerCase() === "a") {
          // Find one, then install it: the search shows what Modrinth has for this server's Minecraft and loader.
          const words = await askLine(t.modsSearchAsk);
          if (!words) continue;
          await run("modrinth", "search", "--", words);
          const slug = await askLine(t.modsSlugAsk);
          if (!slug) continue;
          await run("modrinth", "install", "--", slug);
          break;
        }
        const m = /^\d+$/.test(pick) ? list[Number(pick) - 1] : null;
        if (!m) { console.log(red(t.invalid)); break; }
        console.log(`  ${item(1, m.on ? t.modTurnOff : t.modTurnOn)}   ${item(2, t.modRemove)}   ${dim(t.back)}`);
        const act = await askLine(t.choosePlain);
        if (!act) continue;
        // The file's own name, after "--": the list is not read again, and a name may start with a dash.
        if (act === "1") await run(`${kind}s`, m.on ? "off" : "on", "--", m.file);
        else if (act === "2") { if (saidYes(await askLine(t.modRemoveAsk(m.name)))) await run(`${kind}s`, "remove", "--", m.file); }
        else console.log(red(t.invalid));
        break;
      }
      case "g":
        await gameSettings();
        break;
      case "w":
        await worldsScreen();
        break;
      case "p": {
        const on = readProperty(dir, "white-list") === "true";
        const list = (names) => (names.length ? names.join(", ") : dim(t.nobody));
        console.log(`${t.wl} ${on ? green(t.wlOn) + dim(t.wlOnNote) : t.wlOff + dim(t.wlOffNote)}`);
        console.log(`${t.allowed} ${list(playerNames(dir, "whitelist.json"))}`);
        console.log(`${t.ops} ${list(playerNames(dir, "ops.json"))}`);
        console.log(`${t.banned} ${list(playerNames(dir, "banned-players.json"))}`);
        console.log(`${t.bannedIps} ${list(jsonField(dir, "banned-ips.json", "ip"))}`);
        console.log();
        console.log(`  ${item(1, t.p1, 35)}${item(2, t.p2)}`);
        console.log(`  ${item(3, t.p3(on), 35)}${item(4, t.p4)}`);
        console.log(`  ${item(5, t.p5, 35)}${item(6, t.p6)}`);
        console.log(`  ${item(7, t.p7, 35)}${item(8, t.p8)}`);
        console.log(`  ${item(9, t.p9, 35)}${dim(t.back)}`);
        const pick = await askLine(t.choosePlain);
        if (!pick) continue;
        const up = isRunning(dir); // asked now: the server may have started or stopped since the menu was drawn
        if (pick === "3") {
          if (up) await run("command", "--", `whitelist ${on ? "off" : "on"}`);
          else {
            writeProperty(dir, "white-list", on ? "false" : "true");
            console.log(t.wlTurned(!on));
          }
          if (!on) console.log(dim(t.addSelf));
          break;
        }
        const action = { 1: "whitelist add", 2: "whitelist remove", 4: "op", 5: "deop", 6: "ban", 7: "pardon", 8: "ban-ip", 9: "pardon-ip" }[pick];
        if (!action) { console.log(red(t.invalid)); break; }
        // Minecraft looks the account up itself; with the server stopped there is nothing to ask.
        if (!up) { console.log(t.startFirstPlayers); break; }
        const ipAction = action.endsWith("-ip") || pick === "9";
        const name = await askLine(ipAction ? t.ipAsk : t.nameAsk);
        if (ipAction ? !isIp(name) : !PLAYER_NAME.test(name)) {
          console.log(red(ipAction ? t.ipBad(name) : t.nameBad(name)));
          break;
        }
        await run("command", "--", `${action} ${name}`);
        // /op always grants level 4. Any other level lives in ops.json, so it is applied once the server is stopped:
        // say so now, while the player is being made an operator.
        if (action === "op") {
          const lvl = (await askLine(t.opLevelAsk)).trim();
          if (lvl && !/^[1-4]$/.test(lvl)) { console.log(red(t.opLevelBad(name, lvl))); break; }
          if (lvl && lvl !== "4") {
            console.log(amber(t.opLevelLater(name, lvl)));
            break;
          }
        }
        break;
      }
      case "9": {
        const [cmd, ...args] = IS_WIN ? ["explorer", dir] : process.platform === "darwin" ? ["open", dir] : ["xdg-open", dir];
// Waited for (briefly: some openers stay until the window closes), so a failure is said before the menu is
        // drawn again, not over it. explorer.exe answers 1 even when it opened the folder.
        const opened = await new Promise((done) => {
          const p = spawn(cmd, args, { detached: true, stdio: "ignore" });
          const timer = setTimeout(() => done(true), 2000);
          const end = (ok) => { clearTimeout(timer); done(ok); };
          p.on("error", () => end(false)).on("exit", (code) => end(IS_WIN || code === 0)).unref();
        });
        if (opened) continue;
        console.log(t.folderAt(dir));
        break;
      }
      case "0":
      case "q":
        input.close(); // let go of the keyboard, or the process stays alive with stdin resumed
        return false; // ends this server's menu (and, from a launcher root, the picker loop after it)
      case "b":
        if (!fromRoot) { console.log(red(t.invalid)); break; }
        input.close();
        return true; // back to the server picker
      default:
        console.log(red(t.invalid));
    }
    } catch (err) {
      console.log(red(`  ${err.message}`));
    }
    await pauseForKey();
  }
}

// ---------------------------------------------------------------- main

const OPTIONS = {
  dir: { type: "string" }, java: { type: "string" }, ram: { type: "string" }, port: { type: "string" },
  "print-url": { type: "boolean" }, force: { type: "boolean" }, help: { type: "boolean", short: "h" },
  "backup-every": { type: "string" }, keep: { type: "string" }, auto: { type: "boolean" }, share: { type: "string" },
  "accept-eula": { type: "boolean" }, "auto-restart": { type: "string" }, "start-timeout": { type: "string" }, watchdog: { type: "string" }, motd: { type: "string" },
  "when-empty": { type: "boolean" }, cancel: { type: "boolean" }, "restart-daily": { type: "string" },
  seed: { type: "string" }, type: { type: "string" }, yes: { type: "boolean" }, name: { type: "string" },
  update: { type: "boolean" }, "fabric-api": { type: "boolean" }, start: { type: "boolean" }, "copy-to": { type: "string" },
};

/** `command` sends the rest of the line exactly as typed. Minecraft commands are full of negative numbers
 *  (tp Steve 100 64 -200, forceload add -100 -100 100 100) that the option parser took for unknown options:
 *  the user got "Unknown option '-2…'" and the whole help. mc-local's own --options still count wherever they
 *  are (`command say hi --dir <dir>` works as before); every other word is part of the line, and after `--`
 *  everything is. */
function commandLineArgs(argv) {
  const known = (a) => a.startsWith("--") && OPTIONS[a.slice(2).split("=")[0]];
  const takesValue = (a) => known(a)?.type === "string" && !a.includes("=");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") return argv;
    if (a.startsWith("-")) { if (takesValue(a)) i++; continue; }
    if (a !== "command") return argv; // another command: parsed as usual
    const head = argv.slice(0, i + 1);
    const line = [];
    for (let j = i + 1; j < argv.length; j++) {
      if (argv[j] === "--") { line.push(...argv.slice(j + 1)); break; }
      if (known(argv[j])) { head.push(argv[j]); if (takesValue(argv[j]) && j + 1 < argv.length) head.push(argv[++j]); continue; }
      line.push(argv[j]);
    }
    return [...head, "--", ...line];
  }
  return argv;
}

/** Small edit distance (insert/delete/substitute, and a swapped pair counts as one) between two words. */
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The closest word in `words` to what was typed — a typo or a short prefix — or null when nothing is close. */
function nearestWord(typed, words) {
  const t = String(typed).toLowerCase();
  const limit = t.length <= 4 ? 1 : 2; // short words: one edit only, or "java" would match anything
  let best = null, bestD = Infinity;
  for (const w of words) {
    const wl = w.toLowerCase();
    if (wl === t) continue;
    const d = wl.startsWith(t) && t.length >= 3 ? 1 : editDistance(t, wl);
    if (d <= limit && d < bestD) { best = w; bestD = d; }
  }
  return best;
}

let parsed;
try {
  parsed = parseArgs({ args: commandLineArgs(process.argv.slice(2)), allowPositionals: true, options: OPTIONS });
} catch (err) {
  console.error("Error:", err.message);
  // Typo help (roadmap 62): name the option the person probably meant instead of only "Unknown option".
  const m = /Unknown option '--?([^']+)'/.exec(err.message);
  if (m) {
    const near = nearestWord(m[1], Object.keys(OPTIONS));
    if (near) console.error(`Did you mean --${near}?`);
  }
  console.log(HELP);
  process.exit(2);
}
const { values: flags, positionals } = parsed;
const cmd = flags.help ? "help" : positionals[0] || "help";
/** How many words each command takes after its name; one more is a mistake, not something to ignore. */
const MAX_ARGS = { menu: 1, init: 1, start: 1, console: 1, stop: 1, restart: 1, status: 1, backup: 2, restore: 1, install: 2, java: 1, update: 1, mods: 2, plugins: 2, worlds: 4, gamerules: 4, datapacks: 3, icon: 1, ops: 4, modrinth: Infinity, servers: 1, help: Infinity, command: Infinity };
if (positionals.length - 1 > (MAX_ARGS[cmd] ?? Infinity)) {
  const extra = positionals[MAX_ARGS[cmd] + 1];
  console.error(`Error: unexpected '${extra}' after 'mc-local ${positionals.slice(0, MAX_ARGS[cmd] + 1).join(" ")}'.` +
    (cmd === "install" || cmd === "java" ? ` To choose the server folder, use --dir ${extra}` : " Put a path with spaces in quotes."));
  process.exit(2);
}
const DIR_COMMANDS = ["init", "start", "stop", "restart", "status", "console", "backup", "menu", "update"]; // restore's argument is a file
// An empty --dir is a mistake, not "the current folder": it used to be silently treated as one, so a script that
// built the path wrongly would manage a different server than it meant to.
if (typeof flags.dir === "string" && flags.dir.trim() === "") {
  console.error("Error: --dir needs a folder. Leave it out to use the current folder.");
  process.exit(1);
}
const dir = resolve(flags.dir || (DIR_COMMANDS.includes(cmd) && positionals[1]) || process.env.MC_LOCAL_DIR || process.cwd());

try {
  switch (cmd) {
    case "menu":
      await menu(dir, { autoStart: Boolean(flags.start) });
      break;
    case "servers":
      servers(dir);
      break;
    case "init":
      await init(dir, flags);
      break;
    case "start":
    case "console":
      await startServer(dir, flags);
      break;
    case "stop":
      await stopServer(dir, flags);
      break;
    case "restart":
      await stopServer(dir, flags);
      await startServer(dir, flags);
      break;
    case "status":
      await serverStatus(dir);
      break;
    case "command":
      await sendCommand(dir, positionals.slice(1).join(" "));
      break;
    case "install":
      await install(dir, positionals[1], positionals[2], flags);
      break;
    case "java":
      await installJava(dir, positionals[1], flags);
      break;
    case "update":
      await update(dir, flags);
      break;
    case "mods":
      mods(dir)(positionals[1], positionals[2]);
      break;
    case "plugins":
      plugins(dir)(positionals[1], positionals[2]);
      break;
    case "worlds":
      worlds(dir, positionals[1], positionals[2], positionals[3], flags);
      break;
    case "gamerules":
      await gamerules(dir, positionals[1], positionals[2], positionals[3]);
      break;
    case "datapacks":
      await datapacks(dir, positionals[1], positionals[2]);
      break;
    case "icon":
      icon(dir, positionals[1]);
      break;
    case "ops":
      ops(dir, positionals[1], positionals[2], positionals[3]);
      break;
    case "modrinth": {
      const [action, ...rest] = positionals.slice(1);
      if (action === "search") await modrinthSearch(dir, rest.join(" "), flags);
      else if (action === "compat") await modrinthCompat(dir, rest[0]);
      else if (action === "outdated" || action === "update") await modrinthOutdated(dir, flags);
      else if (action === "install") await modrinthInstall(dir, rest, flags);
      else if (!action) throw new Error("Usage: mc-local modrinth search <words> | modrinth install <slug> [<slug> …]");
      else throw new Error(`Unknown modrinth command: ${action}. Use: search <words> or install <slug>`);
      break;
    }
    case "backup":
      if (positionals[1] === "verify") verifyBackup(dir, positionals[2]);
      else {
        // --copy-to is saved like the other settings ("used from then on"), so a one-off is also a lasting choice.
        if (flags["copy-to"] !== undefined) {
          const cfg = loadConfig(dir, replacedBy(flags));
          applyFlags(dir, cfg, flags);
          saveConfig(dir, cfg);
        }
        await backup(dir, { auto: !!flags.auto });
      }
      break;
    case "restore":
      await restore(dir, positionals[1], flags);
      break;
    case "help":
      console.log(HELP);
      break;
    default: {
      // Typo help (roadmap 62): the closest known command, when the typo is close enough.
      const near = nearestWord(cmd, Object.keys(MAX_ARGS));
      console.error(`Unknown command: ${cmd}${near ? `. Did you mean ${near}?` : ""}`);
      console.log(HELP);
      process.exit(2);
    }
  }
} catch (err) {
  console.error("Error:", err.message);
  process.exit(1);
}
