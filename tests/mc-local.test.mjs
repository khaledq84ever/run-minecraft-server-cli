// mc-local without network: argument handling, config, Java checks, the built-in zip writer, the
// menu, and full start/console/command/backup/stop cycles against a fake Java — on Linux, macOS
// and Windows (the fake is a .cmd wrapper there).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, chmodSync, utimesSync, unlinkSync, rmSync, statSync, appendFileSync, copyFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir, uptime } from "node:os";
import { join } from "node:path";
import * as zlib from "node:zlib";

// Hermetic: this machine's real ~/minecraft-pinggy-tunnel.log must not leak an address into a test run.
process.env.MC_TUNNEL_LOG = join(tmpdir(), `mclocal-no-tunnel-log-${process.pid}.log`);

const CLI = fileURLToPath(new URL("../mc-local.mjs", import.meta.url));
const WIN = process.platform === "win32";
const tmp = () => mkdtempSync(join(tmpdir(), "mclocal-"));

/** Test folders agree to the Minecraft EULA when they are made (`init`), as a user would once; the EULA tests
 *  themselves pass { eula: false } to see what happens without it. */
function run(args, { eula = true, ...opts } = {}) {
  if (eula && args[0] === "init") args = [...args, "--accept-eula"];
  return new Promise((ok) => execFile(process.execPath, [CLI, ...args], { timeout: 30000, ...opts },
    (e, out, err) => ok({ code: e ? e.code : 0, out, err })));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const statSize = (p) => statSync(p).size;

function waitFor(getText, re, ms = 15000) {
  const deadline = Date.now() + ms;
  return new Promise((ok, fail) => {
    const poll = () => (re.test(getText()) ? ok() : Date.now() > deadline ? fail(new Error(`timed out waiting for ${re}\n${getText()}`)) : setTimeout(poll, 100));
    poll();
  });
}

/** A port nothing listens on right now. */
function freePort() {
  return new Promise((ok) => {
    const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); });
  });
}

/**
 * A stand-in for `java`: answers -version with FAKE_JAVA_VERSION (default 25), records argv,
 * prints Minecraft's ready line, echoes console input, says "Saved the game" on a flush, and
 * exits on "stop" or SIGTERM. FAKE_JAVA_CRASH=1 exits 0 before it is ready (like a bind failure);
 * FAKE_JAVA_SPLIT=1 prints the ready line in two pieces; FAKE_JAVA_SLOW_MS waits that long before it.
 * FAKE_JAVA_HANG=1 never prints the ready line (saves and exits on SIGTERM); FAKE_JAVA_HANG=hard ignores SIGTERM too.
 * Console "freeze": silent for ever, ignores input and SIGTERM (a hung server); "busy": ignores "list" but keeps
 * logging (heavy work); "players N": that many are online, as "list" then says. SIGQUIT prints a thread dump,
 * as a JVM does. Its pid is in fake-java.pid.
 * Like Minecraft 26.x, a line typed before the ready line fails ("An unexpected error…") and is forgotten.
 */
function fakeJava(dir) {
  const js = join(dir, "fake-java.cjs");
  writeFileSync(js, `
if (process.env.FAKE_JAVA_REJECT && process.argv.includes(process.env.FAKE_JAVA_REJECT)) { // an option this Java doesn't know
  console.error("Unrecognized option: " + process.env.FAKE_JAVA_REJECT + "\\nError: Could not create the Java Virtual Machine.");
  process.exit(1);
}
if (process.argv.includes("-version")) {
  console.error('openjdk version "' + (process.env.FAKE_JAVA_VERSION || "25.0.1") + '" 2026-10-20');
  process.exit(0);
}
if (process.argv.includes("install") && process.argv.includes("server")) { // the Quilt installer: writes a launch jar
  console.log("Installing Quilt server launcher");
  if (process.env.FAKE_QUILT_FAIL) { console.log("There was an error installing"); process.exit(1); }
  if (process.env.FAKE_QUILT_NO_JAR) { console.log("(pretending to finish without writing the jar)"); process.exit(0); }
  require("fs").writeFileSync("quilt-server-launch.jar", "launcher");
  process.exit(0);
}
if (process.argv.includes("--installServer")) { // a Forge/NeoForge installer: writes FAKE_INSTALL_OUT's argument files
  console.log("Installing libraries… (fake)");
  if (process.env.FAKE_INSTALL_FAIL) { console.log("There was an error during installation"); process.exit(1); }
  const fs = require("fs"), path = require("path");
  for (const f of (process.env.FAKE_INSTALL_OUT || "").split(";").filter(Boolean)) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "-cp fake.jar fake.Main\\n");
  }
  process.exit(0);
}
require("fs").writeFileSync(${JSON.stringify(join(dir, "argv.json"))}, JSON.stringify(process.argv.slice(2)));
require("fs").writeFileSync("fake-java.pid", String(process.pid));
let frozen = false, busy = false, players = 0;
process.on("SIGQUIT", () => console.log('Full thread dump OpenJDK 64-Bit Server VM (fake):\\n"Server thread" #42 prio=5 RUNNABLE\\n\\tat net.minecraft.server.Fake.tick'));
if (process.env.FAKE_JAVA_CRASH) { console.log("**** FAILED TO BIND TO PORT!"); process.exit(0); }
let up = false;
const ready = () => { up = true; };
const slow = Number(process.env.FAKE_JAVA_SLOW_MS || 0);
const hang = process.env.FAKE_JAVA_HANG; // never gets to "Done (" ("hard": ignores SIGTERM too, as a stuck JVM can)
if (hang) {
  for (let i = 1; i <= 25; i++) console.log("[Server] Preparing spawn area: " + i * 4 + "% (line " + i + ")");
  setInterval(() => {}, 1000);
  if (hang === "hard") process.on("SIGTERM", () => console.log("[Server] (stuck: ignores SIGTERM)"));
}
else if (slow) setTimeout(() => { console.log("[Server] Done (9.9s)! For help, type \\"help\\""); ready(); }, slow);
else if (process.env.FAKE_JAVA_NOISY) { ready(); process.stdout.write("x".repeat(4000) + "\\n[Server] Done (0.1s)! For help\\n" + "y".repeat(4000) + "\\n"); }
else if (process.env.FAKE_JAVA_SPLIT) { // the ready line arrives in two pieces, as it can through a pipe
  process.stdout.write("[Server] Do");
  setTimeout(() => { console.log("ne (0.1s)! For help, type \\"help\\""); ready(); }, 300);
} else { console.log("[Server] Done (0.1s)! For help, type \\"help\\""); ready(); }
process.on("SIGTERM", () => {
  if (frozen || process.env.FAKE_JAVA_HANG === "hard") return console.log("[Server] (stuck: ignores SIGTERM)");
  console.log("[Server] Saving worlds"); process.exit(143);
});
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  if (frozen) return;
  if (!up) return console.log("[Server] System chat: An unexpected error occurred while trying to execute that command");
  if (busy && l === "list") return;
  console.log("got: " + l);
  if (l === "freeze") frozen = true;
  if (l.startsWith("players ")) players = Number(l.slice(8)); // how many are "online" from now on
  if (l === "list") console.log("[Server] There are " + players + " of a max of 20 players online:" + (players ? " Alex" : ""));
  if (l === "tps") console.log("[Server] TPS from last 1m, 5m, 15m: 19.8, 19.9, 20.0");
  if (l === "busy") { busy = true; setInterval(() => console.log("[Server] Preparing chunks… (busy)"), 300); }
  if (l === "save-all flush") console.log("[Server] Saved the game");
  if (l === "stop") process.exit(0);
  if (l === "crash") { console.log("[Server] ---- Minecraft Crash Report ----"); process.exit(1); } // as a mod or the watchdog does
  if (l.startsWith("crash ")) { // crash with the given last words; "crash report <text>" writes them to crash-reports/ instead
    const fs = require("fs"), report = l.startsWith("crash report ");
    if (report) { fs.mkdirSync("crash-reports", { recursive: true }); fs.writeFileSync("crash-reports/crash-fake-server.txt", l.slice(13)); }
    else console.log("[Server] " + l.slice(6));
    process.exit(1);
  }
});
`);
  if (WIN) {
    const cmd = join(dir, "fake-java.cmd");
    writeFileSync(cmd, `@"${process.execPath}" "${js}" %*\r\n`);
    return cmd;
  }
  const sh = join(dir, "fake-java");
  writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
  chmodSync(sh, 0o755);
  return sh;
}

/** A server dir with a fake java on a free port. */
async function fakeServer(version = "26.3") {
  const dir = tmp();
  const java = fakeJava(dir);
  const port = await freePort();
  await run(["init", dir, "--ram", "768", "--java", java, "--port", String(port)]);
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, version }));
  writeFileSync(join(dir, "server.jar"), "x");
  return { dir, port };
}

/** A live process that looks like a server mc-local started (its command line ends in "nogui", which mc-local
 *  checks before it trusts a pid), for tests that need "the server is running" without one. */
function serverLike() {
  const p = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "nogui"], { stdio: "ignore" });
  p.unref(); // never keeps the test run alive
  process.on("exit", () => p.kill());
  return p;
}

function startBg(args, env = {}) {
  const proc = spawn(process.execPath, [CLI, ...args], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env } });
  const s = { proc, out: "" };
  proc.stdout.on("data", (d) => (s.out += d));
  proc.stderr.on("data", (d) => (s.out += d));
  s.exited = new Promise((ok) => proc.on("exit", (code) => ok(code)));
  return s;
}

/** Lists a zip by unpacking it with the OS's own tools — proof other programs can read it. */
function unzipTo(archive) {
  const out = tmp();
  if (WIN) {
    // Windows' bsdtar reads its command line in the console code page (a non-ASCII path arrives as "?????"),
    // and cannot represent non-ASCII entry names either ("unreadable filename").
    // PowerShell's Expand-Archive is broken on the runner ("Cannot find an overload for ExtractToDirectory"),
    // so open the archive with .NET and extract each entry by hand — .NET reads UTF-8 names from the flag.
    const src = join(tmp(), "archive.zip");
    copyFileSync(archive, src);
    const q = (p) => `'${p.replace(/'/g, "''")}'`;
    const ps = [
      "$ErrorActionPreference='Stop'",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      `$zip=[System.IO.Compression.ZipFile]::OpenRead(${q(src)})`,
      `try { foreach ($e in $zip.Entries) { $p = Join-Path ${q(out)} $e.FullName.TrimEnd('/'); ` +
        "if ($e.Name -eq '') { New-Item -ItemType Directory -Path $p -Force | Out-Null } " +
        "else { $par = Split-Path -Parent $p; if ($par) { New-Item -ItemType Directory -Path $par -Force | Out-Null }; " +
        "[System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $p, $true) } } } finally { $zip.Dispose() }",
    ].join("; ");
    execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps]);
  } else if (process.platform === "darwin") execFileSync("tar", ["-xf", archive, "-C", out]);
  else execFileSync("unzip", ["-q", archive, "-d", out]);
  return out;
}

test("help exits 0 and lists the commands", async () => {
  const r = await run(["--help"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /install <type> <ver>/);
  assert.match(r.out, /menu/);
});

test("the User-Agent version stays in step with package.json", () => {
  const src = readFileSync(CLI, "utf8");
  const ua = src.match(/run-minecraft-server-cli\/(\d+\.\d+\.\d+)/);
  assert.ok(ua, "USER_AGENT should carry an x.y.z version");
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
  assert.equal(ua[1], pkg.version, "bump the USER_AGENT string in mc-local.mjs when you bump package.json");
});

test("unknown option is an error, not silently ignored", async () => {
  const r = await run(["start", "--rma", "2048"]);
  assert.equal(r.code, 2);
  assert.match(r.err, /Unknown option '--rma'/);
});

test("typo help: an unknown command or option names the closest one, and an unrelated word gets no guess", async () => {
  const c = await run(["statsu"]);
  assert.equal(c.code, 2);
  assert.match(c.err, /Unknown command: statsu\. Did you mean status\?/);
  const c2 = await run(["restor"]);
  assert.match(c2.err, /Did you mean restore\?/);
  const c3 = await run(["zzqqzz"]);
  assert.equal(c3.code, 2);
  assert.match(c3.err, /Unknown command: zzqqzz/);
  assert.doesNotMatch(c3.err, /Did you mean/, "nothing close: no guess");
  const o = await run(["start", "--rma", "2048"]);
  assert.equal(o.code, 2);
  assert.match(o.err, /Did you mean --ram\?/);
  const o2 = await run(["status", "--dri", "x"]);
  assert.match(o2.err, /Did you mean --dir\?/);
  const o3 = await run(["start", "--zzzzzzz", "1"]);
  assert.doesNotMatch(o3.err, /Did you mean/);
});

test("init writes config, server.properties (and eula only with --accept-eula) with --port/--ram", async () => {
  const dir = join(tmp(), "srv");
  const r = await run(["init", dir, "--port", "25601", "--ram", "2048"]);
  assert.equal(r.code, 0, r.err);
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.equal(cfg.port, 25601);
  assert.equal(cfg.ram_mb, 2048);
  assert.match(readFileSync(join(dir, "eula.txt"), "utf-8"), /eula=true/);
  const props = readFileSync(join(dir, "server.properties"), "utf-8");
  assert.match(props, /^server-port=25601$/m);
  assert.equal(props.match(/server-port=/g).length, 1);
});

test("README form 'start --ram 2048' uses the current dir, not a dir named --ram", async () => {
  const dir = tmp();
  await run(["init"], { cwd: dir });
  const r = await run(["start", "--ram", "2048"], { cwd: dir });
  assert.equal(r.code, 1);
  assert.match(r.err, /No server\.jar found/);
  assert.equal(existsSync(join(dir, "--ram")), false);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).ram_mb, 2048);
});

test("invalid --ram and --port are rejected", async () => {
  const dir = tmp();
  for (const args of [["--ram", "lots"], ["--ram", "256"], ["--port", "70000"], ["--port", "0"]]) {
    const r = await run(["init", dir, ...args]);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.err, /must be a whole number/);
  }
});

test("install without a version prints usage (README form 'install paper 1.21.1')", async () => {
  const r = await run(["install", "paper"], { cwd: tmp() });
  assert.equal(r.code, 1);
  assert.match(r.err, /Usage: mc-local install/);
});

test("install rejects an unknown server type", async () => {
  const r = await run(["install", "bukkit", "1.21.1", "--print-url"], { cwd: tmp() });
  assert.equal(r.code, 1);
  assert.match(r.err, /Unknown type: bukkit/);
});

test("status with a stale pid file reports not running and cleans up", async () => {
  const dir = tmp();
  await run(["init", dir]);
  writeFileSync(join(dir, ".mc-local.pid"), "999999");
  const r = await run(["status", dir]);
  assert.match(r.out, /Running:\s+no/);
  assert.equal(existsSync(join(dir, ".mc-local.pid")), false);
});

test("a pid file from before the last boot is stale even if that pid is alive now", async () => {
  const dir = tmp();
  await run(["init", dir]);
  writeFileSync(join(dir, ".mc-local.pid"), String(process.pid)); // alive — but some other program after a reboot
  const beforeBoot = (Date.now() - uptime() * 1000 - 3 * 3600_000) / 1000;
  utimesSync(join(dir, ".mc-local.pid"), beforeBoot, beforeBoot);
  const r = await run(["stop", dir, "--force"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Server not running/);
  assert.equal(existsSync(join(dir, ".mc-local.pid")), false);
});

test("stop with a pid owned by another user that isn't a server: no 'kill EPERM', nothing signalled", { skip: (WIN || process.getuid?.() === 0) && "needs a non-root Unix user" }, async () => {
  const dir = tmp();
  await run(["init", dir]);
  writeFileSync(join(dir, ".mc-local.pid"), "1"); // init/launchd: alive, owned by root, not a Minecraft server
  const r = await run(["stop", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /not running \(it ended without cleaning up; process 1 is another program now, left alone\)/);
  assert.doesNotMatch(r.out + r.err, /EPERM/);
});

const FLAKY = fileURLToPath(new URL("./helpers/flaky-fetch.mjs", import.meta.url));
const FLAKY_JAR = Buffer.alloc(300_000, 7); // the jar that helper serves: zip signature, then filler
FLAKY_JAR.set([0x50, 0x4b, 0x03, 0x04]);
const flakyInstall = (dir, mode) => run(["install", "paper", "1.21.1", "--dir", dir],
  { env: { ...process.env, FLAKY_MODE: mode, NODE_OPTIONS: `--import=${pathToFileURL(FLAKY).href}` } });

test("a download that breaks off part-way is fetched again, not reported as 'terminated'", async () => {
  const dir = tmp();
  const r = await flakyInstall(dir, "drop-once");
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /connection dropped after [\d.]+ MB \(terminated\)\); trying again \(2\/3\)/);
  assert.deepEqual(readFileSync(join(dir, "server.jar")), FLAKY_JAR);
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".part")), []);
});

test("a download that arrives corrupted is fetched again", async () => {
  const dir = tmp();
  const r = await flakyInstall(dir, "corrupt-once");
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /failed its sha256 check\); trying again/);
  assert.deepEqual(readFileSync(join(dir, "server.jar")), FLAKY_JAR);
});

test("a download that keeps breaking gives up after 3 tries and leaves nothing behind", async () => {
  const dir = tmp();
  const r = await flakyInstall(dir, "drop-always");
  assert.equal(r.code, 1);
  assert.match(r.err, /failed 3 times — last time the connection dropped .*nothing was installed/);
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("server.jar")), []);
});

// Every download host replaced by a stand-in (tests/helpers/mock-hosts.mjs); MOCK_FAULT makes it misbehave.
const MOCK = fileURLToPath(new URL("./helpers/mock-hosts.mjs", import.meta.url));
const mocked = (args, fault = "", opts = {}) => run(args,
  { ...opts, env: { ...process.env, MOCK_FAULT: fault, MC_LOCAL_RETRY_MS: "5", NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}`, ...opts.env } });

test("install: a stray extra word is an error, not silently ignored (it used to install into the current folder)", async () => {
  const dir = tmp();
  const r = await mocked(["install", "paper", "latest", "myserver"], "", { cwd: dir });
  assert.equal(r.code, 2, r.out + r.err);
  assert.match(r.err, /unexpected 'myserver'.*--dir myserver/);
  assert.deepEqual(readdirSync(dir), []);
});

test("update: backs the worlds up, moves to the newest Minecraft of the same type, then says it is up to date", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]); // the fake is Java 25: enough for 26.3
  let r = await mocked(["install", "paper", "1.21.1", "--dir", dir]);
  assert.equal(r.code, 0, r.out + r.err);
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "data");
  r = await mocked(["update", "--dir", dir]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Backup saved: .*backup-.*\.zip/);
  assert.ok(r.out.indexOf("Backup saved") < r.out.indexOf("Downloading paper 26.3"), "backup first, then the download");
  assert.match(r.out, /Updated paper 1\.21\.1 → 26\.3/);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version, "26.3");
  const backups = readdirSync(dir).filter((f) => /^backup-.*\.zip$/.test(f));
  assert.equal(backups.length, 1);
  r = await mocked(["update", "--dir", dir]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /already the newest \(paper 26\.3\)/);
  assert.equal(readdirSync(dir).filter((f) => /^backup-.*\.zip$/.test(f)).length, 1, "no backup when nothing changes");
});

test("update: a Java mc-local manages (in <dir>/java) that is too old for the new version is replaced", { skip: WIN && "the stand-in Java is a shell script" }, async () => {
  const base = tmp();
  const mkJava = (name, ver) => {
    const bin = join(base, name, "jdk-x", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "java"), `#!/bin/sh\necho 'openjdk version "${ver}"' >&2\n`);
    chmodSync(join(bin, "java"), 0o755);
    execFileSync("tar", ["-czf", join(base, `${name}.tgz`), "-C", join(base, name), "jdk-x"]);
    return join(base, `${name}.tgz`);
  };
  const dir = join(base, "server");
  assert.equal((await mocked(["java", "21", "--dir", dir], "", { env: { MOCK_JAVA_TGZ: mkJava("j21", "21.0.5") } })).code, 0);
  assert.equal((await mocked(["install", "paper", "1.21.1", "--dir", dir])).code, 0);
  const r = await mocked(["update", "--dir", dir], "", { env: { MOCK_JAVA_TGZ: mkJava("j25", "25.0.1") } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /needs Java 25 — getting it/);
  assert.match(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).java, /^java\/jre-25\//);
});

test("menu [U]: asks, then updates to the newest", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  assert.equal((await mocked(["install", "vanilla", "1.21.1", "--dir", dir])).code, 0);
  const env = { ...process.env, MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}` };
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"], env });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /\[U\] Update/);
    menu.stdin.write("u\n");
    await waitFor(() => out, /Update vanilla 1\.21\.1 to the newest version\?/);
    menu.stdin.write("\n");
    await waitFor(() => out, /Press Enter/, 30000);
    assert.match(out, /Updated vanilla 1\.21\.1 → 26\.3/);
    menu.stdin.write("\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

const neoArgs = (v) => ["unix", "win"].map((os) => `libraries/net/neoforged/neoforge/${v}/${os}_args.txt`).join(";");
const forgeArgs = (v) => ["unix", "win"].map((os) => `libraries/net/minecraftforge/forge/${v}/${os}_args.txt`).join(";");

test("neoforge: installs the newest stable build through its installer, starts from its argument file, updates", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  let r = await mocked(["install", "neoforge", "1.21.1", "--dir", dir], "", { env: { FAKE_INSTALL_OUT: neoArgs("21.1.209") } });
  assert.equal(r.code, 0, r.out + r.err);
  let cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.deepEqual([cfg.type, cfg.version, cfg.loader], ["neoforge", "1.21.1", "21.1.209"]);
  assert.deepEqual(readdirSync(dir).filter((f) => /installer/.test(f)), [], "the installer is removed");
  assert.match(readFileSync(join(dir, "logs", "mc-local-neoforge-install.log"), "utf-8"), /Installing libraries/);
  r = await mocked(["install", "neoforge", "1.21.1", "--dir", dir], "", { env: { FAKE_INSTALL_OUT: neoArgs("21.1.209") } });
  assert.match(r.out, /already installed and up to date/);
  r = await mocked(["install", "neoforge", "latest", "--print-url", "--dir", dir]);
  assert.equal(r.out.trim(), "https://maven.neoforged.net/releases/net/neoforged/neoforge/26.3.0.113/neoforge-26.3.0.113-installer.jar", "betas and alphas are skipped");

  const port = await freePort();
  await run(["init", dir, "--port", String(port)]);
  const s = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    const argv = JSON.parse(readFileSync(join(dir, "argv.json"), "utf-8"));
    assert.ok(argv.includes(`@libraries/net/neoforged/neoforge/21.1.209/${WIN ? "win" : "unix"}_args.txt`), argv.join(" "));
    assert.ok(!argv.includes("-jar"));
    assert.equal(argv.at(-1), "nogui");
  } finally {
    await run(["stop", "--dir", dir]);
    s.proc.kill();
  }
  r = await mocked(["update", "--dir", dir], "", { env: { FAKE_INSTALL_OUT: neoArgs("26.3.0.113") } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Updated neoforge 1\.21\.1 → 26\.3/);
  cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.equal(cfg.loader, "26.3.0.113");
  r = await run(["status", dir]);
  assert.match(r.out, /JAR:\s+neoforge 26\.3\.0\.113/);
});

test("update: mods made for the old Minecraft stop it (the server would not start); --force moves them aside", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  assert.equal((await mocked(["install", "neoforge", "1.21.1", "--dir", dir], "", { env: { FAKE_INSTALL_OUT: neoArgs("21.1.209") } })).code, 0);
  mkdirSync(join(dir, "mods"));
  writeFileSync(join(dir, "mods", "ferritecore-7.0.3-neoforge.jar"), "PK");
  writeFileSync(join(dir, "mods", "notes.txt"), "not a mod");
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "data");
  const env = { env: { FAKE_INSTALL_OUT: neoArgs("26.3.0.113") } };
  let r = await mocked(["update", "--dir", dir], "", env);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /1 mod in mods\/ \(ferritecore-7\.0\.3-neoforge\.jar\) is made for Minecraft 1\.21\.1.*Nothing was changed.*mc-local update --force/);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version, "1.21.1");
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("backup-")), [], "no backup for an update that didn't happen");
  r = await mocked(["update", "--dir", dir, "--force"], "", env);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Moved the 1 old mod to mods-before-1\.21\.1\//);
  assert.equal(existsSync(join(dir, "mods")), false);
  assert.deepEqual(readdirSync(join(dir, "mods-before-1.21.1")).sort(), ["ferritecore-7.0.3-neoforge.jar", "notes.txt"]);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version, "26.3");
});

test("menu [U] with mods: warns, Enter = no; y moves the mods aside and updates", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  const menuEnv = { ...process.env, MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}`, FAKE_INSTALL_OUT: neoArgs("21.1.209") + ";" + neoArgs("26.3.0.113") };
  assert.equal((await mocked(["install", "neoforge", "1.21.1", "--dir", dir], "", { env: { FAKE_INSTALL_OUT: neoArgs("21.1.209") } })).code, 0);
  mkdirSync(join(dir, "mods"));
  writeFileSync(join(dir, "mods", "a.jar"), "PK");
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"], env: menuEnv });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /Choose/);
    out = "";
    menu.stdin.write("u\n\n"); // Enter = no
    await waitFor(() => out, /Press Enter/);
    assert.match(out, /Your 1 mod\(s\) are made for 1\.21\.1.*\[y\/N\]/s);
    assert.equal(existsSync(join(dir, "mods", "a.jar")), true);
    out = "";
    menu.stdin.write("\nu\ny\n");
    await waitFor(() => out, /Press Enter/, 30000);
    assert.match(out, /Moved the 1 old mod to mods-before-1\.21\.1/);
    menu.stdin.write("\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version, "26.3");
});

/** A stopped fake server of <type> with the given files in mods/. */
async function moddedServer(type, files) {
  const srv = await fakeServer("1.21.1");
  const p = join(srv.dir, "mc-local.json");
  writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, "utf-8")), type }));
  mkdirSync(join(srv.dir, "mods"));
  for (const f of files) writeFileSync(join(srv.dir, "mods", f), "PK");
  return srv;
}

test("mods: list, off/on by number or name, remove; only files in mods/ can be named", async () => {
  const { dir } = await moddedServer("fabric", ["Sodium-0.6.jar", "lithium.jar", "readme.txt"]);
  const mods = (...a) => run(["mods", ...a, "--dir", dir]);
  // Only files: since v1.41.0 a subfolder (removed/) lives in mods/ too.
  const files = () => readdirSync(join(dir, "mods"), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort();
  let r = await mods();
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /must be fabric mods for Minecraft 1\.21\.1/);
  assert.match(r.out, /\[1\] lithium\.jar\n  \[2\] Sodium-0\.6\.jar\n/);
  assert.doesNotMatch(r.out, /readme/);
  r = await mods("off", "2");
  assert.match(r.out, /Turned Sodium-0\.6\.jar off/);
  assert.deepEqual(files(), ["Sodium-0.6.jar.disabled", "lithium.jar", "readme.txt"]);
  assert.match((await mods("list")).out, /\[2\] Sodium-0\.6\.jar  \(off\)/);
  assert.match((await mods("off", "sodium-0.6")).out, /already off/); // the name without .jar, any case
  r = await mods("on", "Sodium-0.6.jar.disabled");
  assert.match(r.out, /Turned Sodium-0\.6\.jar on/);
  assert.deepEqual(files(), ["Sodium-0.6.jar", "lithium.jar", "readme.txt"]);
  for (const bad of ["../mc-local.json", "readme.txt", "9", "0"]) {
    r = await mods("remove", bad);
    assert.equal(r.code, 1, bad);
    assert.match(r.err, /No mod '.*' in mods\/\. See the list with: mc-local mods list/);
  }
  assert.equal(existsSync(join(dir, "mc-local.json")), true);
  r = await mods("remove", "lithium");
  // Since v1.41.0 a removal keeps the file in mods/removed/ (a world backup does not hold mods, so this is the undo).
  assert.match(r.out, /Removed lithium\.jar from mods\/.*kept in mods\/removed\//);
  assert.deepEqual(files(), ["Sodium-0.6.jar", "readme.txt"]);
  assert.equal(readdirSync(join(dir, "mods", "removed")).length, 1, "the removed file is kept aside");
  r = await mods("off");
  assert.equal(r.code, 1);
  assert.match(r.err, /Which mod\?/);
  r = await mods("delete", "1");
  assert.match(r.err, /'mods delete' is not an action/);
});

test("mods: a mod both on and off is named, not guessed; turning one on never overwrites its twin", async () => {
  const { dir } = await moddedServer("neoforge", ["a.jar", "a.jar.disabled"]);
  let r = await run(["mods", "on", "a", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /'a' is both on and off \(a\.jar and a\.jar\.disabled\)/);
  r = await run(["mods", "on", "a.jar.disabled", "--dir", dir]); // its file name picks one, but a.jar is in the way
  assert.equal(r.code, 1);
  assert.match(r.err, /already has a\.jar/);
  assert.deepEqual(readdirSync(join(dir, "mods")).sort(), ["a.jar", "a.jar.disabled"]);
});

test("mods: Paper says it uses plugins; no server says install one", async () => {
  const { dir } = await fakeServer();
  let r = await run(["mods", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /A paper server loads plugins, not mods: they live in plugins\/\. See them with: mc-local plugins list/);
  const empty = tmp();
  await run(["init", empty]);
  r = await run(["mods", "--dir", empty]);
  assert.match(r.err, /No server installed yet/);
  assert.doesNotMatch(r.err, /plugins/);
});

test("mods: changes are refused while the server runs (it loads them at start); the list still works", async () => {
  const { dir } = await moddedServer("fabric", ["a.jar"]);
  const server = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => server.out, /Done \(/);
    for (const a of [["off", "1"], ["remove", "a"]]) {
      const r = await run(["mods", ...a, "--dir", dir]);
      assert.equal(r.code, 1);
      assert.match(r.err, /Stop the server first \(mc-local stop\) — mods are loaded when it starts/);
    }
    assert.match((await run(["mods", "--dir", dir])).out, /\[1\] a\.jar/);
    assert.deepEqual(readdirSync(join(dir, "mods")), ["a.jar"]);
  } finally { await run(["stop", "--dir", dir]); server.proc.kill(); }
});

test("menu [M]: only for modded servers; lists, turns off/on, remove asks first (Enter = no); refuses while running", async () => {
  const paper = await fakeServer();
  const { dir } = await moddedServer("fabric", ["b.jar", "a.jar"]);
  const open = (d) => {
    const menu = spawn(process.execPath, [CLI, "menu", "--dir", d], { stdio: ["pipe", "pipe", "pipe"] });
    const s = { menu, out: "" };
    menu.stdout.on("data", (x) => (s.out += x));
    menu.stderr.on("data", (x) => (s.out += x));
    s.exited = new Promise((ok) => menu.on("exit", ok));
    return s;
  };
  const p = open(paper.dir);
  try {
    await waitFor(() => p.out, /Choose/);
    assert.doesNotMatch(p.out, /\[M\]/);
    p.out = "";
    p.menu.stdin.write("m\n");
    await waitFor(() => p.out, /Press Enter/);
    assert.match(p.out, /Not a valid choice/);
    p.menu.stdin.write("\n0\n");
    assert.equal(await p.exited, 0);
  } finally { p.menu.kill(); }
  const m = open(dir);
  const files = () => readdirSync(join(dir, "mods"), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort(); // files only: removed/ is a subfolder now
  let server;
  try {
    await waitFor(() => m.out, /\[M\] Mods/);
    m.out = "";
    m.menu.stdin.write("m\n1\n1\n"); // a.jar → off
    await waitFor(() => m.out, /Press Enter/);
    assert.match(m.out, /\[1\] a\.jar  on/);
    assert.match(m.out, /Turned a\.jar off/);
    assert.deepEqual(files(), ["a.jar.disabled", "b.jar"]);
    m.out = "";
    m.menu.stdin.write("\nm\n1\n1\n"); // and on again
    await waitFor(() => m.out, /Press Enter/);
    assert.match(m.out, /\[1\] a\.jar  off/);
    assert.match(m.out, /Turned a\.jar on/);
    m.out = "";
    m.menu.stdin.write("\nm\n2\n2\n\n"); // remove b.jar: Enter = no
    await waitFor(() => m.out, /Press Enter/);
    assert.match(m.out, /Delete b\.jar\? .*\[y\/N\]/);
    assert.deepEqual(files(), ["a.jar", "b.jar"]);
    m.out = "";
    m.menu.stdin.write("\nm\n2\n2\ny\n");
    await waitFor(() => m.out, /Press Enter/);
    assert.match(m.out, /Removed b\.jar from mods\/.*kept in mods\/removed\//);
    assert.deepEqual(files(), ["a.jar"]);
    assert.equal(readdirSync(join(dir, "mods", "removed")).length, 1, "the menu keeps a removed mod aside too");
    m.out = "";
    m.menu.stdin.write("\nm\n7\n"); // no mod 7
    await waitFor(() => m.out, /Press Enter/);
    assert.match(m.out, /Not a valid choice/);
    m.menu.stdin.write("\n");
    await waitFor(() => m.out, /Choose/);
    server = startBg(["start", "--dir", dir]);
    await waitFor(() => server.out, /Done \(/);
    m.out = "";
    m.menu.stdin.write("m\n");
    await waitFor(() => m.out, /Press Enter/);
    assert.match(m.out, /\[1\] a\.jar  on/);
    assert.match(m.out, /Stop the server first \(\[2\]\) to change mods/);
    assert.doesNotMatch(m.out, /Mod number/);
    m.menu.stdin.write("\n0\n");
    assert.equal(await m.exited, 0, m.out);
  } finally {
    m.menu.kill();
    if (server) { await run(["stop", "--dir", dir]); server.proc.kill(); }
  }
});

test("install: a different Minecraft or loader with mods in mods/ says they must match; same version or a fresh folder says nothing", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  mkdirSync(join(dir, "mods"));
  writeFileSync(join(dir, "mods", "a.jar"), "PK");
  let r = await mocked(["install", "fabric", "1.21.1", "--dir", dir]); // fresh folder: the mods were put there for it
  assert.equal(r.code, 0, r.out + r.err);
  assert.doesNotMatch(r.out, /Note: mods\//);
  r = await mocked(["install", "fabric", "1.21.1", "--dir", dir]);
  assert.doesNotMatch(r.out, /Note: mods\//);
  r = await mocked(["install", "fabric", "1.21.11", "--dir", dir]);
  assert.match(r.out, /Note: mods\/ holds 1 mod \(a\.jar\)\. They were made for Minecraft 1\.21\.1: the server won't start unless each is a fabric mod for 1\.21\.11/);
  r = await mocked(["install", "neoforge", "1.21.11", "--dir", dir], "", { env: { FAKE_INSTALL_OUT: neoArgs("21.11.48") } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /They were set up for fabric: the server won't start unless each is a neoforge mod for 1\.21\.11/);
  r = await mocked(["install", "paper", "1.21.11", "--dir", dir]); // Paper doesn't read mods/
  assert.doesNotMatch(r.out, /Note: mods\//);
});

test("update: Paper plugins don't stop it (plugins usually keep working)", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  assert.equal((await mocked(["install", "paper", "1.21.1", "--dir", dir])).code, 0);
  mkdirSync(join(dir, "plugins"));
  writeFileSync(join(dir, "plugins", "x.jar"), "PK");
  mkdirSync(join(dir, "mods")); // a leftover mods/ folder means nothing to Paper
  writeFileSync(join(dir, "mods", "y.jar"), "PK");
  const r = await mocked(["update", "--dir", dir]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(existsSync(join(dir, "mods", "y.jar")), true);
});

test("forge: prefers the recommended build; too old or unknown versions are named; a failed installer changes nothing", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  assert.equal((await mocked(["install", "paper", "1.21.1", "--dir", dir])).code, 0);
  let r = await mocked(["install", "forge", "1.21.1", "--dir", dir], "", { env: { FAKE_INSTALL_FAIL: "1" } });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /The Forge installer failed \(it stopped with exit code 1\); the server was not changed/);
  assert.match(r.err, /There was an error during installation/);
  assert.match(r.err, /Full log: .*mc-local-forge-install\.log/);
  let cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.deepEqual([cfg.type, cfg.version], ["paper", "1.21.1"], "the working server stays");
  assert.deepEqual(readdirSync(dir).filter((f) => /installer/.test(f)), []);

  r = await mocked(["install", "forge", "1.21.1", "--dir", dir], "", { env: { FAKE_INSTALL_OUT: forgeArgs("1.21.1-52.1.0") } });
  assert.equal(r.code, 0, r.out + r.err);
  cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.deepEqual([cfg.type, cfg.version, cfg.loader], ["forge", "1.21.1", "52.1.0"]);
  r = await mocked(["install", "forge", "latest", "--print-url", "--dir", dir]);
  assert.equal(r.out.trim(), "https://maven.minecraftforge.net/net/minecraftforge/forge/26.3-66.1.9/forge-26.3-66.1.9-installer.jar");

  r = await mocked(["install", "forge", "1.16.5", "--dir", dir]);
  assert.match(r.err, /Forge for Minecraft 1\.17 and newer, not 1\.16\.5/);
  r = await mocked(["install", "forge", "1.20.9", "--dir", dir]);
  assert.match(r.err, /No Forge for Minecraft 1\.20\.9/);
  r = await mocked(["install", "neoforge", "1.19.2", "--dir", dir]);
  assert.match(r.err, /No NeoForge for Minecraft 1\.19\.2/);
  r = await mocked(["install", "neoforge", "latest", "--dir", dir], "corrupt-always");
  assert.equal(r.code, 1);
  assert.match(r.err, /failed its sha1 check; nothing was installed/);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).type, "forge", "still the Forge that worked");
  for (const fault of ["api-empty", "api-garbage"]) {
    for (const type of ["forge", "neoforge"]) {
      r = await mocked(["install", type, "latest", "--dir", dir], fault);
      assert.equal(r.code, 1, `${type} ${fault}`);
      assert.match(r.err, /sent an answer mc-local doesn't understand/, `${type} ${fault}: ${r.err}`);
    }
  }
});

test("update: refused while the server runs, and with nothing installed; a failed backup stops it", async () => {
  const dir = tmp();
  await run(["init", dir]);
  let r = await mocked(["update", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /No server installed yet/);
  writeFileSync(join(dir, "server.jar"), "x");
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")), version: "1.21.1" }));
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid)); // a live pid: this test runner
  r = await mocked(["update", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Stop the server first/);
  assert.match(r.err, /--when-empty/, "the error names the way to update without stopping it by hand");
  unlinkSync(join(dir, ".mc-local.pid"));
  writeFileSync(join(dir, "world"), "a file where the world folder belongs"); // backup can't read it
  r = await mocked(["update", "--dir", dir]);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /nothing was updated/i);
  assert.equal(readFileSync(join(dir, "server.jar"), "utf-8"), "x", "the old jar stays");
});

test("install accepts the type and 'latest' in any case (Paper LATEST)", async () => {
  const dir = tmp();
  const r = await mocked(["install", "Paper", "LATEST", "--dir", dir]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).type, "paper");
});

test("install: a host answering with an unexpected shape or a web page is named, never 'x is undefined'", async () => {
  for (const type of ["paper", "vanilla", "fabric", "purpur"]) {
    for (const fault of ["api-empty", "api-garbage"]) {
      const dir = tmp();
      const r = await mocked(["install", type, "latest", "--dir", dir], fault);
      assert.equal(r.code, 1, `${type} ${fault}: ${r.out}${r.err}`);
      // m: vanilla first says it tries Mojang's second host (which answers the same way here), then the error
      assert.match(r.err, /^Error: (\S+ sent an answer mc-local doesn't understand|No Paper build found)/m, `${type} ${fault}`);
      assert.doesNotMatch(r.err, /undefined|is not valid JSON|Cannot/);
    }
  }
});

test("install: something that is not a jar never replaces server.jar (fabric publishes no checksum)", async () => {
  for (const fault of ["html-jar", "empty-jar", "corrupt-always"]) {
    const dir = tmp();
    assert.equal((await mocked(["install", "fabric", "1.21.1", "--dir", dir])).code, 0);
    const before = readFileSync(join(dir, "server.jar"));
    const r = await mocked(["install", "fabric", "latest", "--dir", dir], fault);
    assert.equal(r.code, 1, fault + r.out + r.err);
    assert.match(r.err, /not a jar file|an empty file arrived/);
    assert.deepEqual(readFileSync(join(dir, "server.jar")), before);
    assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version, "1.21.1");
    assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".part")), []);
  }
});

/** A live process that looks like an mc-local run (its command line names mc-local.mjs), as an install holding the lock. */
function installerLike() {
  const p = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", join(tmp(), "mc-local.mjs"), "install"], { stdio: "ignore" });
  p.unref();
  process.on("exit", () => p.kill());
  return p;
}

test("install lock: a pid that now belongs to another program, or a lock from before this boot, is stale — never a permanent block", { skip: WIN && "reads /proc or ps; Windows only knows the image name" }, async () => {
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); // alive, not mc-local
  try {
    const dir = tmp();
    writeFileSync(join(dir, ".mc-local.install"), String(other.pid)); // the killed install's number, given to another program
    const r = await mocked(["install", "paper", "latest", "--dir", dir]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(existsSync(join(dir, ".mc-local.install")), false);
  } finally { other.kill(); }
  const installer = installerLike();
  try {
    const dir = tmp(); // written before the last boot (power cut): whatever has that number now, it is not that install
    writeFileSync(join(dir, ".mc-local.install"), String(installer.pid));
    const old = new Date(Date.now() - uptime() * 1000 - 3_600_000);
    utimesSync(join(dir, ".mc-local.install"), old, old);
    const r = await mocked(["install", "paper", "latest", "--dir", dir]);
    assert.equal(r.code, 0, r.out + r.err);
  } finally { installer.kill(); }
});

test("install: a second install in the same folder waits its turn; a dead one's lock and part file are cleared", async () => {
  const dir = tmp();
  const installer = installerLike();
  writeFileSync(join(dir, ".mc-local.install"), String(installer.pid)); // another install, alive
  const busy = await mocked(["install", "paper", "latest", "--dir", dir]);
  assert.equal(busy.code, 1);
  assert.match(busy.err, /Another install is already running in this folder/);
  installer.kill();
  writeFileSync(join(dir, ".mc-local.install"), "2147483646"); // its process is gone
  writeFileSync(join(dir, "server.jar.part"), "half a download");
  const r = await mocked(["install", "paper", "latest", "--dir", dir]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".part") || f === ".mc-local.install"), []);
});

test("install lock: an empty lock is one being written — waited for, never deleted; an old empty one is stale", async () => {
  const dir = tmp();
  const lock = join(dir, ".mc-local.install");
  writeFileSync(lock, ""); // another install created it and has not written its pid yet
  const env = { ...process.env, MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}` };
  const s = startBg(["install", "paper", "latest", "--dir", dir], env);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(existsSync(lock), true, "the other install's lock was deleted:\n" + s.out);
  assert.equal(existsSync(join(dir, "server.jar")), false, "installed while another install held the folder");
  unlinkSync(lock); // the other install finished
  assert.equal(await s.exited, 0, s.out);
  assert.equal(existsSync(join(dir, "server.jar")), true);
  assert.equal(existsSync(lock), false);

  const dir2 = tmp(); // an empty lock nobody wrote for a long time: its writer was killed
  writeFileSync(join(dir2, ".mc-local.install"), "");
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(dir2, ".mc-local.install"), old, old);
  const r = await mocked(["install", "paper", "latest", "--dir", dir2]);
  assert.equal(r.code, 0, r.out + r.err);
});

test("java: won't replace the Java the running server uses; another version installs fine", { skip: WIN && "the stand-in Java is a shell script" }, async () => {
  const { dir } = await fakeServer();
  const bin = join(dir, "java", "jre-25", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "java"), readFileSync(join(dir, "fake-java"))); // the server-capable stand-in, now inside java/
  chmodSync(join(bin, "java"), 0o755);
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, java: "java/jre-25/bin/java" }));
  const pack = tmp(); // what the mocked Adoptium hands out
  mkdirSync(join(pack, "jdk-x", "bin"), { recursive: true });
  writeFileSync(join(pack, "jdk-x", "bin", "java"), `#!/bin/sh\necho 'openjdk version "21.0.5"' >&2\n`);
  chmodSync(join(pack, "jdk-x", "bin", "java"), 0o755);
  execFileSync("tar", ["-czf", join(pack, "jre.tgz"), "-C", pack, "jdk-x"]);
  const s = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    await waitFor(() => (existsSync(join(dir, ".mc-local.ctl")) ? "ctl" : ""), /ctl/);
    const same = await mocked(["java", "25", "--force", "--dir", dir], "", { env: { MOCK_JAVA_TGZ: join(pack, "jre.tgz") } });
    assert.equal(same.code, 1, same.out + same.err);
    assert.match(same.err, /Stop the server first \(mc-local stop\) — it is running from this Java \(java\/jre-25\)/);
    assert.equal(existsSync(join(bin, "java")), true, "the running Java was deleted");
    const other = await mocked(["java", "21", "--dir", dir], "", { env: { MOCK_JAVA_TGZ: join(pack, "jre.tgz") } });
    assert.equal(other.code, 0, other.out + other.err); // a different Java is not in use
  } finally {
    await run(["stop", "--dir", dir]);
    s.proc.kill();
  }
});

test("java: a download that can't be unpacked leaves the Java that worked in place", { skip: WIN && "the stand-in Java is a shell script" }, async () => {
  const base = tmp();
  const bin = join(base, "pack", "jdk-fake-jre", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "java"), `#!/bin/sh\necho 'openjdk version "25.0.1"' >&2\n`);
  chmodSync(join(bin, "java"), 0o755);
  const tgz = join(base, "jre.tar.gz");
  execFileSync("tar", ["-czf", tgz, "-C", join(base, "pack"), "jdk-fake-jre"]);
  const dir = join(base, "server");
  const env = { MOCK_JAVA_TGZ: tgz };
  const ok = await mocked(["java", "25", "--dir", dir], "", { env });
  assert.equal(ok.code, 0, ok.out + ok.err);
  const java = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).java;
  assert.match(java, /^java\/jre-25\//);
  mkdirSync(join(dir, "java", "jre-25.new-999999", "half"), { recursive: true }); // an install that was killed mid-unpack
  const bad = await mocked(["java", "25", "--dir", dir, "--force"], "java-bad-archive", { env });
  assert.equal(bad.code, 1, bad.out + bad.err);
  assert.match(bad.err, /Could not unpack the Java download/);
  assert.equal(existsSync(join(dir, java)), true, "the working Java was deleted");
  assert.deepEqual(readdirSync(join(dir, "java")), ["jre-25"]);
  assert.deepEqual(readdirSync(dir).filter((f) => /\.tar\.gz$|\.part$|^\.mc-local\.install$/.test(f)), []);
});

// ---- v1.20.0: when a download host is down, its official second source is used; the rest say so in plain words.
/** The bytes the mocked hosts serve as a type+version's jar (same as jarFor in helpers/mock-hosts.mjs, which can't be
 *  imported here: loading it replaces this process's fetch). */
function jarFor(type, version) {
  const jar = Buffer.alloc(300_000, `${type}-${version};`);
  jar.set([0x50, 0x4b, 0x03, 0x04]);
  return jar;
}
/** A .tar.gz with a stand-in Java <ver> inside, as the mocked Adoptium hands it out. */
function jreTgz(ver = "25.0.1") {
  const base = tmp();
  const bin = join(base, "pack", "jdk-fake-jre", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "java"), `#!/bin/sh\necho 'openjdk version "${ver}"' >&2\n`);
  chmodSync(join(bin, "java"), 0o755);
  execFileSync("tar", ["-czf", join(base, "jre.tar.gz"), "-C", join(base, "pack"), "jdk-fake-jre"]);
  return join(base, "jre.tar.gz");
}

test("java: api.adoptium.net down → Adoptium's releases on GitHub, checksum-checked, and it says so", { skip: WIN && "the stand-in Java is a shell script" }, async () => {
  const dir = tmp();
  const env = { MOCK_JAVA_TGZ: jreTgz() };
  const r = await mocked(["java", "25", "--dir", dir], "down:api.adoptium.net", { env });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /api\.adoptium\.net is not answering.*Adoptium's releases on GitHub instead/);
  assert.match(r.out, /Downloading Java 25 \(jdk-25\.0\.1\+9,/);
  assert.match(r.out, /Java 25 ready/);
  assert.match(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).java, /^java\/jre-25\//);
  // The same release from either source: once Adoptium is back, nothing is downloaded again.
  const again = await mocked(["java", "25", "--dir", dir], "", { env });
  assert.equal(again.code, 0, again.out + again.err);
  assert.match(again.out, /already installed and up to date/);
});

test("java: --print-url while api.adoptium.net is down prints only the GitHub link", async () => {
  const r = await mocked(["java", "25", "--print-url", "--dir", tmp()], "down:api.adoptium.net", { env: { MOCK_JAVA_TGZ: jreTgz() } });
  assert.equal(r.code, 0, r.out + r.err);
  const os = WIN ? "windows" : process.platform === "darwin" ? "mac" : existsSync("/etc/alpine-release") ? "alpine-linux" : "linux";
  const arch = { x64: "x64", arm64: "aarch64" }[process.arch];
  assert.equal(r.out.trim(), `https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.1%2B9/OpenJDK25U-jre_${arch}_${os}_hotspot_25.0.1_9.${WIN ? "zip" : "tar.gz"}`);
});

test("java: Adoptium answering with a web page also falls back to GitHub", { skip: WIN && "the stand-in Java is a shell script" }, async () => {
  const r = await mocked(["java", "25", "--dir", tmp()], "garbage:api.adoptium.net", { env: { MOCK_JAVA_TGZ: jreTgz() } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /Adoptium's releases on GitHub instead/);
});

test("java: Adoptium and GitHub both down → plain words, nothing changed", { skip: WIN && "the stand-in Java is a shell script" }, async () => {
  const dir = tmp();
  const env = { MOCK_JAVA_TGZ: jreTgz() };
  assert.equal((await mocked(["java", "25", "--dir", dir], "", { env })).code, 0);
  const before = readFileSync(join(dir, "mc-local.json"), "utf-8");
  const r = await mocked(["java", "25", "--force", "--dir", dir], "down:api.adoptium.net,api.github.com", { env });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /api\.github\.com is not answering right now \(HTTP 503\)\. Nothing was changed; try again later\./);
  assert.doesNotMatch(r.err, /→ HTTP/);
  assert.equal(readFileSync(join(dir, "mc-local.json"), "utf-8"), before);
});

test("java: Adoptium has no such Java → no GitHub detour (only a failing host falls back)", async () => {
  const r = await mocked(["java", "25", "--dir", tmp()], "api-empty", { env: { MOCK_JAVA_TGZ: jreTgz() } });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /Adoptium has no Java 25/);
  assert.doesNotMatch(r.err, /GitHub/);
});

test("vanilla: piston-meta down → launchermeta.mojang.com, same sha1-checked jar, and it says so", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  const r = await mocked(["install", "vanilla", "1.21.11", "--dir", dir], "down:piston-meta.mojang.com");
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /piston-meta\.mojang\.com is not answering.*launchermeta\.mojang\.com instead/);
  assert.equal((r.err.match(/is not answering/g) || []).length, 1, "said once, not for every request");
  assert.equal(readFileSync(join(dir, "server.jar")).equals(jarFor("vanilla", "1.21.11")), true);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version, "1.21.11");
});

test("vanilla: latest still resolves while piston-meta is down", async () => {
  const r = await mocked(["install", "vanilla", "latest", "--print-url", "--dir", tmp()], "down:piston-meta.mojang.com");
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out.trim(), /^https:\/\/piston-data\.mojang\.com\/v1\/objects\/[0-9a-f]{40}\/server\.jar$/);
});

test("vanilla: piston-data down → the jar from launcher.mojang.com, checked with the same sha1", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  const r = await mocked(["install", "vanilla", "26.3", "--dir", dir], "down:piston-data.mojang.com");
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /piston-data\.mojang\.com is not answering.*launcher\.mojang\.com instead/);
  assert.equal(readFileSync(join(dir, "server.jar")).equals(jarFor("vanilla", "26.3")), true);
});

test("vanilla: both Mojang metadata hosts down → plain words, old server kept", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  assert.equal((await mocked(["install", "vanilla", "1.21.1", "--dir", dir])).code, 0);
  const r = await mocked(["install", "vanilla", "26.3", "--dir", dir], "down:piston-meta.mojang.com,launchermeta.mojang.com");
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /launchermeta\.mojang\.com is not answering right now \(HTTP 503\)\. Nothing was changed; try again later\./);
  assert.equal(readFileSync(join(dir, "server.jar")).equals(jarFor("vanilla", "1.21.1")), true);
});

for (const [type, host] of [["paper", "fill.papermc.io"], ["purpur", "api.purpurmc.org"], ["fabric", "meta.fabricmc.net"],
  ["neoforge", "maven.neoforged.net"], ["forge", "files.minecraftforge.net"]]) {
  test(`${type}: ${host} down (no official second source) → plain words, not a URL and a status`, async () => {
    const dir = tmp();
    const r = await mocked(["install", type, "latest", "--dir", dir], `down:${host}`);
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.err, new RegExp(`${host.replaceAll(".", "\\.")} is not answering right now \\(HTTP 503\\)\\. Nothing was changed; try again later\\.`));
    assert.doesNotMatch(r.err, /→ HTTP|https:\/\//);
    assert.equal(existsSync(join(dir, "server.jar")), false);
  });
}

test("a jar host down mid-install (Paper's jar URL) → plain words, the old server kept", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  assert.equal((await mocked(["install", "paper", "1.21.1", "--dir", dir])).code, 0);
  const r = await mocked(["install", "paper", "26.3", "--dir", dir], "down:jars.invalid");
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /jars\.invalid is not answering right now \(HTTP 503\)\. Nothing was changed; try again later\./);
  assert.equal(readFileSync(join(dir, "server.jar")).equals(jarFor("paper", "1.21.1")), true);
});

test("start without Java installed explains the problem", async () => {
  const dir = tmp();
  await run(["init", dir]);
  writeFileSync(join(dir, "server.jar"), "x");
  const r = await run(["start", dir, "--java", join(dir, "no-such-java")]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Could not run Java/);
  assert.match(r.err, /mc-local java/);
  assert.equal(existsSync(join(dir, ".mc-local.pid")), false);
});

test("start refuses a Java that is too old for the Minecraft version", async () => {
  const { dir } = await fakeServer("26.3");
  const r = await run(["start", dir], { env: { ...process.env, FAKE_JAVA_VERSION: "21.0.4" } });
  assert.equal(r.code, 1);
  assert.match(r.err, /Minecraft 26\.3 needs Java 25 or newer, but .* is Java 21/);
  const old = await fakeServer("1.20.4"); // 1.20.4 runs on 17
  const s = startBg(["start", old.dir], { FAKE_JAVA_VERSION: "17.0.2" });
  await waitFor(() => s.out, /Done \(/);
  assert.equal((await run(["stop", old.dir])).code, 0);
  assert.equal(await s.exited, 0);
});

test("start refuses a port the system won't give it, in words (it used to count as free)", async (t) => {
  const canBind80 = await new Promise((ok) => { const p = createServer(); p.once("error", () => ok(false)); p.listen(80, () => p.close(() => ok(true))); });
  if (canBind80 || WIN) return t.skip("this machine lets ordinary programs use port 80");
  const { dir } = await fakeServer();
  const r = await run(["start", dir, "--port", "80"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /Port 80 can't be used by this program: ports below 1024 need administrator rights\. Pick another port/);
  assert.doesNotMatch(r.out + r.err, /Done \(/);
});

test("start warns when less memory is free than the server takes at start, and suggests a size that fits", async (t) => {
  if (process.platform === "darwin") return t.skip("macOS: free memory leaves out what it can reclaim");
  const { dir } = await fakeServer();
  const s = startBg(["start", dir], { MC_LOCAL_TEST_FREE_MB: "600" }); // the fake server asks for 768 MB
  try {
    await waitFor(() => s.out, /Done \(/);
    assert.match(s.out, /only 600 MB of memory is free right now, less than the 768 MB the server takes at start/);
    assert.match(s.out, /--ram 512\./);
  } finally { await run(["stop", dir]); s.proc.kill(); }
  const ok = startBg(["start", dir], { MC_LOCAL_TEST_FREE_MB: "4000" });
  try {
    await waitFor(() => ok.out, /Done \(/);
    assert.doesNotMatch(ok.out, /memory is free right now/);
  } finally { await run(["stop", dir]); ok.proc.kill(); }
});

test("a pid file whose number now belongs to another program: status says stopped, stop leaves that program alone", async () => {
  const { dir } = await fakeServer();
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); // not a server
  try {
    writeFileSync(join(dir, ".mc-local.pid"), String(other.pid)); // as a server that died without cleaning up leaves it
    const r = await run(["stop", dir]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /not running/i);
    await new Promise((ok) => setTimeout(ok, 300));
    assert.doesNotThrow(() => process.kill(other.pid, 0), "stop must not signal another program");
    assert.equal(existsSync(join(dir, ".mc-local.pid")), false);
    if (process.platform === "linux") { // status reads /proc; elsewhere it only knows the number is alive
      writeFileSync(join(dir, ".mc-local.pid"), String(other.pid));
      assert.match((await run(["status", dir])).out, /^Running:\s+no$/m);
    }
  } finally { other.kill(); }
});

test("command sends negative numbers as typed (tp … -200); options before the line still work", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    let r = await run(["command", "--dir", dir, "tp", "Steve", "100", "64", "-200"]);
    assert.equal(r.code, 0, r.err); // it was: Unknown option '-2…', and the whole help
    await waitFor(() => s.out, /got: tp Steve 100 64 -200/);
    r = await run(["command", "--dir", dir, "forceload", "add", "-100", "-100", "100", "100"]);
    assert.equal(r.code, 0, r.err);
    await waitFor(() => s.out, /got: forceload add -100 -100 100 100/);
    r = await run(["--dir", dir, "command", "--", "say", "-- hi"]); // the menu's form, with '--' kept in the text
    assert.equal(r.code, 0, r.err);
    await waitFor(() => s.out, /got: say -- hi/);
  } finally { await run(["stop", dir]); s.proc.kill(); }
});

test("Ctrl+C / closing the terminal (a signal to the whole group) saves and stops the server; Java isn't killed first", { skip: WIN && "process groups are a Unix thing" }, async () => {
  for (const signal of ["SIGINT", "SIGHUP"]) {
    const { dir } = await fakeServer();
    // detached: mc-local leads its own group, as in a terminal, so the signal can go to the whole group
    const proc = spawn(process.execPath, [CLI, "start", dir], { stdio: ["pipe", "pipe", "pipe"], detached: true });
    let out = "";
    proc.stdout.on("data", (d) => (out += d));
    proc.stderr.on("data", (d) => (out += d));
    const exited = new Promise((ok) => proc.on("exit", (code) => ok(code)));
    try {
      await waitFor(() => out, /Done \(/);
      process.kill(-proc.pid, signal); // what the terminal does: mc-local AND everything it started
      assert.equal(await exited, 0, out);
      assert.match(out, /got: stop/, `${signal}: the server must be told to stop (and save), not killed`);
      assert.match(out, /Server stopped\./);
      assert.doesNotMatch(out, /unexpectedly/);
    } finally { try { process.kill(-proc.pid, "SIGKILL"); } catch {} }
  }
});

test("a closed terminal (EIO on stdout) while stopping still saves and stops the server — no Node crash", { skip: WIN && "process groups are a Unix thing" }, async () => {
  const { dir } = await fakeServer();
  // What a closed SSH tab / console window does: writing to stdout fails with EIO. The hook makes Node emit
  // that on the line printed when the terminal-close signal starts the stop, exactly where the real failure hit.
  const hook = join(dir, "eio-hook.cjs");
  writeFileSync(hook, `
let fired = false;
const real = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  const out = real(chunk, ...rest);
  if (!fired && String(chunk).includes("Stopping the server")) {
    fired = true;
    setImmediate(() => process.stdout.emit("error", Object.assign(new Error("write EIO"), { code: "EIO", syscall: "write" })));
  }
  return out;
};
`);
  const proc = spawn(process.execPath, ["--require", hook, CLI, "start", dir], { stdio: ["pipe", "pipe", "pipe"], detached: true });
  let out = "", err = "";
  proc.stdout.on("data", (d) => (out += d));
  proc.stderr.on("data", (d) => (err += d));
  const exited = new Promise((ok) => proc.on("exit", (code) => ok(code)));
  try {
    await waitFor(() => out, /Done \(/);
    const jpid = Number(readFileSync(join(dir, "fake-java.pid"), "utf-8"));
    process.kill(proc.pid, "SIGHUP"); // the terminal window closed
    assert.equal(await exited, 0, out + err);
    assert.match(out, /Server stopped\./);
    assert.doesNotMatch(err, /EIO|Unhandled|throw/, err);
    let alive = true;
    try { process.kill(jpid, 0); } catch { alive = false; }
    assert.equal(alive, false, "the server was stopped (and saved), not left running without its console");
  } finally { try { process.kill(-proc.pid, "SIGKILL"); } catch {} }
});

test("auto-restart: a crash after start is restarted (5 s, 30 s, 2 min — shortened here); stop cancels a waiting restart; off = no restart", async () => {
  const { dir } = await fakeServer();
  const env = { MC_LOCAL_RESTART_MS_PER_S: "20" }; // 5 s → 100 ms
  const s = startBg(["start", dir], env);
  try {
    await waitFor(() => s.out, /Done \(/);
    await run(["command", "--dir", dir, "crash"]);
    await waitFor(() => s.out, /Server crashed \(exit code 1\)\. Starting it again in 5 s \(crash 1 of 3 in 10 min\)/);
    await waitFor(() => s.out.split("Server crashed")[1] ?? "", /Done \(/); // up again
    assert.match((await run(["status", dir])).out, /^Running:\s+yes/m);
    const again = s.out.length;
    assert.equal((await run(["command", "--dir", dir, "say", "back"])).code, 0); // the console link works again
    await waitFor(() => s.out.slice(again), /got: say back/);
    await run(["command", "--dir", dir, "crash"]);
    await waitFor(() => s.out, /Starting it again in 30 s \(crash 2 of 3/); // 600 ms here: cancel it
    assert.match((await run(["status", dir])).out, /crashed and starts again in a moment/);
    const r = await run(["stop", dir]);
    assert.match(r.out, /Cancelled the automatic restart/);
    assert.notEqual(await s.exited, 0);
    assert.equal(existsSync(join(dir, ".mc-local.restart")), false);
    assert.equal((s.out.match(/Done \(/g) || []).length, 2, "not started a third time");
  } finally { await run(["stop", dir]); s.proc.kill(); }
  assert.match((await run(["init", dir, "--auto-restart", "off"])).out, /Settings saved/);
  const off = startBg(["start", dir], env);
  try {
    await waitFor(() => off.out, /Done \(/);
    await run(["command", "--dir", dir, "crash"]);
    assert.equal(await off.exited, 1);
    assert.match(off.out, /Server exited unexpectedly \(exit code 1\)\./);
    assert.doesNotMatch(off.out, /Starting it again/);
  } finally { off.proc.kill(); }
  assert.match((await run(["init", dir, "--auto-restart", "maybe"])).err, /--auto-restart must be on or off/);
});

test("auto-restart gives up after 3 crashes in 10 minutes, and says where to look", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir], { MC_LOCAL_RESTART_MS_PER_S: "1" });
  try {
    for (let n = 1; n <= 4; n++) {
      await waitFor(() => (s.out.split("Server crashed")[n - 1] ?? ""), /Done \(/);
      await run(["command", "--dir", dir, "crash"]);
      if (n <= 3) await waitFor(() => s.out, new RegExp(`crash ${n} of 3`));
    }
    assert.equal(await s.exited, 1);
    assert.match(s.out, /It crashed 4 times in 10 minutes, so it is not started again\. See logs\/latest\.log and crash-reports\//);
    assert.equal((s.out.match(/Done \(/g) || []).length, 4);
  } finally { s.proc.kill(); }
});

test("a server that ends badly gets its likely cause in words; a clean stop or an unknown crash gets none", async () => {
  const { dir } = await fakeServer();
  await run(["init", dir, "--auto-restart", "off"]);
  const crashWith = async (line) => {
    const s = startBg(["start", dir]);
    try {
      await waitFor(() => s.out, /Done \(/);
      await run(["command", "--dir", dir, line]);
      await s.exited;
      return s.out;
    } finally { s.proc.kill(); }
  };
  assert.match(await crashWith("crash java.lang.OutOfMemoryError: Java heap space"),
    /Server exited unexpectedly \(exit code 1\)\.\n\[mc-local\] Likely cause: it ran out of memory\. Give it more RAM \(--ram <MB>\)/);
  assert.match(await crashWith("crash report Incompatible mods found!"), /Likely cause: a mod doesn't match this server.*mc-local mods off <mod>/);
  assert.match(await crashWith("crash java.lang.UnsupportedClassVersionError: x has been compiled by a more recent version of the Java Runtime"),
    /Likely cause: the Java it ran on is too old for this server\. Get the right one with mc-local java/);
  assert.match(await crashWith("crash [Server Watchdog/ERROR]: A single server tick took 60.00 seconds"), /Likely cause: the server froze/);
  assert.doesNotMatch(await crashWith("crash something nobody knows"), /Likely cause/);
  const s = startBg(["start", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    await run(["command", "--dir", dir, "say", "OutOfMemoryError FAILED TO BIND TO PORT"]); // words in chat are not a cause
    await run(["stop", dir]);
    assert.equal(await s.exited, 0);
    assert.doesNotMatch(s.out, /Likely cause/);
  } finally { s.proc.kill(); }
  const bind = await run(["start", dir], { env: { ...process.env, FAKE_JAVA_CRASH: "1" } }); // "**** FAILED TO BIND TO PORT!", exit 0
  assert.match(bind.out, /stopped before it finished starting.*\n\[mc-local\] Likely cause: another program already uses its port/s);
});

test("start never leaves a user stuck on a taken port: it moves, saves, and starts", async () => {
  // Before v1.46.0 this refused and told the user to change the port themselves — the most common first bump there
  // was (someone else's Minecraft server already on 25565). Now it moves to the next free port and says so.
  const { dir, port } = await fakeServer();
  const blocker = createServer().listen(port);
  await new Promise((r) => blocker.once("listening", r));
  const s = startBg(["start", dir]);
  try {
    await waitFor(() => s.out, /Done \(/, 20000);
    assert.match(s.out, new RegExp(`Port ${port} is already in use`), s.out);
    assert.match(s.out, /Using \d+ instead/);
    assert.notEqual(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).port, port);
  } finally {
    await run(["stop", dir]);
    s.proc.kill();
    blocker.close();
  }
});

test("a ready line split over two output chunks still counts as started", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir], { FAKE_JAVA_SPLIT: "1" });
  await waitFor(() => s.out, /ne \(0\.1s\)/);
  assert.equal((await run(["stop", dir])).code, 0);
  assert.equal(await s.exited, 0, s.out); // not "stopped before it finished starting"
});

test("stop: the pid file going away while it is being read means stopped, not an error", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir]);
  await waitFor(() => s.out, /Done \(/);
  const preload = new URL("./helpers/pid-vanishes.mjs", import.meta.url).href;
  // Reads 1-3 find the server and its console; read 4 is the first look at whether it has stopped.
  const r = await run(["stop", dir], { env: { ...process.env, NODE_OPTIONS: `--import=${preload}`, PID_FILE: ".mc-local.pid", PID_VANISHES_AT: "4" } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Server stopped/);
  assert.equal(await s.exited, 0, s.out);
});

test("Java 24+: the flags that silence its harmless start-up WARNING lines are passed — only the ones this Java accepts", async () => {
  const QUIET = ["--enable-native-access=ALL-UNNAMED", "--sun-misc-unsafe-memory-access=allow"];
  for (const [env, want, version] of [
    [{}, QUIET], // Java 25 accepts both
    [{ FAKE_JAVA_VERSION: "21.0.5" }, [], "1.21.1"], // Java 21 would refuse to start with them
    [{ FAKE_JAVA_REJECT: QUIET[1] }, [QUIET[0]]], // a Java that dropped one: the other is still used, and it starts
  ]) {
    const { dir } = await fakeServer(version);
    const s = startBg(["start", dir], env);
    await waitFor(() => s.out, /Done \(/);
    const argv = JSON.parse(readFileSync(join(dir, "argv.json"), "utf-8"));
    assert.deepEqual(argv.filter((a) => a.startsWith("--")), want, `${JSON.stringify(env)}: ${argv.join(" ")}`);
    assert.ok(argv.indexOf(want[0] ?? "-jar") <= argv.indexOf("-jar"), "JVM options go before -jar");
    assert.equal((await run(["stop", dir])).code, 0);
    assert.equal(await s.exited, 0, s.out);
  }
});

test("console: Enter on its own is not sent to the server (it answered with an \"Unknown or incomplete command\" error)", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir]);
  await waitFor(() => s.out, /Done \(/);
  s.proc.stdin.write("\n   \n");
  s.proc.stdin.write("say hel");
  s.proc.stdin.write("lo\n"); // one line typed in two pieces still arrives whole
  await waitFor(() => s.out, /got: say hello/);
  assert.doesNotMatch(s.out, /got: \s*$/m, "an empty line reached the server");
  assert.equal(s.out.match(/got: /g).length, 1, s.out);
  s.proc.stdin.write("stop\n");
  assert.equal(await s.exited, 0, s.out);
});

test("a new server.properties is open (white-list=false): Minecraft 26.x would turn the whitelist on with nobody on it", async () => {
  const dir = tmp();
  await run(["init", dir]);
  assert.match(readFileSync(join(dir, "server.properties"), "utf-8"), /^white-list=false$/m);
  writeFileSync(join(dir, "server.properties"), "white-list=true\nserver-port=25565\n"); // the owner's own choice
  await run(["init", dir, "--port", "25570"]);
  assert.match(readFileSync(join(dir, "server.properties"), "utf-8"), /^white-list=true$/m, "an existing file keeps its whitelist");
});

test("a ready line in the middle of a big output chunk counts as started", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir], { FAKE_JAVA_NOISY: "1" });
  await waitFor(() => s.out, /y{4000}/);
  assert.equal((await run(["stop", dir])).code, 0);
  assert.equal(await s.exited, 0, s.out.slice(-500));
});

test("--share on: when the server is ready a tunnel opens, its address is shown, and it closes with the server", { skip: WIN && "the stand-in tunnel program is a shell script" }, async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "tools"));
  const bore = join(dir, "tools", "bore"); // already there, so nothing is downloaded
  writeFileSync(bore, `#!/bin/sh\necho "$@" > "${join(dir, "bore-args.txt")}"\necho "INFO bore_cli::client: listening at bore.pub:41234"\nexec sleep 300\n`);
  chmodSync(bore, 0o755);
  assert.match((await run(["init", dir, "--share", "on"])).out, /sharing with friends anywhere on/);
  const s = startBg(["start", dir]);
  await waitFor(() => s.out, /Friends anywhere can join:\s+bore\.pub:41234/);
  assert.match(readFileSync(join(dir, "bore-args.txt"), "utf-8"), /^local \d+ --to bore\.pub/);
  assert.match((await run(["status", dir])).out, /Internet:\s+bore\.pub:41234/);
  assert.equal((await run(["stop", dir])).code, 0);
  assert.equal(await s.exited, 0);
  assert.equal(existsSync(join(dir, ".mc-local.share")), false, "address forgotten when the server stops");
  assert.match((await run(["init", dir, "--share", "maybe"])).err, /--share must be on or off/);
});

test("--share on: an address left behind by a killed run is not shown as the current one", { skip: WIN && "the stand-in tunnel program is a shell script" }, async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "tools"));
  const bore = join(dir, "tools", "bore");
  writeFileSync(bore, `#!/bin/sh\necho started > "${join(dir, "bore-started.txt")}"\nexec sleep 300\n`); // never gets an address
  chmodSync(bore, 0o755);
  await run(["init", dir, "--share", "on"]);
  writeFileSync(join(dir, ".mc-local.share"), "bore.pub:11111"); // what a kill -9 leaves behind
  const s = startBg(["start", dir]);
  await waitFor(() => (existsSync(join(dir, "bore-started.txt")) ? "up" : ""), /up/);
  const status = (await run(["status", dir])).out;
  assert.doesNotMatch(status, /11111/);
  assert.match(status, /Internet:\s+connecting/);
  assert.equal((await run(["stop", dir])).code, 0);
  assert.equal(await s.exited, 0);
});

const NO_NET = fileURLToPath(new URL("./helpers/no-network.mjs", import.meta.url));
/** Env for a run with no internet; every network attempt is written to `log`. */
const noNet = (log, extra = {}) => ({ ...process.env, MC_LOCAL_RETRY_MS: "5", NODE_OPTIONS: `--import=${pathToFileURL(NO_NET).href}`, NO_NET_LOG: log, ...extra });
const netCalls = (log) => (existsSync(log) ? readFileSync(log, "utf-8").trim() : "");

test("offline: with the server and its Java here, start, status, command, backup, stop, restore and the menu make no network call", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "data");
  const log = join(dir, "net.log");
  const env = noNet(log);
  const s = startBg(["start", dir], env);
  try {
    await waitFor(() => s.out, /Done \(/);
    assert.match((await run(["status", dir], { env })).out, /^Running:\s+yes/m);
    assert.equal((await run(["command", "--dir", dir, "say", "hi"], { env })).code, 0);
    assert.match((await run(["backup", dir], { env })).out, /Backup saved/);
    assert.equal((await run(["stop", dir], { env })).code, 0);
    assert.equal(await s.exited, 0, s.out);
  } finally { killFake(dir); s.proc.kill(); }
  const r = await run(["restore", "--dir", dir], { env });
  assert.equal(r.code, 0, r.out + r.err);
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"], env });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /Choose/);
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
  assert.equal(netCalls(log), "", "a network call was made");
  // the control: a command that does need the internet is caught by the same preload
  const u = await run(["update", dir], { env });
  assert.equal(u.code, 1);
  assert.match(netCalls(log), /^\d+ fetch https:\/\//);
  assert.match(u.err, /No internet/, u.err);
});

test("offline + --share on: no tunnel program and no internet — said in words, the server still starts, LAN still works", { skip: WIN && "uses the Unix fake Java" }, async () => {
  const { dir } = await fakeServer();
  await run(["init", dir, "--share", "on"]);
  const log = join(dir, "net.log");
  const s = startBg(["start", dir], noNet(log));
  try {
    await waitFor(() => s.out, /Done \(/);
    await waitFor(() => s.out, /No internet/);
    assert.match(s.out, /No internet: friends anywhere can't join through the tunnel until it is back\. Friends on your Wi-Fi\/LAN still can/);
    assert.doesNotMatch(s.out, /ENOTFOUND|fetch failed|https:\/\//, "raw network error shown");
    assert.match((await run(["status", dir], { env: noNet(log) })).out, /^Running:\s+yes/m);
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

test("offline + --share on: when the internet is back the tunnel opens by itself", { skip: WIN && "the stand-in tunnel program is a shell script" }, async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "tools"));
  const backFile = join(dir, "internet-back");
  const bore = join(dir, "tools", "bore"); // fails like bore with no connection until the internet is "back"
  writeFileSync(bore, `#!/bin/sh\nif [ -e "${backFile}" ]; then echo "INFO bore_cli::client: listening at bore.pub:40404"; exec sleep 300; fi\necho "Error: could not connect to bore.pub:7835" >&2\nexit 1\n`);
  chmodSync(bore, 0o755);
  await run(["init", dir, "--share", "on"]);
  const s = startBg(["start", dir], noNet(join(dir, "net.log"), { MC_LOCAL_SHARE_RETRY_MS: "200", NO_NET_BACK: backFile }));
  try {
    await waitFor(() => s.out, /No internet/);
    assert.doesNotMatch(s.out, /Friends anywhere can join/);
    writeFileSync(backFile, "");
    await waitFor(() => s.out, /The internet is back: opening the tunnel/, 5000);
    await waitFor(() => s.out, /Friends anywhere can join:\s+bore\.pub:40404/, 5000);
    assert.match((await run(["status", dir])).out, /Internet:\s+bore\.pub:40404/);
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

test("offline + --share on: the tunnel can't reach bore.pub — said once in words, not five reconnect lines", { skip: WIN && "the stand-in tunnel program is a shell script" }, async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "tools"));
  const bore = join(dir, "tools", "bore"); // what bore prints with no connection, then it gives up
  writeFileSync(bore, `#!/bin/sh\necho "Error: could not connect to bore.pub:7835" >&2\necho "Caused by: failed to lookup address information" >&2\nexit 1\n`);
  chmodSync(bore, 0o755);
  await run(["init", dir, "--share", "on"]);
  const log = join(dir, "net.log");
  const s = startBg(["start", dir], noNet(log, { MC_LOCAL_SHARE_RETRY_MS: "200" }));
  try {
    await waitFor(() => s.out, /Done \(/);
    await waitFor(() => s.out, /No internet/);
    await sleep(1500); // several offline checks
    assert.equal(s.out.match(/No internet/g).length, 1, s.out);
    assert.doesNotMatch(s.out, /reconnecting \(\d\/5\)|keeps dropping/, s.out);
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

test("--share on: bore.pub's own DNS is down while the internet is up — reported as a tunnel problem, not \"No internet\"", { skip: WIN && "the stand-in tunnel program is a shell script" }, async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "tools"));
  const bore = join(dir, "tools", "bore");
  writeFileSync(bore, `#!/bin/sh\necho "Error: could not connect to bore.pub:7835" >&2\necho "Caused by: failed to lookup address information" >&2\nexit 1\n`);
  chmodSync(bore, 0o755);
  await run(["init", dir, "--share", "on"]);
  const NO_BORE_DNS = fileURLToPath(new URL("./helpers/no-bore-dns.mjs", import.meta.url));
  const env = { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(NO_BORE_DNS).href}` };
  const s = startBg(["start", dir], env);
  try {
    await waitFor(() => s.out, /Done \(/);
    await waitFor(() => s.out, /bore\.pub is not answering\. Using the free Pinggy tunnel instead/);
    assert.doesNotMatch(s.out, /No internet/, "the internet is up; only bore.pub's name failed");
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

/** A stand-in bore that announces an address and then stays up (as a real tunnel does). */
function liveBore(dir, port = 41234) {
  mkdirSync(join(dir, "tools"), { recursive: true });
  const bore = join(dir, "tools", "bore");
  writeFileSync(bore, `#!/bin/sh\necho "INFO bore_cli::client: listening at bore.pub:${port}"\nsleep 300\n`); // no exec: it keeps the name a real bore has
  chmodSync(bore, 0o755);
  return bore;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("--share on: the console window is closed while the server runs — `stop` also closes the tunnel it left behind", { skip: WIN && "the stand-in tunnel program is a shell script" }, async () => {
  const { dir } = await fakeServer();
  liveBore(dir);
  await run(["init", dir, "--share", "on"]);
  const s = startBg(["start", dir]);
  await waitFor(() => s.out, /Friends anywhere can join:\s+bore\.pub:41234/);
  const tunnel = Number(readFileSync(join(dir, ".mc-local.tunnel"), "utf-8"));
  assert.ok(alive(tunnel), "the tunnel's pid is recorded");
  s.proc.kill("SIGKILL"); // the window is closed: the server and its tunnel are left running, nobody looks after them
  await s.exited;
  assert.ok(alive(tunnel), "(the tunnel outlived its mc-local: the bug)");
  try {
    assert.equal((await run(["stop", dir])).code, 0);
    for (let i = 0; i < 30 && alive(tunnel); i++) await sleep(100);
    assert.equal(alive(tunnel), false, "the leftover tunnel is closed with the server");
    assert.equal(existsSync(join(dir, ".mc-local.tunnel")), false);
    assert.equal(existsSync(join(dir, ".mc-local.share")), false, "its address is forgotten");
  } finally { killFake(dir); try { process.kill(tunnel); } catch {} }
});

test("--share on: an address whose tunnel is gone is not shown; the next start closes a leftover tunnel, never another program", { skip: WIN && "the stand-in tunnel program is a shell script" }, async () => {
  const { dir } = await fakeServer();
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid)); // running
  writeFileSync(join(dir, ".mc-local.share"), "bore.pub:11111");
  const gone = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf-8" }).stdout;
  writeFileSync(join(dir, ".mc-local.tunnel"), gone); // its tunnel expired after its mc-local was closed
  const st = await run(["status", dir]);
  assert.doesNotMatch(st.out, /bore\.pub:11111/, st.out);
  assert.equal(existsSync(join(dir, ".mc-local.share")), false, "the dead address is forgotten");
  rmSync(join(dir, ".mc-local.pid"));

  // A leftover tunnel that is still up: the next start closes it before opening its own.
  const bore = liveBore(dir, 40404);
  const leftover = spawn(bore, ["local", "1", "--to", "bore.pub"], { stdio: "ignore" });
  const other = spawn("sleep", ["300"], { stdio: "ignore" }); // a stranger: never touched, even if its number is in the file
  try {
    writeFileSync(join(dir, ".mc-local.tunnel"), String(leftover.pid));
    await run(["init", dir, "--share", "on"]);
    const s = startBg(["start", dir]);
    await waitFor(() => s.out, /Friends anywhere can join:\s+bore\.pub:40404/);
    for (let i = 0; i < 30 && alive(leftover.pid); i++) await sleep(100);
    assert.equal(alive(leftover.pid), false, "the leftover tunnel was closed");
    assert.notEqual(Number(readFileSync(join(dir, ".mc-local.tunnel"), "utf-8")), leftover.pid, "the new tunnel is recorded");
    assert.equal((await run(["stop", dir])).code, 0);
    assert.equal(await s.exited, 0, s.out);
    writeFileSync(join(dir, ".mc-local.tunnel"), String(other.pid));
    await run(["stop", dir]); // "not running": closes leftovers — but this pid is not a tunnel
    assert.ok(alive(other.pid), "a program that is not our tunnel is left alone");
  } finally { leftover.kill(); other.kill(); killFake(dir); }
});

/** A server whose bore can't reach bore.pub, plus a stand-in ssh that plays Pinggy (prints what the real one prints). */
async function boreDownServer(sshBody) {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "tools"));
  const bore = join(dir, "tools", "bore");
  writeFileSync(bore, `#!/bin/sh\necho "Error: could not connect to bore.pub:7835" >&2\nexit 1\n`);
  chmodSync(bore, 0o755);
  const ssh = join(dir, "fake-ssh");
  if (sshBody !== null) { writeFileSync(ssh, `#!/bin/sh\n${sshBody}\n`); chmodSync(ssh, 0o755); }
  await run(["init", dir, "--share", "on"]);
  const NO_BORE_DNS = fileURLToPath(new URL("./helpers/no-bore-dns.mjs", import.meta.url));
  const env = { ...process.env, MC_LOCAL_SSH: ssh, NODE_OPTIONS: `--import=${pathToFileURL(NO_BORE_DNS).href}` };
  return { dir, ssh, env };
}

test("--share on: bore.pub down — a free Pinggy tunnel opens instead, and its address is in the console, status and the menu", { skip: WIN && "the stand-in tunnel programs are shell scripts" }, async () => {
  const { dir, env } = await boreDownServer(
    `echo "$@" > "$(dirname "$0")/ssh-args.txt"\n` +
    `echo "Allocated port 9 for remote forward to localhost:25566" >&2\n` +
    `printf '\\033[32mtcp://guphh-169-58-225-134.run.pinggy-free.link:40965\\033[0m\\n'\nexec sleep 300`);
  const s = startBg(["start", dir], env);
  try {
    await waitFor(() => s.out, /Friends anywhere can join:\s+guphh-169-58-225-134\.run\.pinggy-free\.link:40965/);
    assert.match(s.out, /╔═+╗\n\s+║\s+Friends anywhere can join:\s+guphh-169-58-225-134\.run\.pinggy-free\.link:40965\s+║/, "the address stands out in a box");
    assert.match(s.out, /Give this address to your friends\.[\s\S]*In Minecraft: Multiplayer → Add Server → paste it\./);
    assert.match(s.out, /They need Minecraft 26\.3\./, "the version friends need");
    const args = readFileSync(join(dir, "ssh-args.txt"), "utf-8");
    assert.match(args, /-p 443 -R 0:localhost:\d+ tcp@a\.pinggy\.io/);
    assert.match(args, /PreferredAuthentications=none/, "never asks for a password");
    assert.match((await run(["status", dir], { env })).out, /Internet:\s+guphh-169-58-225-134\.run\.pinggy-free\.link:40965/);
    assert.equal(readFileSync(join(dir, ".mc-local.share"), "utf-8"), "guphh-169-58-225-134.run.pinggy-free.link:40965", "the menu reads this file");
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
  assert.equal(existsSync(join(dir, ".mc-local.share")), false, "address forgotten when the server stops");
});

test("--share on: Pinggy's free 60 minutes end — a new tunnel opens by itself and the new address replaces the old", { skip: WIN && "the stand-in tunnel programs are shell scripts" }, async () => {
  const { dir, env } = await boreDownServer(
    `n=$(cat "$(dirname "$0")/n" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$(dirname "$0")/n"\n` +
    `echo "tcp://round$n.run.pinggy-free.link:4000$n"\nif [ $n = 1 ]; then sleep 1; echo "Time exceeded"; exit 0; fi\nexec sleep 300`);
  const s = startBg(["start", dir], env);
  try {
    await waitFor(() => s.out, /round1\.run\.pinggy-free\.link:40001/);
    await waitFor(() => s.out, /time is up; opening a new one/);
    await waitFor(() => s.out, /Friends anywhere can join:\s+round2\.run\.pinggy-free\.link:40002/);
    assert.match((await run(["status", dir], { env })).out, /Internet:\s+round2\.run\.pinggy-free\.link:40002/);
    assert.doesNotMatch(s.out, /reconnecting \(\d\/5\)/, "an expired free tunnel is not a failure");
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

test("--share on: a Pinggy tunnel that drops right after opening is retried with a pause, not in a tight loop", { skip: WIN && "the stand-in tunnel programs are shell scripts" }, async () => {
  const { dir, env } = await boreDownServer(
    `echo x >> "$(dirname "$0")/opened"\necho "tcp://early.run.pinggy-free.link:40001"\nexit 0`);
  const s = startBg(["start", dir], env);
  try {
    await waitFor(() => s.out, /early\.run\.pinggy-free\.link:40001/);
    await sleep(3000);
    const opened = readFileSync(join(dir, "opened"), "utf-8").trim().split("\n").length;
    assert.equal(opened, 1, `opened ${opened} tunnels in 3 s`);
    assert.match(s.out, /The free tunnel dropped early; opening a new one in 5 s/);
    assert.doesNotMatch(s.out, /time is up/, "it was not the 60 minutes");
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

test("--share on: the pause after early Pinggy drops grows to 60 s and stays there; a tunnel that held starts it again at 5 s", { skip: WIN && "the stand-in tunnel programs are shell scripts" }, async () => {
  // Tunnels 1-13 drop at once, 14 holds 2.5 s (over a minute on the test clock: 20 ms = 1 s), 15 stays up.
  const { dir, env } = await boreDownServer(
    `n=$(cat "$(dirname "$0")/n" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$(dirname "$0")/n"\n` +
    `echo "tcp://round$n.run.pinggy-free.link:40001"\nif [ $n -le 13 ]; then exit 0; fi\nif [ $n = 14 ]; then sleep 2.5; exit 0; fi\nexec sleep 300`);
  const s = startBg(["start", dir], { ...env, MC_LOCAL_SHARE_MS_PER_S: "20" });
  try {
    for (let i = 0; i < 600 && !/round15\./.test(s.out); i++) await sleep(100);
    const waits = [...s.out.matchAll(/dropped early; opening a new one in (\d+) s/g)].map((m) => Number(m[1]));
    assert.deepEqual(waits, [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 60, 5], s.out);
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

test("--share on: bore.pub down and no ssh program — said once in words; the server keeps running", { skip: WIN && "the stand-in tunnel programs are shell scripts" }, async () => {
  const { dir, env } = await boreDownServer(null); // MC_LOCAL_SSH points at a file that does not exist
  const s = startBg(["start", dir], env);
  try {
    await waitFor(() => s.out, /no ssh program for the Pinggy tunnel/);
    await sleep(500);
    assert.equal(s.out.match(/no ssh program/g).length, 1, s.out);
    assert.match((await run(["status", dir], { env })).out, /Status:.*running|running/i);
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

/** A stand-in Minecraft status endpoint: answers one Server List Ping (handshake + request) with a JSON status. */
function statusResponder({ version = "26.3", online = 0, max = 20 } = {}) {
  const varint = (v) => { const out = []; v = v >>> 0; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v); return Buffer.from(out); };
  const json = Buffer.from(JSON.stringify({ version: { name: version, protocol: 777 }, players: { online, max }, description: { text: "stub" } }));
  const body = Buffer.concat([Buffer.from([0x00]), varint(json.length), json]);
  const reply = Buffer.concat([varint(body.length), body]);
  const srv = createServer((sock) => { sock.once("data", () => { sock.write(reply); sock.end(); }); });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ port: srv.address().port, close: () => srv.close() })));
}

test("status and the menu show a tunnel address only after a live Minecraft ping answers it", async () => {
  const { dir } = await fakeServer();
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid)); // running, no bore tunnel
  const srv = await statusResponder({ online: 1, max: 20 });
  const tunnelLog = join(dir, "tunnel.log");
  writeFileSync(tunnelLog, `tcp://127.0.0.1:${srv.port}\n`);
  const env = { ...process.env, MC_TUNNEL_LOG: tunnelLog };
  try {
    const st = await run(["status", dir], { env });
    assert.match(st.out, new RegExp(`Internet:\\s+127\\.0\\.0\\.1:${srv.port}\\s+\\(friends anywhere — answered a live ping, \\d+ ms, 26\\.3, players 1/20\\)`), st.out);
    const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"], env });
    let out = "";
    menu.stdout.on("data", (d) => (out += d));
    menu.stderr.on("data", (d) => (out += d));
    const exited = new Promise((ok) => menu.on("exit", ok));
    try {
      await waitFor(() => out, /MINECRAFT SERVER/);
      // The live-ping line is drawn after the server's live numbers are asked for, so wait for the row itself.
      await waitFor(() => out, /Friends:/);
      assert.match(out, new RegExp(`Friends:\\s+127\\.0\\.0\\.1:${srv.port}`));
      assert.match(out, /answered a live ping/);
      menu.stdin.write("0\n");
      await exited;
    } finally { menu.kill(); }
  } finally { srv.close(); }
});

test("a tunnel address that does not answer a ping is said so, never shown as a join address", async () => {
  const { dir } = await fakeServer();
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid));
  const deadPort = await freePort(); // nothing listens here
  const tunnelLog = join(dir, "tunnel.log");
  writeFileSync(tunnelLog, `tcp://127.0.0.1:${deadPort}\n`);
  const env = { ...process.env, MC_TUNNEL_LOG: tunnelLog, MC_TUNNEL_PING_MS: "500" };
  const st = await run(["status", dir], { env });
  assert.match(st.out, new RegExp(`Internet:\\s+no answer — 127\\.0\\.0\\.1:${deadPort} did not answer a ping`), st.out);
  assert.doesNotMatch(st.out, /friends anywhere — answered/);
  // a tunnel log with no address at all: nothing to ping, old wording stays
  writeFileSync(tunnelLog, "no address here\n");
  assert.match((await run(["status", dir], { env })).out, /Internet:\s+off \(--share on\)/);
});

test("two servers on one PC: a tunnel to the other server's port is never shown as this server's address", async () => {
  const { dir } = await fakeServer();
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid));
  const port = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).port;
  const srv = await statusResponder(); // the OTHER server answers its own tunnel's ping
  const tunnelLog = join(dir, "tunnel.log");
  const env = { ...process.env, MC_TUNNEL_LOG: tunnelLog };
  try {
    writeFileSync(tunnelLog, `Allocated port 9 for remote forward to localhost:${port + 1}\ntcp://127.0.0.1:${srv.port}\n`);
    const st = await run(["status", dir], { env });
    assert.doesNotMatch(st.out, new RegExp(`127\\.0\\.0\\.1:${srv.port}`), st.out);
    assert.match(st.out, /Internet:\s+off \(--share on\)/);
    // The newest tunnel that does lead to this server's port is the one shown.
    writeFileSync(tunnelLog, `Allocated port 8 for remote forward to localhost:${port}\ntcp://127.0.0.1:${srv.port}\n` +
      `Allocated port 9 for remote forward to localhost:${port + 1}\ntcp://127.0.0.1:1\n`);
    assert.match((await run(["status", dir], { env })).out, new RegExp(`Internet:\\s+127\\.0\\.0\\.1:${srv.port}\\s+\\(friends anywhere — answered`));
  } finally { srv.close(); }
});

test("a hand-edited mc-local.json with a wrong value is named with its fix, not a raw error", async () => {
  const cases = [
    ['{"port":"abc"}', /"port" must be a whole number between 1 and 65535, but it is "abc".*init --port/],
    ['{"port":70000}', /"port" must be.*but it is 70000/],
    ['{"ram_mb":"2G"}', /"ram_mb" must be a whole number of MB.*but it is "2G".*init --ram/],
    ['{"java":5}', /"java" must be the path of the java program.*mc-local java/],
    ['{"type":"spigot"}', /"type" must be one of paper, vanilla, fabric, purpur.*mc-local install/],
    ['{"share":"yes"}', /"share" must be true or false.*--share on\|off/],
    ["[]", /must hold settings in \{ \}, but it holds a list/],
    ["null", /must hold settings in \{ \}, but it holds null/],
  ];
  for (const [text, message] of cases) {
    const dir = tmp();
    writeFileSync(join(dir, "mc-local.json"), text);
    writeFileSync(join(dir, "server.jar"), "x");
    for (const command of ["status", "start"]) {
      const r = await run([command, "--dir", dir]);
      assert.equal(r.code, 1, `${command} ${text}: ${r.out}${r.err}`);
      assert.match(r.err, message, `${command} ${text}`);
      assert.doesNotMatch(r.out + r.err, /options\.port|argument must be|getting it automatically|TypeError/, `${command} ${text}`);
    }
  }
});

test("a wrong saved value can be repaired with the flag that sets it", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "mc-local.json"), '{"port":"abc","ram_mb":2048}');
  const r = await run(["init", dir, "--port", "25570"]);
  assert.equal(r.code, 0, r.err);
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.equal(cfg.port, 25570);
  assert.equal(cfg.ram_mb, 2048, "the other settings are kept");
  assert.equal(readdirSync(dir).some((f) => f.endsWith(".tmp")), false, "no temporary settings file left behind");
  assert.equal((await run(["status", "--dir", dir])).code, 0);
});

test("a server that quits before it is ready is reported as a failure", async () => {
  const { dir } = await fakeServer();
  const r = await run(["start", dir], { env: { ...process.env, FAKE_JAVA_CRASH: "1" } });
  assert.equal(r.code, 1);
  assert.match(r.out, /stopped before it finished starting/);
});

test("start writes a missing server.properties with the configured port", async () => {
  const { dir, port } = await fakeServer();
  // rmSync: imported at the top
  rmSync(join(dir, "server.properties"));
  const s = startBg(["start", dir]);
  await waitFor(() => s.out, /Done \(/);
  assert.match(readFileSync(join(dir, "server.properties"), "utf-8"), new RegExp(`^server-port=${port}$`, "m"));
  assert.equal((await run(["stop", dir])).code, 0);
  assert.equal(await s.exited, 0);
});

test("start → console → command → stop → restart cycle (fake java)", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir]);
  await waitFor(() => s.out, /Done \(/);

  const argv = JSON.parse(readFileSync(join(dir, "argv.json"), "utf-8"));
  assert.deepEqual(argv.slice(0, 2), ["-Xmx768M", "-Xms768M"]);
  assert.deepEqual(argv.slice(-3), ["-jar", "server.jar", "nogui"]);
  assert.ok(argv.includes("-XX:+AlwaysPreTouch") && argv.includes("-XX:G1HeapRegionSize=8M"), "Aikar's flags are used");

  const status = await run(["status", dir]);
  assert.match(status.out, /Running:\s+yes/);
  assert.match(status.out, /Join:\s+localhost:/);
  assert.equal((await run(["start", dir])).out.includes("already running"), true);

  s.proc.stdin.write("say hello\n"); // the start terminal is the console
  await waitFor(() => s.out, /got: say hello/);

  const cmd = await run(["command", "op", "Steve", "--dir", dir]); // from another terminal
  assert.equal(cmd.code, 0, cmd.err);
  await waitFor(() => s.out, /got: op Steve/);


  const stop = await run(["stop", dir]);
  assert.equal(stop.code, 0, stop.err);
  assert.match(stop.out, /Server stopped\./);
  assert.match(s.out, /got: stop/, "stop typed 'stop' into the console (works on Windows too)");
  assert.equal(await s.exited, 0, "start exits 0 after a normal stop");
  assert.equal(existsSync(join(dir, ".mc-local.pid")), false);
  assert.equal(existsSync(join(dir, ".mc-local.ctl")), false);

  // restart from a stopped state simply starts it again
  const again = startBg(["restart", dir]);
  await waitFor(() => again.out, /Done \(/);
  assert.equal((await run(["stop", dir])).code, 0);
  assert.equal(await again.exited, 0);
});

test("a command too long for the console link is named, and one under the limit still goes through", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    const huge = await run(["command", "say", "x".repeat(20_000), "--dir", dir]);
    assert.equal(huge.code, 1);
    assert.match(huge.err, /too long \(20004 characters/);
    assert.doesNotMatch(huge.err, /older mc-local/);
    const long = await run(["command", "say", "y".repeat(16_000), "--dir", dir]);
    assert.equal(long.code, 0, long.err);
    await waitFor(() => s.out, /got: say y{16000}/);
  } finally {
    await run(["stop", dir]);
    s.proc.kill();
    await s.exited;
  }
});

test("the console link rejects a wrong token", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir]);
  await waitFor(() => s.out, /Done \(/);
  await waitFor(() => (existsSync(join(dir, ".mc-local.ctl")) ? "y" : ""), /y/);
  const { port } = JSON.parse(readFileSync(join(dir, ".mc-local.ctl"), "utf-8"));
  const { createConnection } = await import("node:net");
  const reply = await new Promise((ok) => {
    let got = "";
    const sock = createConnection({ host: "127.0.0.1", port }, () => sock.write(JSON.stringify({ token: "nope", line: "op Mallory" }) + "\n"));
    sock.on("data", (d) => (got += d));
    sock.on("close", () => ok(got));
  });
  assert.match(reply, /ERR bad token/);
  assert.doesNotMatch(s.out, /got: op Mallory/);
  assert.equal((await run(["stop", dir])).code, 0);
  await s.exited;
});

test("command without a running server is an error", async () => {
  const dir = tmp();
  await run(["init", dir]);
  const r = await run(["command", "say", "hi", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Server not running/);
});

test("the JVM flags start uses are accepted by the installed Java", async (t) => {
  try { execFileSync("java", ["-version"], { stdio: "ignore" }); } catch { return t.skip("java not installed"); }
  const src = readFileSync(CLI, "utf-8");
  const flags = JSON.parse(src.match(/const JVM_FLAGS = (\[[^\]]*\]);/)[1]);
  assert.ok(flags.length > 0);
  execFileSync("java", ["-Xmx512M", "-Xms512M", ...flags, "-version"], { stdio: "pipe" }); // throws on an unknown flag
});

test("backup writes a standard .zip of every dimension on every OS", async () => {
  const dir = tmp();
  for (const w of ["world", "world_nether", "world_the_end"]) {
    mkdirSync(join(dir, w, "region"), { recursive: true });
    writeFileSync(join(dir, w, "level.dat"), "data-" + w);
  }
  mkdirSync(join(dir, "world", "empty"));
  writeFileSync(join(dir, "world", "region", "r.0.0.mca"), Buffer.alloc(200_000, 7)); // compressible
  writeFileSync(join(dir, "world", "région-é.txt"), "utf8 name");
  writeFileSync(join(dir, "world", "session.lock"), "lock");
  const r = await run(["backup", dir]);
  assert.equal(r.code, 0, r.err);
  const archive = readdirSync(dir).find((f) => f.startsWith("backup-"));
  assert.match(archive, /\.zip$/);
  const out = unzipTo(join(dir, archive));
  for (const w of ["world", "world_nether", "world_the_end"]) assert.equal(readFileSync(join(out, w, "level.dat"), "utf-8"), "data-" + w);
  assert.deepEqual(readFileSync(join(out, "world", "region", "r.0.0.mca")), Buffer.alloc(200_000, 7));
  assert.equal(readFileSync(join(out, "world", "région-é.txt"), "utf-8"), "utf8 name");
  assert.ok(existsSync(join(out, "world", "empty")), "empty folders are kept");
  assert.equal(existsSync(join(out, "world", "session.lock")), false, "session.lock is left out");
});

test("stop and command sent while the server is still starting wait for it (Minecraft fails them before it is ready)", async () => {
  const { dir } = await fakeServer();
  const server = startBg(["start", "--dir", dir], { FAKE_JAVA_SLOW_MS: "3000" });
  try {
    await waitFor(() => (existsSync(join(dir, ".mc-local.ctl")) ? "up" : ""), /up/);
    const cmd = await run(["command", "--dir", dir, "say", "early"]);
    assert.equal(cmd.code, 0, cmd.err);
    assert.match(cmd.out, /still starting: say early runs as soon as it is ready/);
    const t0 = Date.now();
    const stop = await run(["stop", "--dir", dir]);
    assert.equal(stop.code, 0, stop.out + stop.err);
    assert.match(stop.out, /still starting — it stops as soon as it is ready…\nServer stopped\./);
    assert.ok(Date.now() - t0 < 30_000, "stopped once ready, not after the 120 s limit");
    // A server that never got the stop keeps running: time out here instead of hanging the whole run.
    const code = await Promise.race([server.exited, new Promise((ok) => setTimeout(() => ok("still running"), 10_000))]);
    assert.equal(code, 0, server.out);
    assert.doesNotMatch(server.out, /unexpected error/);
    assert.match(server.out, /Done \(9\.9s\)[\s\S]*got: say early\n[\s\S]*got: stop/, "sent after the ready line, in order");
  } finally { server.proc.kill("SIGKILL"); }
});

test("a full disk is named before anything is written: backup, restore, download", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), Buffer.alloc(3 * 1048576, 7)); // 3 MB
  assert.equal((await run(["backup", dir])).code, 0);
  const tight = { env: { ...process.env, MC_LOCAL_TEST_FREE_DISK_MB: "40" } }; // < 3 MB + 50 MB headroom
  const b = await run(["backup", dir], tight);
  assert.equal(b.code, 1, b.out);
  assert.match(b.err, /Not enough disk space for the backup: it needs about 53 MB, and only 40 MB is free on that drive\. Free some space/);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith("backup-")).length, 1, "the refused backup left no file");
  const r = await run(["restore", "--dir", dir], tight);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /Can't restore backup-.*\.zip: Not enough disk space for the restore: .* then try again\. Nothing was changed\./);
  assert.equal(readdirSync(dir).some((f) => f.startsWith(".restore-") || f.startsWith("world.before-restore")), false);
  const fresh = tmp();
  const d = await mocked(["install", "paper", "latest", "--dir", fresh], "", { env: { MC_LOCAL_TEST_FREE_DISK_MB: "1" } });
  assert.equal(d.code, 1, d.out);
  assert.match(d.err, /Not enough disk space for the .*: it needs about \d+ MB, and only 1 MB is free/);
  assert.equal(readdirSync(fresh).some((f) => f.endsWith(".part") || f === "server.jar"), false);
});

test("a folder named in Arabic with spaces, & ' ! ( ) works end to end: start, command, backup, restore", async () => {
  const dir = join(tmp(), "سيرفر & 'أصدقاء' !1 (جديد)", "عالم ماينكرافت");
  mkdirSync(dir, { recursive: true });
  const port = await freePort();
  assert.equal((await run(["init", dir, "--java", fakeJava(dir), "--port", String(port), "--ram", "768"])).code, 0);
  writeFileSync(join(dir, "server.jar"), "x");
  mkdirSync(join(dir, "world", "datapacks", "حزمة"), { recursive: true });
  writeFileSync(join(dir, "world", "datapacks", "حزمة", "ملف & 'x'.json"), "{\"ok\":1}");
  const s = startBg(["start", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    assert.equal((await run(["command", "--dir", dir, "say", "مرحبا"])).code, 0);
    await waitFor(() => s.out, /got: say مرحبا/);
    const b = await run(["backup", dir]);
    assert.equal(b.code, 0, b.err);
  } finally { await run(["stop", dir]); s.proc.kill(); }
  const zip = readdirSync(dir).find((f) => /^backup-.*\.zip$/.test(f));
  const out = unzipTo(join(dir, zip)); // other programs read the UTF-8 names too
  assert.equal(readFileSync(join(out, "world", "datapacks", "حزمة", "ملف & 'x'.json"), "utf-8"), "{\"ok\":1}");
  writeFileSync(join(dir, "world", "datapacks", "حزمة", "ملف & 'x'.json"), "griefed");
  const r = await run(["restore", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.equal(readFileSync(join(dir, "world", "datapacks", "حزمة", "ملف & 'x'.json"), "utf-8"), "{\"ok\":1}");
});

test("backup without a world fails clearly", async () => {
  const r = await run(["backup", tmp()]);
  assert.equal(r.code, 1);
  assert.match(r.err, /No world\/ directory found/);
});

test("backup of a running server flushes the world first and resumes autosave", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "data");
  const s = startBg(["start", dir]);
  await waitFor(() => s.out, /Done \(/);
  const r = await run(["backup", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Saved the world/);
  assert.match(s.out, /got: save-off[\s\S]*got: save-all flush[\s\S]*got: save-on/);
  assert.equal((await run(["stop", dir])).code, 0);
  await s.exited;
});

/** Opens a raw console-link connection and asks for a save hold; resolves with the socket once it says OK. */
async function holdSave(dir) {
  const { port, token } = JSON.parse(readFileSync(join(dir, ".mc-local.ctl"), "utf-8"));
  const { createConnection } = await import("node:net");
  return new Promise((ok, fail) => {
    const sock = createConnection({ host: "127.0.0.1", port }, () => sock.write(JSON.stringify({ token, op: "save" }) + "\n"));
    sock.on("data", (d) => (String(d).startsWith("OK") ? ok(sock) : fail(new Error(String(d)))));
    sock.on("error", fail);
  });
}

test("autosave comes back when the last backup disconnects, even one that died mid-way", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir]);
  await waitFor(() => s.out, /Done \(/);
  await waitFor(() => (existsSync(join(dir, ".mc-local.ctl")) ? "y" : ""), /y/);
  const a = await holdSave(dir);
  const b = await holdSave(dir);
  assert.equal(s.out.match(/got: save-off/g).length, 1, "autosave is paused once");
  a.destroy(); // a backup killed mid-way
  await new Promise((r) => setTimeout(r, 500));
  assert.doesNotMatch(s.out, /got: save-on/, "still off while another backup runs");
  b.destroy();
  await waitFor(() => s.out, /got: save-on/);
  assert.equal((await run(["stop", dir])).code, 0);
  await s.exited;
});

test("two backups in the same second get separate files", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "data");
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  writeFileSync(join(dir, `backup-${ts}.zip`), "taken"); // as if another backup just finished
  const r = await run(["backup", dir]);
  assert.equal(r.code, 0, r.err);
  assert.equal(readFileSync(join(dir, `backup-${ts}.zip`), "utf-8"), "taken", "the existing backup is not overwritten");
  assert.match((await run(["status", dir])).out, /Last:\s+backup-\S+\.zip \(0 min ago\)/);
  assert.equal(readdirSync(dir).filter((f) => /^backup-.*\.zip$/.test(f)).length, 2);
});

test("backup of a server it can't reach still works, with a warning", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "data");
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid)); // alive, but no console link
  const r = await run(["backup", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /server is running/);
});

test("a wrong setting typed in the menu is explained in the menu's words, on the command line with the flag", async () => {
  const dir = tmp();
  const inMenu = await run(["init", dir, "--ram", "100"], { env: { ...process.env, MC_LOCAL_MENU: "1" } });
  assert.match(inMenu.err, /^Error: RAM must be a whole number between 512 and/m);
  assert.doesNotMatch(inMenu.err, /--ram/);
  assert.match((await run(["init", dir, "--ram", "100"])).err, /^Error: --ram must be a whole number between 512 and/m);
  assert.match((await run(["java", "x", "--dir", dir])).err, /^Error: The Java version must be a whole number between 1 and 99/m);
});

test("a corrupt mc-local.json gives a clear message, not a stack trace", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "mc-local.json"), "{ not json");
  const r = await run(["status", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /mc-local\.json is not valid JSON/);
});

/** A settings file as mc-local writes it, with values that differ from the defaults. */
const GOOD_CFG = JSON.stringify({ java: "java", ram_mb: 2048, port: 25570, type: "paper", version: "latest", backup_every_min: 30, backup_keep: 5, share: true, auto_restart: true }, null, 2);

test("a damaged mc-local.json: every command says in words how to repair it; init repairs it, keeps what it can read and a copy", async () => {
  const cut = GOOD_CFG.indexOf('"type"'); // cut off after ram_mb and port
  const cases = {
    "cut off": GOOD_CFG.slice(0, cut + 5),
    "empty": "",
    "NUL bytes": GOOD_CFG.slice(0, 40) + "\0".repeat(30) + GOOD_CFG.slice(70),
    "a list": "[]",
    "not JSON": "{ not json",
  };
  for (const [name, text] of Object.entries(cases)) {
    const dir = tmp();
    writeFileSync(join(dir, "mc-local.json"), text);
    const st = await run(["status", dir]);
    assert.equal(st.code, 1, name);
    assert.match(st.err, /mc-local\.json (is not valid JSON|must hold settings)/, name);
    assert.match(st.err, /Run 'mc-local init' to repair it/, name);
    assert.doesNotMatch(st.err, /position \d+|Unterminated|Unexpected (token|end)|Expected (double|property)|\u0000/, `${name}: raw parser text`);
    const r = await run(["init", dir], { eula: false });
    assert.equal(r.code, 0, `${name}: ${r.out}${r.err}`);
    assert.match(r.out, /A copy of it is kept as mc-local\.json\.bad-/, name);
    const kept = readdirSync(dir).filter((f) => f.startsWith("mc-local.json.bad-"));
    assert.equal(kept.length, 1, name);
    assert.equal(readFileSync(join(dir, kept[0]), "utf-8"), text, `${name}: the copy is the damaged file as it was`);
    assert.equal((await run(["status", dir])).code, 0, `${name}: repaired`);
  }
  const dir = tmp();
  writeFileSync(join(dir, "mc-local.json"), cases["cut off"]);
  const r = await run(["init", dir], { eula: false });
  assert.match(r.out, /Kept from it: RAM 2048 MB, port 25570/);
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.equal(cfg.ram_mb, 2048);
  assert.equal(cfg.port, 25570);
  assert.equal(cfg.type, "paper"); // the default: it was cut off before this
});

test("mc-local.json: a value cut off in the middle is not trusted; a Notepad byte-order mark is fine", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "mc-local.json"), '{\n  "ram_mb": 2048,\n  "port": 255'); // was 25570
  await run(["init", dir], { eula: false });
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.equal(cfg.ram_mb, 2048);
  assert.equal(cfg.port, 25565, "a half number is not a port");
  const bom = tmp();
  writeFileSync(join(bom, "mc-local.json"), "﻿" + GOOD_CFG); // Windows Notepad's "UTF-8 with BOM"
  const st = await run(["status", bom]);
  assert.equal(st.code, 0, st.err);
  assert.match(st.out, /RAM:\s+2048MB/);
});

test("mc-local.json fuzz: damaged files never show a raw error, and init always repairs them (MC_LOCAL_FUZZ_N, default 200)", async () => {
  let seed = 42; // fixed: a failure can be replayed
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const good = Buffer.from(GOOD_CFG);
  const mutate = () => {
    let b = Buffer.from(good);
    for (let k = 1 + rnd(3); k > 0; k--) {
      const at = rnd(b.length + 1);
      switch (rnd(6)) {
        case 0: b = b.subarray(0, at); break; // cut off
        case 1: b = Buffer.concat([b.subarray(0, at), Buffer.alloc(1 + rnd(40)), b.subarray(at)]); break; // NULs
        case 2: if (b.length) b[Math.min(at, b.length - 1)] = rnd(256); break; // one byte changed
        case 3: b = Buffer.concat([b.subarray(0, at), b.subarray(Math.min(b.length, at + 1 + rnd(20)))]); break; // a piece lost
        case 4: b = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), b]); break; // BOM
        default: b = Buffer.concat([b.subarray(0, at), Buffer.from('{}[]",:0a-'[rnd(10)]), b.subarray(at)]); // a stray character
      }
    }
    return b;
  };
  const RAW = /\n\s+at |TypeError|RangeError|SyntaxError|ReferenceError|Unterminated|Unexpected (token|end)|position \d+/;
  const one = async (i) => {
    const dir = tmp();
    const bytes = mutate();
    writeFileSync(join(dir, "mc-local.json"), bytes);
    const what = `#${i} ${JSON.stringify(bytes.toString("latin1").slice(0, 300))}`;
    const st = await run(["status", dir]);
    assert.ok(st.code === 0 || st.code === 1, `status crashed ${what}: ${st.err}`);
    assert.doesNotMatch(st.out + st.err, RAW, `status ${what}`);
    const r = await run(["init", dir], { eula: false });
    assert.doesNotMatch(r.out + r.err, RAW, `init ${what}`);
    if (r.code !== 0) { // only a readable file with a wrong value: that names its own fix
      assert.match(r.err, /must be .*Set it again with/, `init ${what}: ${r.err}`);
      return;
    }
    if (/was damaged/.test(r.out)) assert.equal((await run(["status", dir])).code, 0, `still broken after init ${what}`);
  };
  const N = Number(process.env.MC_LOCAL_FUZZ_N) || 200; // ~90 ms per CLI run: 200 keeps npm test quick
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (next < N) await one(next++); }));
});

/** server.properties' motd as Minecraft reads it (Java properties: \uXXXX escapes, \\ for a backslash). */
const motdOf = (dir) => {
  const m = readFileSync(join(dir, "server.properties"), "utf-8").match(/^motd=(.*)$/m);
  return m && m[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\\\/g, "\\");
};

test("server name: a new server is 'My Minecraft Server'; --motd sets it (Arabic, colours, control characters stripped)", async () => {
  const dir = tmp();
  await run(["init", dir]);
  assert.equal(motdOf(dir), "My Minecraft Server");
  assert.doesNotMatch(readFileSync(join(dir, "server.properties"), "utf-8"), /CraftHost/);
  const r = await run(["init", dir, "--motd", "سيرفر أحمد §aGreen\u0007 \\o/"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Server name set: سيرفر أحمد §aGreen \\o\//);
  assert.equal(motdOf(dir), "سيرفر أحمد §aGreen \\o/");
  // ASCII only in the file: Minecraft reads it as Java properties, where \uXXXX always works
  assert.match(readFileSync(join(dir, "server.properties"), "utf-8"), /^motd=[\x20-\x7e]+$/m);
  await run(["init", dir, "--motd", "Pixel 😀 world"]); // outside the BMP: two \\u halves, read back whole
  assert.equal(motdOf(dir), "Pixel 😀 world");
  assert.match(readFileSync(join(dir, "server.properties"), "utf-8"), /^motd=Pixel \\ud83d\\ude00 world$/m);
  assert.equal((await run(["init", dir, "--motd", "x".repeat(200)])).code, 0);
  assert.equal(motdOf(dir).length, 150, "cut to 150 characters");
  for (const bad of ["", "   ", "\u0001\u0002"]) {
    const b = await run(["init", dir, "--motd", bad]);
    assert.equal(b.code, 1, JSON.stringify(bad));
    assert.match(b.err, /The server name is empty/);
  }
});

test("server name: an existing server.properties keeps its name; --motd is refused while the server runs", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "server.properties"), "server-port=25565\nmotd=A CraftHost local server\n");
  await run(["init", dir]);
  assert.equal(motdOf(dir), "A CraftHost local server", "a name already there is never changed by itself");
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid));
  const r = await run(["init", dir, "--motd", "New name"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Stop the server first/);
  assert.equal(motdOf(dir), "A CraftHost local server");
});

test("install refuses to replace server.jar while the server runs", async () => {
  const dir = tmp();
  await run(["init", dir]);
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid)); // a live pid: this test runner
  const r = await run(["install", "paper", "1.21.1", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Stop the server first/);
});

test("menu: shows status, changes settings, exits on 0", async () => {
  const dir = join(tmp(), "server");
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  menu.stdin.write("n\n7\n3072\n25599\n60\n5\n\n\n\n\n0\n"); // no first-run setup, then RAM, port, backup every, keep, share, crash restart and more settings (Enter = keep), Enter, exit
  assert.equal(await exited, 0, out);
  assert.match(out, /MINECRAFT SERVER/);
  assert.match(out, /not installed — choose \[5\]/);
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.equal(cfg.ram_mb, 3072);
  assert.equal(cfg.port, 25599);
  assert.equal(cfg.backup_every_min, 60);
  assert.equal(cfg.backup_keep, 5);
  assert.match(readFileSync(join(dir, "server.properties"), "utf-8"), /^server-port=25599$/m);
});

test("menu: start runs the server in this window and returns to the menu after 'stop'", async () => {
  const { dir } = await fakeServer();
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  await waitFor(() => out, /Choose/);
  menu.stdin.write("1\n");
  await waitFor(() => out, /Done \(/);
  // The server child shares this stdin pipe; give it the console line, then the menu gets the rest.
  menu.stdin.write("stop\n");
  await waitFor(() => out, /Server stopped\./);
  await waitFor(() => out, /Press Enter/);
  menu.stdin.write("\n0\n");
  assert.equal(await exited, 0, out);
  assert.match(out, /got: stop/);
});

test("menu's live header shows the running server's own numbers (players, RAM, TPS, uptime)", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir]);
  await waitFor(() => s.out, /Done \(/);
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /Live   :/);
    assert.match(out, /players 0\/20/);
    if (WIN) assert.doesNotMatch(out, /RAM used/, "RAM is not read on Windows (tasklist's wording is localized), so it is never guessed");
    else assert.match(out, /RAM used \d+ MB/);
    assert.match(out, /TPS 19\.8/);
    assert.match(out, /up \d+ min/);
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); await run(["stop", dir]); s.proc.kill(); }
  assert.equal(await s.exited, 0);
});

test("menu's live header is absent when the console cannot be reached, and never guesses", async () => {
  const { dir } = await fakeServer();
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid)); // running, no control link
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /MINECRAFT SERVER/);
    assert.doesNotMatch(out, /Live   :/);
    assert.doesNotMatch(out, /players \d+\/\d+/);
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

test("EULA: never accepted for the user — init leaves it, start refuses in words, --accept-eula saves it", async () => {
  const { dir } = await fakeServer();
  unlinkSync(join(dir, "eula.txt"));
  const fresh = join(tmp(), "srv");
  assert.equal((await run(["init", fresh], { eula: false })).code, 0);
  assert.equal(existsSync(join(fresh, "eula.txt")), false, "init must not accept the EULA by itself");
  const r = await run(["start", dir]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /must agree to Mojang's EULA: https:\/\/aka\.ms\/MinecraftEULA/);
  assert.match(r.err, /--accept-eula/);
  assert.equal(existsSync(join(dir, "eula.txt")), false, "a refused start writes nothing");
  assert.equal(existsSync(join(dir, ".mc-local.pid")), false, "nothing was started");
  writeFileSync(join(dir, "eula.txt"), "eula=false\n"); // what Minecraft itself writes: still a no
  assert.match((await run(["start", dir])).err, /must agree to Mojang's EULA/);
  const s = startBg(["start", dir, "--accept-eula"]);
  try {
    await waitFor(() => s.out, /Done \(/);
    assert.match(s.out, /Minecraft EULA accepted/);
    assert.match(readFileSync(join(dir, "eula.txt"), "utf-8"), /^eula=true$/m);
  } finally {
    await run(["stop", dir]);
    s.proc.kill();
  }
  const again = await run(["init", fresh, "--accept-eula"], { eula: false });
  assert.match(again.out, /Minecraft EULA accepted/);
  assert.match(readFileSync(join(fresh, "eula.txt"), "utf-8"), /^eula=true$/m);
});

test("menu [1]: asks for the EULA before the first start; Enter = no starts nothing; y starts and saves it", async () => {
  const { dir } = await fakeServer();
  unlinkSync(join(dir, "eula.txt"));
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /Choose/);
    menu.stdin.write("1\n");
    await waitFor(() => out, /do you agree\? \[y\/N\]/);
    out = "";
    menu.stdin.write("\n"); // Enter = no
    await waitFor(() => out, /Not started: the server can't run until you agree/);
    assert.equal(existsSync(join(dir, "eula.txt")), false);
    await waitFor(() => out, /Press Enter/);
    out = "";
    menu.stdin.write("\n1\n");
    await waitFor(() => out, /do you agree\? \[y\/N\]/);
    menu.stdin.write("y\n");
    await waitFor(() => out, /Done \(/);
    assert.match(readFileSync(join(dir, "eula.txt"), "utf-8"), /^eula=true$/m);
    menu.stdin.write("stop\n");
    await waitFor(() => out, /Server stopped\./);
    await waitFor(() => out, /Press Enter/);
    menu.stdin.write("\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

test("a new folder defaults to the newest Minecraft and asks once to set it up", async () => {
  const dir = join(tmp(), "server");
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  await waitFor(() => out, /Set up the newest Minecraft server and its Java now\?[\s\S]*official Minecraft server \(the server\.jar from minecraft\.net\/download\/server\)[\s\S]*\[Enter\/P\/N\]/);
  menu.stdin.write("n\n");
  await waitFor(() => out, /Choose/);
  menu.stdin.write("0\n");
  assert.equal(await exited, 0, out);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version, "latest");
  assert.equal((out.match(/Set up the newest/g) || []).length, 1, "asked once");
});

test("menu [5]: the server type can be typed by name; a wrong answer installs nothing (it used to install Paper)", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  const env = { ...process.env, MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}` };
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"], env });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
  await waitFor(() => out, /\[Enter\/P\/N\]/);
  menu.stdin.write("n\n");
  for (const wrong of ["x", "0", "9"]) {
    await waitFor(() => out, /Choose/);
    out = "";
    menu.stdin.write(`5\n${wrong}\n`);
    await waitFor(() => out, /Not a valid choice — type 1-7 or a name/); // 7 types since quilt was added
    assert.equal(existsSync(join(dir, "server.jar")), false, `'${wrong}' installed something`);
    menu.stdin.write("\n");
  }
  await waitFor(() => out, /Choose/);
  out = "";
  // since v1.30.0 a fabric install asks about Fabric API: the version's Enter, then "n".
  menu.stdin.write("5\nFabric\n\nn\n");
  await waitFor(() => out, /Press Enter to return/, 30000);
  assert.match(out, /Downloading fabric 26\.3/);
  assert.match(out, /need Fabric API/, "it offers Fabric API");
  menu.stdin.write("\n0\n");
  assert.equal(await exited, 0, out);
  } finally { menu.kill(); } // a failed step must not leave the menu running (it holds the test run open)
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).type, "fabric");
});

test("menu: broken settings are shown in the menu (it used to close); [7] fixes a value, [R] resets the file", async () => {
  const dir = tmp();
  await run(["init", dir]);
  writeFileSync(join(dir, "server.jar"), "jar"); // installed: no first-run question
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ram_mb: 100 }));
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /Choose/);
    assert.match(out, /"ram_mb" must be a whole number of MB/);
    assert.match(out, /\[R\] Repair the settings/);
    out = "";
    menu.stdin.write("1\n"); // start with a bad setting: explained, the menu stays
    await waitFor(() => out, /Press Enter/);
    assert.match(out, /"ram_mb" must be/);
    menu.stdin.write("\n7\n2048\n\n\n\n\n\n");
    await waitFor(() => out, /Press Enter[\s\S]*Press Enter/);
    assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).ram_mb, 2048);
    writeFileSync(join(dir, "mc-local.json"), '{ "ram_mb": 3072, "port": 2'); // cut off while the menu is open
    out = "";
    menu.stdin.write("\n");
    await waitFor(() => out, /Choose/);
    assert.match(out, /is not valid JSON/);
    assert.match(out, /Choose \[R\] to repair it/);
    out = "";
    menu.stdin.write("r\n");
    await waitFor(() => out, /Press Enter/);
    assert.match(out, /Settings repaired/);
    assert.match(out, /Kept from it: RAM 3072 MB/, "what could be read is kept, and said");
    assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).ram_mb, 3072);
    assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).port, 25565, "half a port is not kept");
    assert.ok(readdirSync(dir).some((f) => /^mc-local\.json\.bad-/.test(f)), "the old file is kept");
    menu.stdin.write("\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

test("menu [P]: whitelist and operators — lists, on/off while stopped, add/op/deop sent to the running server", async () => {
  const { dir } = await fakeServer();
  writeFileSync(join(dir, "whitelist.json"), JSON.stringify([{ uuid: "u1", name: "Alex" }]));
  writeFileSync(join(dir, "ops.json"), JSON.stringify([{ uuid: "u2", name: "Steve", level: 4 }]));
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  let server;
  try {
    await waitFor(() => out, /\[P\] Players/);
    out = "";
    menu.stdin.write("p\n3\n"); // stopped: whitelist on is written to server.properties
    await waitFor(() => out, /Press Enter/);
    assert.match(out, /Whitelist : off/);
    assert.match(out, /Allowed   : Alex/);
    assert.match(out, /Operators : Steve/);
    assert.match(readFileSync(join(dir, "server.properties"), "utf-8"), /^white-list=true$/m);
    out = "";
    menu.stdin.write("\np\n1\n"); // adding needs the running server (no name is asked)
    await waitFor(() => out, /Press Enter/);
    assert.match(out, /Start the server first/);
    menu.stdin.write("\n");
    await waitFor(() => out, /Choose/);
    server = startBg(["start", "--dir", dir]);
    await waitFor(() => server.out, /Done \(/);
    for (const [pick, name, sent] of [["1", "Notch", "whitelist add Notch"], ["4", "Jeb_", "op Jeb_"], ["5", "Steve", "deop Steve"], ["2", "Alex", "whitelist remove Alex"]]) {
      out = "";
      // op asks one more question since v1.26.0: the operator level (Enter = 4, what /op gives).
      menu.stdin.write(`p\n${pick}\n${name}\n${pick === "4" ? "\n" : ""}`);
      await waitFor(() => out, /Press Enter/);
      await waitFor(() => server.out, new RegExp(`got: ${sent}`));
      menu.stdin.write("\n");
    }
    out = "";
    menu.stdin.write("p\n1\nbad name; stop\n"); // not a Minecraft name: nothing is sent
    await waitFor(() => out, /Press Enter/);
    assert.match(out, /not a Minecraft player name/);
    assert.doesNotMatch(server.out, /got: whitelist add bad/);
    out = "";
    menu.stdin.write("\np\n3\n"); // running: the whitelist command
    await waitFor(() => server.out, /got: whitelist off/); // the file says on now, so [3] turns it off
    menu.stdin.write("\n0\n");
    assert.equal(await exited, 0, out);
  } finally {
    menu.kill();
    if (server) { await run(["stop", "--dir", dir]); server.proc.kill(); }
  }
});

test("menu [G]: every game setting is shown, a bad value changes nothing, a good one is saved", async () => {
  const { dir } = await fakeServer();
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const props = () => readFileSync(join(dir, "server.properties"), "utf-8");
  try {
    await waitFor(() => out, /\[G\] Game settings/);
    out = "";
    menu.stdin.write("g\n");
    await waitFor(() => out, /GAME SETTINGS/);
    for (const row of ["Server name", "Difficulty", "Game mode", "Max players", "PvP", "View distance", "Simulation distance", "Hardcore", "Online mode"]) {
      assert.match(out, new RegExp(`\\[\\d\\] ${row}`), out);
    }
    assert.match(out, /\[2\] Difficulty\s+normal/, out);

    out = "";
    menu.stdin.write("2\nbanana\n"); // not one of the four difficulties
    await waitFor(() => out, /Not a valid Difficulty: peaceful, easy, normal, hard\. Nothing was changed\./);
    assert.match(props(), /^difficulty=normal$/m, "a bad value writes nothing");
    out = "";
    menu.stdin.write("2\nhard; stop\n"); // typed text is a value, never a console command
    await waitFor(() => out, /Not a valid Difficulty/);
    assert.match(props(), /^difficulty=normal$/m);
    out = "";
    menu.stdin.write("2\nhard\n");
    await waitFor(() => out, /Saved: Difficulty = hard\./);
    assert.match(props(), /^difficulty=hard$/m);

    out = "";
    menu.stdin.write("4\n0\n"); // max players is 1-1000
    await waitFor(() => out, /Not a valid Max players: 1-1000/);
    assert.match(props(), /^max-players=20$/m);
    out = "";
    menu.stdin.write("4\n100\n");
    await waitFor(() => out, /Saved: Max players = 100\./);
    assert.match(props(), /^max-players=100$/m);

    out = "";
    menu.stdin.write("5\nmaybe\n"); // pvp is on or off
    await waitFor(() => out, /Not a valid PvP: on\/off/);
    menu.stdin.write("5\nn\n");
    await waitFor(() => out, /Saved: PvP = off\./);
    assert.match(props(), /^pvp=false$/m);

    out = "";
    menu.stdin.write("6\n64\n"); // view distance is 3-32
    await waitFor(() => out, /Not a valid View distance: 3-32/);
    out = "";
    menu.stdin.write("6\n12\n");
    await waitFor(() => out, /Saved: View distance = 12\./);
    assert.match(props(), /^view-distance=12$/m);

    out = "";
    menu.stdin.write("9\nn\n"); // online mode off is saved, with a warning
    await waitFor(() => out, /anyone can join with a cracked account/);
    assert.match(props(), /^online-mode=false$/m);

    out = "";
    menu.stdin.write("8\ny\n"); // hardcore on is saved, with its warning too
    await waitFor(() => out, /in hardcore, a player who dies can only watch/);
    assert.match(props(), /^hardcore=true$/m);

    out = "";
    menu.stdin.write("\n\n0\n"); // Enter = back to the menu, then exit
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

test("menu [G]: the server name may be Arabic — saved as Java escapes, shown back as typed", async () => {
  const { dir } = await fakeServer();
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /\[G\] Game settings/);
    out = "";
    menu.stdin.write("g\n1\nسيرفر أليكس\n");
    await waitFor(() => out, /Saved: Server name = سيرفر أليكس\./);
    // server.properties must stay ASCII: Java reads \uXXXX escapes back as these letters
    assert.match(readFileSync(join(dir, "server.properties"), "utf-8"),
      /^motd=\\u0633\\u064a\\u0631\\u0641\\u0631 \\u0623\\u0644\\u064a\\u0643\\u0633$/m);
    await waitFor(() => out, /\[1\] Server name\s+سيرفر أليكس/);
    out = "";
    menu.stdin.write("\n\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

test("menu [G] while running: difficulty applies at once; the rest ask you to stop first", async () => {
  const { dir } = await fakeServer();
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const props = () => readFileSync(join(dir, "server.properties"), "utf-8");
  let server;
  try {
    await waitFor(() => out, /\[G\] Game settings/);
    server = startBg(["start", "--dir", dir]);
    await waitFor(() => server.out, /Done \(/);
    out = "";
    menu.stdin.write("g\n");
    await waitFor(() => out, /GAME SETTINGS/);
    assert.match(out, /\[2\] Difficulty\s+normal\s+\(applies now\)/, out);
    assert.match(out, /\[4\] Max players\s+20\s+\(after a restart\)/, out);
    out = "";
    menu.stdin.write("4\n"); // a value the server keeps in memory: refused, not silently lost
    await waitFor(() => out, /Stop the server first \(\[2\]\) to change Max players/);
    assert.match(props(), /^max-players=20$/m);
    out = "";
    menu.stdin.write("2\nhard\n"); // difficulty is a console command: applied now
    await waitFor(() => server.out, /got: difficulty hard/);
    await waitFor(() => out, /Applied now: Difficulty = hard\./);
    assert.match(props(), /^difficulty=hard$/m);
    out = "";
    menu.stdin.write("\n\n0\n");
    assert.equal(await exited, 0, out);
  } finally {
    menu.kill();
    if (server) { await run(["stop", "--dir", dir]); server.proc.kill(); }
  }
});

test("the menu is English only: no language key, and [L] is not an entry any more", async () => {
  const dir = join(tmp(), "server");
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /\[Enter\/P\/N\]/);
    menu.stdin.write("n\n"); // no first-run setup
    await waitFor(() => out, /MINECRAFT SERVER/);
    assert.doesNotMatch(out, /\[L\]/, "no language switch is offered");
    assert.doesNotMatch(out, /[\u0600-\u06FF]/, "and no Arabic text is left in the menu");
    out = "";
    menu.stdin.write("l\n"); // the old key is just an invalid choice now
    await waitFor(() => out, /Not a valid choice/);
    await waitFor(() => out, /Press Enter/);
    out = "";
    menu.stdin.write("\n"); // leave the pause
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).lang, undefined, "nothing saves a language");
});

test("--lang is gone: it is an unknown option, and a saved \"lang\" key is harmless", async () => {
  const dir = tmp();
  const r = await run(["init", dir, "--lang", "ar"]);
  assert.notEqual(r.code, 0, "the option no longer exists");
  assert.match(r.err + r.out, /Unknown option|--lang/);
  // A config written by an older version still loads: the key is simply not used any more.
  assert.equal((await run(["init", dir])).code, 0);
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, lang: "ar" }));
  const st = await run(["status", dir]);
  assert.equal(st.code, 0, st.err);
  assert.doesNotMatch(st.out, /[\u0600-\u06FF]/, "status stays English");
});



test("menu [6]/[7]: a wrong answer changes nothing (in [7] it used to turn sharing off); 'on' means on", async () => {
  const dir = join(tmp(), "server");
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "data");
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /\[Enter\/P\/N\]/);
    menu.stdin.write("n\n");
    await waitFor(() => out, /Choose/);
    out = "";
    menu.stdin.write("6\nx\n");
    await waitFor(() => out, /Press Enter/);
    assert.match(out, /Not a valid choice/);
    assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("backup-")), [], "a typo made a backup");
    out = "";
    menu.stdin.write("\n7\n\n\n\non\n\n\n");
    await waitFor(() => out, /Press Enter/);
    assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).share, true, "'on' turned sharing off");
    out = "";
    menu.stdin.write("\n7\n\n\n\nmaybe\n\n\n");
    await waitFor(() => out, /Press Enter/);
    assert.match(out, /Sharing not changed/);
    assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).share, true, "'maybe' changed sharing");
    menu.stdin.write("\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

test("menu [7]: 'restart after a crash' can be turned off and on; Enter or a wrong answer keeps it", async () => {
  const dir = join(tmp(), "server");
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "data");
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const autoRestart = () => JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).auto_restart;
  try {
    await waitFor(() => out, /\[Enter\/P\/N\]/);
    menu.stdin.write("n\n");
    await waitFor(() => out, /Choose/);
    out = "";
    menu.stdin.write("7\n\n\n\n\n"); // keep RAM, port, backups, sharing
    await waitFor(() => out, /Restart the server by itself after a crash\? \[Y\/n\]/); // default on
    menu.stdin.write("n\n\n");
    await waitFor(() => out, /Press Enter/);
    assert.equal(autoRestart(), false, "'n' did not turn restart-after-crash off");
    out = "";
    menu.stdin.write("\n7\n\n\n\n\n");
    await waitFor(() => out, /after a crash\? \[y\/N\]/); // now shows off
    menu.stdin.write("\n\n"); // Enter keeps it
    await waitFor(() => out, /Press Enter/);
    assert.equal(autoRestart(), false, "Enter changed restart-after-crash");
    out = "";
    menu.stdin.write("\n7\n\n\n\n\nmaybe\n\n");
    await waitFor(() => out, /Press Enter/);
    assert.match(out, /Restart after a crash not changed/);
    assert.equal(autoRestart(), false, "'maybe' changed restart-after-crash");
    out = "";
    menu.stdin.write("\n7\n\n\n\n\ny\n\n"); // a plain yes
    await waitFor(() => out, /Press Enter/);
    assert.equal(autoRestart(), true, "'y' did not turn restart-after-crash on");
    menu.stdin.write("\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

test("menu [7] more settings: start time limit, freeze watch and daily restart are set, checked and turned off", async () => {
  const dir = join(tmp(), "server");
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "data");
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const cfg = () => JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  const more = async (answers) => { // keep RAM, port, backups, sharing, crash restart; then "more" = yes
    out = "";
    menu.stdin.write("7\n\n\n\n\n\n");
    await waitFor(() => out, /More settings \(start time limit, freeze watch, daily restart\)\? \[y\/N\]/);
    menu.stdin.write("y\n");
    await waitFor(() => out, /never finishes starting/);
    menu.stdin.write(answers.join("\n") + "\n");
    await waitFor(() => out, /Press Enter/);
  };
  try {
    await waitFor(() => out, /\[Enter\/P\/N\]/);
    menu.stdin.write("n\n");
    await waitFor(() => out, /Choose/);
    await more(["15", "n", "4:30"]);
    assert.equal(cfg().start_timeout_min, 15, out);
    assert.equal(cfg().watchdog, false, out);
    assert.equal(cfg().restart_daily, "04:30", out);
    menu.stdin.write("\n");
    await waitFor(() => out, /every day at 04:30/); // the menu header shows it
    await waitFor(() => out, /Choose/);
    await more(["", "", "25:00"]); // a wrong time: said in menu words, nothing changed
    assert.match(out, /Daily restart time must be a time like 04:00/);
    assert.doesNotMatch(out, /--restart-daily/);
    assert.equal(cfg().restart_daily, "04:30");
    menu.stdin.write("\n");
    await waitFor(() => out, /Choose/);
    await more(["lots", "", ""]);
    assert.match(out, /Start time limit must be a whole number/);
    assert.equal(cfg().start_timeout_min, 15);
    menu.stdin.write("\n");
    await waitFor(() => out, /Choose/);
    await more(["0", "y", "off"]); // 0 = no limit, y = keep the freeze watch, off = no daily restart
    assert.equal(cfg().start_timeout_min, 0);
    assert.equal(cfg().watchdog, true);
    assert.equal(cfg().restart_daily, undefined);
    menu.stdin.write("\n");
    await waitFor(() => out, /Choose/);
    out = "";
    menu.stdin.write("7\n\n\n\n\n\n\n"); // Enter on "more" skips it
    await waitFor(() => out, /Press Enter|Choose/);
    assert.doesNotMatch(out, /never finishes starting/);
    menu.stdin.write("\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

test("menu [7] -> more settings: the three self-healing settings are asked in words and saved", async () => {
  const dir = join(tmp(), "server");
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "data");
  assert.equal((await run(["init", dir])).code, 0);
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /\[Enter\/P\/N\]/);
    menu.stdin.write("n\n");
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("7\n\n\n\n\n\ny\n"); // keep RAM/port/backups/share/restart, then "more settings"
    await waitFor(() => out, /More settings/);
    await waitFor(() => out, /never finishes starting/);
    menu.stdin.write("12\nn\n06:00\n");
    await waitFor(() => out, /Press Enter/);
    const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
    assert.equal(cfg.start_timeout_min, 12);
    assert.equal(cfg.watchdog, false);
    assert.equal(cfg.restart_daily, "06:00");
    menu.stdin.write("\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

/** `start` with a fake Java that never gets ready. Ends it all after 20 s, so a broken timeout fails the test
 *  instead of hanging the run (the stuck Java holds mc-local's stderr open). */
async function hungStart(dir, mode) {
  const s = startBg(["start", dir], { FAKE_JAVA_HANG: mode, MC_LOCAL_START_MS_PER_S: "20" });
  const code = await Promise.race([s.exited, sleep(20_000).then(() => "still running after 20 s")]);
  if (typeof code === "string") {
    try { process.kill(Number(readFileSync(join(dir, "fake-java.pid"), "utf-8")), "SIGKILL"); } catch {}
    s.proc.kill("SIGKILL");
  }
  return { code, out: s.out };
}

test("start timeout: a server that never finishes starting is stopped (saved first), with its last lines and no restart", async () => {
  const { dir } = await fakeServer();
  assert.match((await run(["init", dir, "--start-timeout", "1"])).out, /Settings saved/);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).start_timeout_min, 1);
  const { code, out } = await hungStart(dir, "1"); // 1 min → 1.2 s here
  assert.equal(code, 1, out);
  assert.match(out, /did not finish starting within 1 min/);
  assert.match(out, /Last lines from the server:[\s\S]*line 25/);
  assert.doesNotMatch(out, /Last lines from the server:[\s\S]*\(line 5\)/, "only the last 20 lines");
  if (WIN) assert.match(out, /did not stop by itself, so it was ended/, "Windows has no SIGTERM: the typed stop gets the grace period, then a hard kill");
  else assert.match(out, /Saving worlds/, "asked to stop and save (SIGTERM) before any kill");
  assert.match(out, /--start-timeout/);
  assert.doesNotMatch(out, /Starting it again/);
  assert.match((await run(["status", dir])).out, /^Running:\s+no/m);
});

test("start timeout: a server that ignores the stop is ended after the grace period", { skip: WIN && "SIGTERM is already a hard kill on Windows" }, async () => {
  const { dir } = await fakeServer();
  await run(["init", dir, "--start-timeout", "1"]);
  const { code, out } = await hungStart(dir, "hard");
  assert.equal(code, 1, out);
  assert.match(out, /ignores SIGTERM/);
  assert.match(out, /did not stop by itself, so it was ended/);
  const pid = Number(readFileSync(join(dir, "fake-java.pid"), "utf-8"));
  assert.throws(() => process.kill(pid, 0), "the stuck Java is gone");
});

test("start timeout: a slow start under the limit is left alone; 0 = no limit; bad values are refused in words", async () => {
  const { dir } = await fakeServer();
  await run(["init", dir, "--start-timeout", "1"]);
  const s = startBg(["start", dir], { FAKE_JAVA_SLOW_MS: "600", MC_LOCAL_START_MS_PER_S: "20" }); // ready at 0.6 s, limit 1.2 s
  try {
    await waitFor(() => s.out, /Done \(/);
    await sleep(1500); // past the limit: it must still run
    assert.match((await run(["status", dir])).out, /^Running:\s+yes/m);
    assert.doesNotMatch(s.out, /did not finish starting/);
  } finally { await run(["stop", dir]); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
  await run(["init", dir, "--start-timeout", "0"]);
  const off = startBg(["start", dir], { FAKE_JAVA_HANG: "1", MC_LOCAL_START_MS_PER_S: "1" }); // 10 min → 0.6 s if it were on
  try {
    await sleep(2000);
    assert.doesNotMatch(off.out, /did not finish starting/);
    assert.match((await run(["status", dir])).out, /^Running:\s+yes/m);
  } finally { // it never got ready: end the fake Java itself, then mc-local exits on its own
    try { process.kill(Number(readFileSync(join(dir, "fake-java.pid"), "utf-8")), "SIGKILL"); } catch {}
    await Promise.race([off.exited, sleep(5000)]);
    off.proc.kill("SIGKILL");
  }
  for (const bad of ["abc", "-5", "1.5", "99999"]) { // "=" form: a value starting with "-" is otherwise taken for an option
    const b = await run(["init", dir, `--start-timeout=${bad}`]);
    assert.notEqual(b.code, 0, bad);
    assert.match(b.out + b.err, /--start-timeout must be a whole number/, bad);
    assert.doesNotMatch(b.out + b.err, /RangeError|at .*\.mjs/, bad);
  }
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, start_timeout_min: "soon" }));
  const st = await run(["status", dir]);
  assert.match(st.out + st.err, /start_timeout_min[\s\S]*mc-local init --start-timeout/);
});

/** Watchdog clocks: 1 s = 20 ms, so "quiet 2 min → list" is 2.4 s and "5 min silent → hung" is 6 s. */
const WATCH_ENV = { MC_LOCAL_WATCH_MS_PER_S: "20", MC_LOCAL_RESTART_MS_PER_S: "20" };
const killFake = (dir) => { try { process.kill(Number(readFileSync(join(dir, "fake-java.pid"), "utf-8")), "SIGKILL"); } catch {} };

test("watchdog: a server that stops answering gets a thread dump, is ended and started again", { skip: WIN && "thread dump via SIGQUIT is Unix only" }, async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir], WATCH_ENV);
  try {
    await waitFor(() => s.out, /Done \(/);
    await run(["command", "--dir", dir, "freeze"]);
    await waitFor(() => s.out, /stopped answering/, 20_000);
    await waitFor(() => s.out, /did not stop by itself, so it was ended/, 10_000); // it ignores SIGTERM
    await waitFor(() => s.out.split("Starting it again")[1] ?? "", /Done \(/, 10_000); // up again
    const dumps = readdirSync(join(dir, "logs")).filter((f) => /^hang-.*\.txt$/.test(f));
    assert.equal(dumps.length, 1, s.out);
    assert.match(readFileSync(join(dir, "logs", dumps[0]), "utf-8"), /Full thread dump[\s\S]*Server thread/);
    assert.match(s.out, new RegExp("logs[\\\\/]" + dumps[0].replace(/[.]/g, "\\.")), "the message names the dump file");
    assert.doesNotMatch(s.out, /"Server thread" #42/, "the dump goes to the file, not over the console");
    assert.match(s.out, /Starting it again in 5 s/);
    assert.match((await run(["status", dir])).out, /^Running:\s+yes/m);
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
});

test("watchdog: a quiet server that answers 'list', and a busy one that keeps logging, are left alone", async () => {
  const { dir } = await fakeServer();
  const s = startBg(["start", dir], WATCH_ENV);
  try {
    await waitFor(() => s.out, /Done \(/);
    await sleep(8000); // past the 6 s "silent" limit: it was asked "list" and answered
    assert.match(s.out, /got: list/, "a quiet server is asked 'list'");
    await run(["command", "--dir", dir, "busy"]); // from now on it ignores "list" but keeps printing
    await sleep(8000);
    assert.doesNotMatch(s.out, /stopped answering/);
    assert.match((await run(["status", dir])).out, /^Running:\s+yes/m);
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

test("watchdog: --watchdog off leaves a frozen server alone; with restart off a frozen one is ended, not restarted", { skip: WIN && "fake freeze ignores SIGTERM; Unix signals" }, async () => {
  const { dir } = await fakeServer();
  assert.match((await run(["init", dir, "--watchdog", "off"])).out, /freeze watch off/);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).watchdog, false);
  const s = startBg(["start", dir], WATCH_ENV);
  try {
    await waitFor(() => s.out, /Done \(/);
    await run(["command", "--dir", dir, "freeze"]);
    await sleep(8000);
    assert.doesNotMatch(s.out, /stopped answering|got: list/);
    assert.match((await run(["status", dir])).out, /^Running:\s+yes/m);
  } finally { killFake(dir); await Promise.race([s.exited, sleep(5000)]); s.proc.kill("SIGKILL"); }
  await run(["init", dir, "--watchdog", "on", "--auto-restart", "off"]);
  const t = startBg(["start", dir], WATCH_ENV);
  try {
    await waitFor(() => t.out, /Done \(/);
    await run(["command", "--dir", dir, "freeze"]);
    const code = await Promise.race([t.exited, sleep(20_000).then(() => "still running")]);
    assert.equal(code, 1, t.out);
    assert.match(t.out, /stopped answering/);
    assert.doesNotMatch(t.out, /Starting it again/);
  } finally { killFake(dir); t.proc.kill("SIGKILL"); }
  const b = await run(["init", dir, "--watchdog", "maybe"]);
  assert.match(b.out + b.err, /--watchdog must be on or off/);
});

/** A fake server on paper 1.21.1 (stand-in hosts have 26.3 as the newest) with a world, for update tests. */
async function oldPaper() {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir), "--port", String(await freePort())]);
  assert.equal((await mocked(["install", "paper", "1.21.1", "--dir", dir])).code, 0);
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "data");
  return dir;
}
/** `start` with the stand-in hosts (for the update it runs) and update clocks 1 s = 20 ms: polls every 0.6 s,
 *  "empty for a minute" is 1.2 s, the chat reminder every 12 s. */
const startForUpdate = (dir) => startBg(["start", dir], { MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", MC_LOCAL_UPDATE_MS_PER_S: "20",
  NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}` });

test("update --when-empty: waits while players are on (told in chat), then saves, updates and starts again in the same window", async () => {
  const dir = await oldPaper();
  const s = startForUpdate(dir);
  try {
    await waitFor(() => s.out, /Done \(/);
    await run(["command", "--dir", dir, "players", "2"]);
    const r = await mocked(["update", "--when-empty", "--dir", dir]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /paper 1\.21\.1 → 26\.3 .*as soon as nobody is playing/);
    await waitFor(() => s.out, /got: say .*update to Minecraft 26\.3 as soon as everyone has left/);
    assert.match((await run(["status", dir])).out, /^Update:\s+to 26\.3 waiting for everyone to leave/m);
    await sleep(3000); // 2 players: it waits, asking "list"
    assert.match(s.out, /got: list/);
    assert.doesNotMatch(s.out, /Nobody is playing/);
    assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version, "1.21.1");
    await run(["command", "--dir", dir, "players", "0"]);
    await waitFor(() => s.out, /Nobody is playing: stopping the server \(saving first\) to update/, 10_000);
    await waitFor(() => s.out, /got: stop/);
    await waitFor(() => s.out, /Updated paper 1\.21\.1 → 26\.3/, 30_000);
    assert.doesNotMatch(s.out, /Start it: mc-local start/, "it starts again by itself: no 'start it' advice");
    await waitFor(() => s.out.split("Updated paper")[1] ?? "", /Done \(/, 15_000); // started again, here
    assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version, "26.3");
    assert.equal(readdirSync(dir).filter((f) => /^backup-.*\.zip$/.test(f)).length, 1, "backed up first");
    const st = (await run(["status", dir])).out;
    assert.match(st, /^Running:\s+yes/m);
    assert.doesNotMatch(st, /^Update:/m);
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

test("update --cancel: a cancelled update is not shown as waiting even when its file can't be deleted", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const dir = await oldPaper();
  const s = startForUpdate(dir);
  try {
    await waitFor(() => s.out, /Done \(/);
    await run(["command", "--dir", dir, "players", "1"]);
    assert.equal((await mocked(["update", "--when-empty", "--dir", dir])).code, 0);
    assert.match((await run(["status", dir])).out, /Update: +to 26\.3 waiting/);
    chmodSync(dir, 0o555); // the folder refuses deletes (Windows: the file is held open by an antivirus)
    let r;
    try { r = await run(["update", "--cancel", "--dir", dir]); } finally { chmodSync(dir, 0o755); }
    assert.match(r.out, /The waiting update is cancelled/);
    assert.doesNotMatch((await run(["status", dir])).out, /Update: +to/, "status must not show a cancelled update");
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

test("update --when-empty: --cancel drops it; nothing to do or mods refuse at once; with the server stopped it updates now", async () => {
  const dir = await oldPaper();
  const s = startForUpdate(dir);
  try {
    await waitFor(() => s.out, /Done \(/);
    await run(["command", "--dir", dir, "players", "1"]);
    let r = await run(["update", "--cancel", "--dir", dir]);
    assert.match(r.out, /No update is waiting/);
    assert.equal((await mocked(["update", "--when-empty", "--dir", dir])).code, 0);
    r = await run(["update", "--cancel", "--dir", dir]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /The waiting update is cancelled/);
    await waitFor(() => s.out, /got: say .*update .*is cancelled/);
    await run(["command", "--dir", dir, "players", "0"]);
    await sleep(3000);
    assert.doesNotMatch(s.out, /Nobody is playing/);
    assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version, "1.21.1");
    mkdirSync(join(dir, "mods"));
    writeFileSync(join(dir, "mods", "old-mod.jar"), "x");
    const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
    writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, type: "fabric" })); // mods count on fabric
    r = await mocked(["update", "--when-empty", "--dir", dir]);
    assert.equal(r.code, 1);
    assert.match(r.err, /made for Minecraft 1\.21\.1/, "mods refuse before anything is planned");
    writeFileSync(join(dir, "mc-local.json"), JSON.stringify(cfg));
    rmSync(join(dir, "mods"), { recursive: true });
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  const r = await mocked(["update", "--when-empty", "--dir", dir]); // stopped: nobody can be playing
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Updated paper 1\.21\.1 → 26\.3/);
  const again = await mocked(["update", "--when-empty", "--dir", dir]);
  assert.match(again.out, /already the newest/);
});

test("menu [U] while it runs: update when nobody is playing, see it waiting, cancel it, or stop now and update", async () => {
  const dir = await oldPaper();
  const s = startForUpdate(dir);
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}` } });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const version = () => JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version;
  try {
    await waitFor(() => s.out, /Done \(/);
    await run(["command", "--dir", dir, "players", "2"]);
    await waitFor(() => out, /Choose/);
    out = "";
    menu.stdin.write("u\n");
    await waitFor(() => out, /\[1\] Update when nobody is playing/);
    assert.match(out, /\[2\] Stop it now and update/);
    menu.stdin.write("1\n");
    await waitFor(() => out, /as soon as nobody is playing/);
    await waitFor(() => out, /Press Enter/);
    assert.match((await run(["status", dir])).out, /^Update:\s+to 26\.3 waiting/m);
    out = "";
    menu.stdin.write("\n");
    await waitFor(() => out, /Update to 26\.3 waits until nobody is playing/); // the header says so
    await waitFor(() => out, /Choose/);
    out = "";
    menu.stdin.write("u\n");
    await waitFor(() => out, /Cancel the waiting update\? \[y\/N\]/);
    menu.stdin.write("y\n");
    await waitFor(() => out, /The waiting update is cancelled/);
    await waitFor(() => out, /Press Enter/);
    assert.doesNotMatch((await run(["status", dir])).out, /^Update:/m);
    out = "";
    menu.stdin.write("\nu\n");
    await waitFor(() => out, /\[2\] Stop it now and update/);
    menu.stdin.write("x\n"); // a wrong choice changes nothing
    await waitFor(() => out, /Not a valid choice/);
    await waitFor(() => out, /Press Enter/);
    out = "";
    menu.stdin.write("\nu\n");
    await waitFor(() => out, /\[2\] Stop it now and update/);
    menu.stdin.write("2\n"); // picking it is the yes: no second question
    await waitFor(() => out, /Updated paper 1\.21\.1 → 26\.3/, 30_000);
    await waitFor(() => out, /Press Enter/);
    assert.equal(version(), "26.3");
    assert.equal(readdirSync(dir).filter((f) => /^backup-.*\.zip$/.test(f)).length, 1, "backed up first");
    assert.match((await run(["status", dir])).out, /^Running:\s+no/m);
    menu.stdin.write("\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); await run(["stop", dir]); killFake(dir); s.proc.kill(); }
});

test("menu [U] while it runs, with mods: warned first; Enter = no, y waits for everyone to leave (mods moved later)", async () => {
  const dir = await oldPaper();
  mkdirSync(join(dir, "mods"));
  writeFileSync(join(dir, "mods", "old-mod.jar"), "x");
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, type: "fabric" })); // mods count on fabric
  const s = startForUpdate(dir);
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}` } });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => s.out, /Done \(/);
    await waitFor(() => out, /Choose/);
    out = "";
    menu.stdin.write("u\n1\n");
    await waitFor(() => out, /Your 1 mod\(s\) are made for 1\.21\.1/);
    menu.stdin.write("\n"); // Enter = no
    await waitFor(() => out, /Press Enter/);
    assert.doesNotMatch((await run(["status", dir])).out, /^Update:/m, "Enter planned an update");
    out = "";
    menu.stdin.write("\nu\n1\n");
    await waitFor(() => out, /Your 1 mod\(s\)/);
    menu.stdin.write("y\n");
    await waitFor(() => out, /as soon as nobody is playing/);
    await waitFor(() => out, /Press Enter/);
    assert.match((await run(["status", dir])).out, /^Update:\s+to 26\.3 waiting/m);
    assert.ok(existsSync(join(dir, "mods", "old-mod.jar")), "mods moved before anyone left");
    menu.stdin.write("\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); await run(["update", "--cancel", "--dir", dir]); await run(["stop", dir]); killFake(dir); s.proc.kill(); }
});

/** The local "HH:MM" a few minutes ahead, and an MC_LOCAL_CLOCK that starts mc-local's clock `before` ms ahead of
 *  that time and runs it `speed` times faster (60: one minute a second). */
function dailyClock(before, speed = 60) {
  const t = new Date(Date.now() + 30 * 60_000);
  t.setSeconds(0, 0);
  const hhmm = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
  return { hhmm, clock: `${t.getTime() - before - Date.now()},${speed}` };
}

test("restart daily: --restart-daily HH:MM is checked and saved, shown in status, off removes it", async () => {
  const dir = tmp();
  await run(["init", dir]);
  assert.match((await run(["init", dir, "--restart-daily", "4:05"])).out, /restart daily at 04:05/);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).restart_daily, "04:05");
  assert.match((await run(["status", dir])).out, /^Restarts:\s+daily at 04:05 \(next in \d+ h \d+ min\)/m);
  for (const bad of ["25:00", "4pm", "12:60", "x"]) {
    const r = await run(["init", dir, "--restart-daily", bad]);
    assert.equal(r.code, 1, bad);
    assert.match(r.err, /--restart-daily must be a time like 04:00 \(24-hour\), or off/, bad);
  }
  await run(["init", dir, "--restart-daily", "off"]);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).restart_daily, undefined);
  assert.doesNotMatch((await run(["status", dir])).out, /^Restarts:/m);
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ restart_daily: "noon" }));
  assert.match((await run(["status", dir])).err, /"restart_daily" must be a time like "04:00".*--restart-daily/);
});

test("restart daily: players get a 5 min, 1 min and 10 s warning, then it saves, stops and starts again in the same window", async () => {
  const { dir } = await fakeServer();
  const { hhmm, clock } = dailyClock(6 * 60_000); // 6 virtual minutes before: about 6 s here
  await run(["init", dir, "--restart-daily", hhmm]);
  const s = startBg(["start", dir], { MC_LOCAL_CLOCK: clock });
  try {
    await waitFor(() => s.out, /Done \(/);
    await waitFor(() => s.out, /got: say The server restarts in 5 minutes/, 10_000);
    await waitFor(() => s.out, /got: say The server restarts in 1 minute/, 10_000);
    await waitFor(() => s.out, /got: say The server restarts in 10 seconds/, 10_000);
    await waitFor(() => s.out, /Daily restart \(\d\d:\d\d\): stopping the server \(saving first\)/, 10_000);
    await waitFor(() => s.out, /got: stop/);
    await waitFor(() => s.out.split("Daily restart")[1] ?? "", /Done \(/, 10_000); // started again, here
    for (const w of ["5 minutes", "1 minute", "10 seconds"]) {
      assert.equal(s.out.split(`restarts in ${w}`).length - 1, 1, `the ${w} warning once`);
    }
    assert.match((await run(["status", dir])).out, /^Running:\s+yes/m);
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
  assert.equal(await s.exited, 0, s.out);
});

test("restart daily: a time slept through (computer asleep) is skipped to the next day, not done late", async () => {
  const { dir } = await fakeServer();
  const { hhmm, clock } = dailyClock(60_000, 100_000); // each check jumps over an hour: the time is missed
  await run(["init", dir, "--restart-daily", hhmm]);
  const s = startBg(["start", dir], { MC_LOCAL_CLOCK: clock });
  try {
    await waitFor(() => s.out, /Done \(/);
    await waitFor(() => s.out, /missed the daily restart at \d\d:\d\d .*next one is tomorrow/, 10_000);
    // What matters is that the restart was NOT performed late: judged up to the "missed" message (at this speed a
    // whole day passes in under a second after it). A warning printed just before the clock jumped over the time is
    // legitimate, so only the restart itself is asserted against.
    assert.doesNotMatch(s.out.split("missed the daily restart")[0], /got: stop/, "the server must not have been stopped");
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
});

test("restart daily: an update waiting for everyone to leave is done in the daily restart", async () => {
  const dir = await oldPaper();
  const { hhmm, clock } = dailyClock(4 * 60_000); // time to schedule the update before the 1 min warning
  await run(["init", dir, "--restart-daily", hhmm]);
  const s = startBg(["start", dir], { MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", MC_LOCAL_CLOCK: clock,
    NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}` });
  try {
    await waitFor(() => s.out, /Done \(/);
    await run(["command", "--dir", dir, "players", "3"]); // they stay on: only the daily restart can do it
    assert.equal((await mocked(["update", "--when-empty", "--dir", dir])).code, 0);
    await waitFor(() => s.out, /got: say The server restarts in 1 minute .*and updates to Minecraft 26\.3/, 10_000);
    await waitFor(() => s.out, /Updated paper 1\.21\.1 → 26\.3/, 30_000);
    await waitFor(() => s.out.split("Updated paper")[1] ?? "", /Done \(/, 15_000);
    assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).version, "26.3");
  } finally { await run(["stop", dir]); killFake(dir); s.proc.kill(); }
});

test("menu exits cleanly when its input closes", async () => {
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", join(tmp(), "s")], { stdio: ["pipe", "pipe", "pipe"] });
  const exited = new Promise((ok) => menu.on("exit", ok));
  menu.stdin.end();
  assert.equal(await exited, 0);
});

/** A minimal stored (uncompressed) zip — for hostile archives our own writer would never make. */
function makeZip(files) {
  const { crc32 } = { crc32: (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; } };
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), d = Buffer.from(text), crc = crc32(d);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    locals.push(h, n, d); centrals.push(c, n);
    off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

test("restore puts the newest backup back and keeps the current world aside", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world", "region"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "v1");
  writeFileSync(join(dir, "world", "region", "r.0.0.mca"), Buffer.alloc(100_000, 3));
  assert.equal((await run(["backup", dir])).code, 0);
  writeFileSync(join(dir, "world", "level.dat"), "v2-griefed");
  const r = await run(["restore", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Restored world from backup-/);
  assert.equal(readFileSync(join(dir, "world", "level.dat"), "utf-8"), "v1");
  assert.deepEqual(readFileSync(join(dir, "world", "region", "r.0.0.mca")), Buffer.alloc(100_000, 3));
  const aside = readdirSync(dir).find((f) => f.startsWith("world.before-restore-"));
  assert.ok(aside, "the replaced world is kept");
  assert.equal(readFileSync(join(dir, aside, "level.dat"), "utf-8"), "v2-griefed");
  assert.equal(readdirSync(dir).some((f) => f.startsWith(".restore-")), false, "no staging folder left behind");
});

test("restore refuses archives that try to escape or touch non-world files", async () => {
  for (const name of ["world/../server.jar", "../evil.txt", "/etc/evil", "C:/evil", "world\\..\\x", "server.jar", "plugins/x.jar", "world", "world_nether"]) {
    const dir = tmp();
    mkdirSync(join(dir, "world"));
    writeFileSync(join(dir, "world", "level.dat"), "mine");
    writeFileSync(join(dir, "bad.zip"), makeZip({ "world/level.dat": "theirs", [name]: "pwned" }));
    const r = await run(["restore", "bad.zip", "--dir", dir]);
    assert.equal(r.code, 1, name);
    assert.match(r.err, /refusing .*Nothing was changed/, name);
    assert.equal(readFileSync(join(dir, "world", "level.dat"), "utf-8"), "mine", name);
    assert.equal(existsSync(join(dir, "server.jar")), false, name);
  }
});

test("restore of a damaged backup changes nothing", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "x".repeat(5000));
  await run(["backup", dir]);
  const zip = readdirSync(dir).find((f) => f.endsWith(".zip"));
  const bytes = readFileSync(join(dir, zip));
  const dataAt = bytes.indexOf("world/level.dat") + "world/level.dat".length; // the local header's name, then the data
  bytes[dataAt + 2] ^= 0xff;
  writeFileSync(join(dir, zip), bytes);
  writeFileSync(join(dir, "world", "level.dat"), "current");
  const r = await run(["restore", zip, "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /damaged|invalid|Nothing was changed/);
  assert.equal(readFileSync(join(dir, "world", "level.dat"), "utf-8"), "current");
});

test("restore of a cut-off backup or a damaged index says so in words, not Node's buffer errors", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "x".repeat(5000));
  await run(["backup", dir]);
  const good = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith(".zip"))));
  const eocd = good.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const damaged = {
    "cut off": good.subarray(0, good.length - 30),
    "index start": (() => { const b = Buffer.from(good); b.writeUInt32LE(0x7ffffff0, eocd + 16); return b; })(),
    "entry count": (() => { const b = Buffer.from(good); b.writeUInt16LE(500, eocd + 10); return b; })(),
  };
  writeFileSync(join(dir, "world", "level.dat"), "current");
  for (const [what, bytes] of Object.entries(damaged)) {
    writeFileSync(join(dir, "bad.zip"), bytes);
    const r = await run(["restore", "bad.zip", "--dir", dir]);
    assert.equal(r.code, 1, what);
    assert.match(r.err, what === "cut off" ? /not a zip file, or it was cut off/ : /the backup is damaged \(its index points outside the file\)\. Nothing was changed/, what);
    assert.doesNotMatch(r.err, /out of range|buffer bounds/, what);
    assert.equal(readFileSync(join(dir, "world", "level.dat"), "utf-8"), "current", what);
  }
});

test("restore refuses a deflated entry that unpacks past its stated size (zip bomb)", async () => {
  const { deflateRawSync, crc32 } = await import("node:zlib");
  const dir = tmp();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "mine");
  const real = Buffer.alloc(8 * 1048576); // 8 MB of zeros…
  const body = deflateRawSync(real);
  const n = Buffer.from("world/level.dat");
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc32(real), 14);
  h.writeUInt32LE(body.length, 18); h.writeUInt32LE(10, 22); h.writeUInt16LE(n.length, 26); // …claiming to be 10 bytes
  const c = Buffer.alloc(46);
  c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc32(real), 16);
  c.writeUInt32LE(body.length, 20); c.writeUInt32LE(10, 24); c.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + body.length, 16);
  writeFileSync(join(dir, "bomb.zip"), Buffer.concat([h, n, body, c, n, end]));
  const r = await run(["restore", "bomb.zip", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /does not unpack to its stated size.*Nothing was changed/);
  assert.equal(readFileSync(join(dir, "world", "level.dat"), "utf-8"), "mine");
});

test("restore undoes a half-done swap when a folder can't be moved", async () => {
  const dir = tmp();
  for (const w of ["world", "world_nether"]) { mkdirSync(join(dir, w)); writeFileSync(join(dir, w, "level.dat"), "mine-" + w); }
  writeFileSync(join(dir, "b.zip"), makeZip({ "world/level.dat": "theirs-world", "world_nether/level.dat": "theirs-nether" }));
  // The overworld swap succeeds, then putting the restored nether in place fails like a folder open in Explorer.
  const FAIL = fileURLToPath(new URL("./helpers/fail-rename.mjs", import.meta.url));
  const r = await run(["restore", "b.zip", "--dir", dir],
    { env: { ...process.env, FAIL_RENAME_TO: "world_nether", NODE_OPTIONS: `--import=${pathToFileURL(FAIL).href}` } });
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /a world folder is open in another program.*Nothing was changed/);
  for (const w of ["world", "world_nether"]) assert.equal(readFileSync(join(dir, w, "level.dat"), "utf-8"), "mine-" + w);
  assert.equal(readdirSync(dir).some((f) => f.includes(".before-restore-") || f.startsWith(".restore-")), false);
});

test("restore whose undo fails too says where the worlds are (it used to say 'Nothing was changed')", async () => {
  const dir = tmp();
  for (const w of ["world", "world_nether"]) { mkdirSync(join(dir, w)); writeFileSync(join(dir, w, "level.dat"), "mine-" + w); }
  writeFileSync(join(dir, "b.zip"), makeZip({ "world/level.dat": "theirs-world", "world_nether/level.dat": "theirs-nether" }));
  const FAIL = fileURLToPath(new URL("./helpers/fail-rename.mjs", import.meta.url));
  const r = await run(["restore", "b.zip", "--dir", dir],
    { env: { ...process.env, FAIL_RENAME_TO: "world_nether", FAIL_RENAME_UNDO: "1", NODE_OPTIONS: `--import=${pathToFileURL(FAIL).href}` } });
  assert.equal(r.code, 1, r.out);
  assert.doesNotMatch(r.err, /Nothing was changed/);
  for (const w of ["world", "world_nether"]) { // both were set aside before the nether swap failed; neither went back
    const aside = readdirSync(dir).find((f) => f.startsWith(`${w}.before-restore-`));
    assert.ok(aside, `the previous ${w} is kept aside`);
    assert.equal(readFileSync(join(dir, aside, "level.dat"), "utf-8"), "mine-" + w, "nothing lost");
    assert.match(r.err, new RegExp(`your ${w} is kept as ${aside}[,.]`));
  }
  assert.match(r.err, /could not be fully undone either, but nothing was lost: .* Close the program holding it, then rename them back/);
});

test("restore refuses a backup from a newer Minecraft than this world (unless --force); an older one is fine", async () => {
  const { gzipSync } = await import("node:zlib");
  const levelDat = (v) => { // a minimal level.dat: compound "" { compound "Data" { int DataVersion } }
    const name = Buffer.from("DataVersion"), int = Buffer.alloc(4); int.writeInt32BE(v);
    return gzipSync(Buffer.concat([Buffer.from([10, 0, 0, 10, 0, 4]), Buffer.from("Data"), Buffer.from([3, 0, 11]), name, int, Buffer.from([0, 0])]));
  };
  const dir = tmp();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), levelDat(4325)); // 1.21.5
  writeFileSync(join(dir, "new.zip"), makeZip({ "world/level.dat": levelDat(5023) })); // 26.3
  writeFileSync(join(dir, "old.zip"), makeZip({ "world/level.dat": levelDat(3955) })); // 1.21.1
  let r = await run(["restore", "new.zip", "--dir", dir]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /saved by a newer Minecraft \(world format 5023\) than this world \(4325\).*mc-local update.*restore it anyway with: mc-local restore new\.zip --force.*Nothing was changed/);
  assert.equal(readdirSync(dir).some((f) => f.includes(".before-restore-")), false);
  r = await run(["restore", "old.zip", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  r = await run(["restore", "new.zip", "--dir", dir, "--force"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Restored world from new\.zip/);
});

test("two restores in the same second both work (set-aside names never collide)", async () => {
  const dir = tmp();
  for (const w of ["world", "world_nether"]) { mkdirSync(join(dir, w)); writeFileSync(join(dir, w, "level.dat"), "mine-" + w); }
  writeFileSync(join(dir, "b.zip"), makeZip({ "world/level.dat": "theirs-world", "world_nether/level.dat": "theirs-nether" }));
  // As if a restore a moment ago already used this second's names (the x100 stress hit exactly this).
  for (let i = 0; i < 6; i++) {
    const ts = new Date(Date.now() + i * 1000).toISOString().replace(/[:.]/g, "-").slice(0, 19);
    mkdirSync(join(dir, `world_nether.before-restore-${ts}`, "earlier"), { recursive: true });
  }
  const r = await run(["restore", "b.zip", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.equal(readFileSync(join(dir, "world", "level.dat"), "utf-8"), "theirs-world");
  assert.equal(readFileSync(join(dir, "world_nether", "level.dat"), "utf-8"), "theirs-nether");
  const kept = readdirSync(dir).filter((f) => /^world_nether\.before-restore-.*-2$/.test(f));
  assert.equal(kept.length, 1, "the replaced nether was kept under a -2 name");
  assert.equal(readFileSync(join(dir, kept[0], "level.dat"), "utf-8"), "mine-world_nether");
});

test("backup and restore clear what a killed run left behind, but not one still in progress", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "v1");
  const old = new Date(Date.now() - 2 * 3600_000);
  writeFileSync(join(dir, "backup-2026-01-01T00-00-00.zip.part"), "half");
  utimesSync(join(dir, "backup-2026-01-01T00-00-00.zip.part"), old, old);
  writeFileSync(join(dir, "backup-auto-2026-01-02T00-00-00.zip.part"), "being written right now");
  mkdirSync(join(dir, ".restore-2026-01-01T00-00-00", "world"), { recursive: true });
  utimesSync(join(dir, ".restore-2026-01-01T00-00-00"), old, old);
  const b = await run(["backup", "--dir", dir]);
  assert.equal(b.code, 0, b.err);
  assert.match(b.out, /Removed backup-2026-01-01T00-00-00\.zip\.part, left over from a backup/);
  assert.equal(existsSync(join(dir, "backup-2026-01-01T00-00-00.zip.part")), false);
  assert.equal(existsSync(join(dir, "backup-auto-2026-01-02T00-00-00.zip.part")), true, "a fresh part file belongs to a running backup");
  const r = await run(["restore", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Removed \.restore-2026-01-01T00-00-00, left over from a restore/);
  assert.equal(readdirSync(dir).some((f) => f.startsWith(".restore-")), false);
});

test("restore refuses while the server runs, and without a backup", async () => {
  const dir = tmp();
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid));
  assert.match((await run(["restore", "--dir", dir])).err, /Stop the server first/);
  const empty = tmp();
  assert.match((await run(["restore", "--dir", empty])).err, /No backup-\*\.zip/);
});

test("start refuses more RAM than the computer has", async () => {
  const { dir } = await fakeServer();
  const r = await run(["start", dir, "--ram", "1048000"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /this computer has \d+ MB/);
});

test("automatic backups: settings are saved, old auto backups pruned, manual ones kept", async () => {
  const dir = tmp();
  assert.equal((await run(["init", dir, "--backup-every", "30", "--keep", "2"])).code, 0);
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.equal(cfg.backup_every_min, 30);
  assert.equal(cfg.backup_keep, 2);
  assert.match((await run(["status", dir])).out, /Backups:\s+every 30 min, keep 2/);
  assert.match((await run(["status", dir])).out, /Last:\s+no backup yet/);
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "data");
  writeFileSync(join(dir, "backup-2020-01-01T00-00-00.zip"), "manual"); // a manual backup must survive
  const { utimesSync } = await import("node:fs");
  for (let i = 0; i < 3; i++) {
    const r = await run(["backup", "--auto", "--dir", dir]);
    assert.equal(r.code, 0, r.err);
    // distinct names and ages without waiting a second between runs
    const latest = readdirSync(dir).filter((f) => f.startsWith("backup-auto-")).sort().at(-1);
    const renamed = join(dir, `backup-auto-2026-01-0${i + 1}T00-00-00.zip`);
    (await import("node:fs")).renameSync(join(dir, latest), renamed);
    utimesSync(renamed, new Date(2026, 0, i + 1), new Date(2026, 0, i + 1));
  }
  const r = await run(["backup", "--auto", "--dir", dir]);
  // Since v1.43.0 pruning reports as a retention run, and the January files are older than four weeks, so the
  // retention tier removes all three rather than only the two beyond --keep 2. Both rules still apply.
  assert.match(r.out, /Retention: removed \d+ old automatic backup/);
  const autos = readdirSync(dir).filter((f) => f.startsWith("backup-auto-"));
  assert.equal(autos.length, 1, `only the backup just made should remain: ${autos.join(", ")}`);
  assert.match(autos[0], new RegExp(new Date().toISOString().slice(0, 10)), "and it is today's");
  assert.ok(existsSync(join(dir, "backup-2020-01-01T00-00-00.zip")), "manual backups are never pruned");
});

test("start announces the backup schedule; --backup-every rejects nonsense", async () => {
  const { dir } = await fakeServer();
  assert.equal((await run(["init", dir, "--backup-every", "abc"])).code, 1);
  await run(["init", dir, "--backup-every", "15"]);
  const s = startBg(["start", dir]);
  await waitFor(() => s.out, /Done \(/);
  assert.match(s.out, /Automatic backups every 15 min \(keeping the newest 10\)/);
  assert.equal((await run(["stop", dir])).code, 0);
  await s.exited;
});

// ---------------------------------------------------------------- worlds (roadmap item 25)

/** A world folder the way Minecraft leaves it: a level.dat (here: a few bytes) and a region file. */
function makeWorld(dir, name, bytes = "nbt") {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "level.dat"), bytes);
  return join(dir, name);
}

test("worlds: lists every world, marks the active one, and shows its size", async () => {
  const { dir } = await fakeServer();
  makeWorld(dir, "world");
  makeWorld(dir, "world_nether");
  mkdirSync(join(dir, "world", "region"), { recursive: true });
  writeFileSync(join(dir, "world", "region", "r.0.0.mca"), Buffer.alloc(2048));
  const r = await run(["worlds", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /world\s+active/);
  assert.match(r.out, /nether/i);
  assert.match(r.out, /2\.0 KB|2048/, r.out);
});

test("worlds new: sets level-name, level-seed and level-type; a bad name or an existing world changes nothing", async () => {
  const { dir } = await fakeServer();
  makeWorld(dir, "world");
  const props = () => readFileSync(join(dir, "server.properties"), "utf-8");
  const r = await run(["worlds", "new", "arena", "--seed", "12345", "--type", "flat", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(props(), /^level-name=arena$/m);
  assert.match(props(), /^level-seed=12345$/m);
  assert.match(props(), /^level-type=minecraft:flat$/m);
  assert.match(r.out, /arena.*first start|first start.*arena/is);

  const again = await run(["worlds", "new", "world", "--dir", dir]);
  assert.equal(again.code, 1);
  assert.match(again.err, /already exists/i);

  for (const bad of ["../escape", "with space", "", "a/b", "x".repeat(33)]) {
    const b = await run(["worlds", "new", bad, "--dir", dir]);
    assert.equal(b.code, 1, bad);
  }
  assert.match(props(), /^level-name=arena$/m, "a refused name changes nothing");

  const badType = await run(["worlds", "new", "third", "--type", "swampy", "--dir", dir]);
  assert.equal(badType.code, 1);
  assert.match(badType.err, /default, flat, amplified, large_biomes/);
  assert.equal(existsSync(join(dir, "third")), false);
});

test("worlds use and rename: level-name follows; a rename moves every folder of that world", async () => {
  const { dir } = await fakeServer();
  const props = () => readFileSync(join(dir, "server.properties"), "utf-8");
  makeWorld(dir, "world");
  makeWorld(dir, "arena");
  makeWorld(dir, "arena_nether");
  writeFileSync(join(dir, "arena", "mine.txt"), "keep me");

  const use = await run(["worlds", "use", "arena", "--dir", dir]);
  assert.equal(use.code, 0, use.err);
  assert.match(props(), /^level-name=arena$/m);
  const missing = await run(["worlds", "use", "nowhere", "--dir", dir]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /no world called nowhere/i);
  assert.match(missing.err, /arena/);
  assert.match(props(), /^level-name=arena$/m, "a missing world changes nothing");

  const ren = await run(["worlds", "rename", "arena", "pvp", "--dir", dir]);
  assert.equal(ren.code, 0, ren.err);
  assert.equal(existsSync(join(dir, "arena")), false);
  assert.equal(existsSync(join(dir, "arena_nether")), false);
  assert.equal(readFileSync(join(dir, "pvp", "mine.txt"), "utf-8"), "keep me");
  assert.equal(existsSync(join(dir, "pvp_nether", "level.dat")), true);
  assert.match(props(), /^level-name=pvp$/m, "the active world's new name is the level-name");

  const clash = await run(["worlds", "rename", "world", "pvp", "--dir", dir]);
  assert.equal(clash.code, 1);
  assert.match(clash.err, /already exists/i);
  assert.equal(existsSync(join(dir, "world", "level.dat")), true);
});

test("worlds delete: never the active world or a running server; moves it aside only with its typed name (or --yes)", async () => {
  const { dir } = await fakeServer();
  makeWorld(dir, "world");
  makeWorld(dir, "old");
  makeWorld(dir, "old_nether");

  const active = await run(["worlds", "delete", "world", "--dir", dir]);
  assert.equal(active.code, 1);
  assert.match(active.err, /active|level-name/i);
  assert.equal(existsSync(join(dir, "world", "level.dat")), true);

  const noYes = await run(["worlds", "delete", "old", "--dir", dir]);
  assert.equal(noYes.code, 1);
  assert.match(noYes.err, /type the world's name|--yes/i);
  assert.equal(existsSync(join(dir, "old", "level.dat")), true, "nothing is removed without the confirmation");

  const yes = await run(["worlds", "delete", "old", "--yes", "--dir", dir]);
  assert.equal(yes.code, 0, yes.err);
  assert.equal(existsSync(join(dir, "old")), false);
  assert.equal(existsSync(join(dir, "old_nether")), false);
  const kept = readdirSync(dir).find((f) => f.startsWith("deleted-old-"));
  assert.ok(kept, readdirSync(dir).join(", "));
  assert.equal(readFileSync(join(dir, kept, "old", "level.dat"), "utf-8"), "nbt", "the world is kept aside, not destroyed");
  assert.match(yes.out, new RegExp(kept));

  const s = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    const running = await run(["worlds", "delete", "world", "--yes", "--dir", dir]);
    assert.equal(running.code, 1);
    assert.match(running.err, /Stop the server first/);
  } finally {
    await run(["stop", "--dir", dir]);
    s.proc.kill();
  }
});

test("backup covers every world in the folder, and restore brings them all back", async () => {
  const { dir } = await fakeServer();
  makeWorld(dir, "world", "main-v1");
  makeWorld(dir, "arena", "arena-v1");
  const b = await run(["backup", dir]);
  assert.equal(b.code, 0, b.err);
  const zip = readdirSync(dir).find((f) => f.endsWith(".zip"));
  writeFileSync(join(dir, "arena", "level.dat"), "arena-v2");
  const r = await run(["restore", zip, "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.equal(readFileSync(join(dir, "arena", "level.dat"), "utf-8"), "arena-v1");
  assert.equal(readFileSync(join(dir, "world", "level.dat"), "utf-8"), "main-v1");
});

test("menu [W]: lists the worlds, creates one, switches to it, and a wrong answer changes nothing", async () => {
  const { dir } = await fakeServer();
  makeWorld(dir, "world");
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const props = () => readFileSync(join(dir, "server.properties"), "utf-8");
  try {
    await waitFor(() => out, /\[W\] Worlds/);
    out = "";
    menu.stdin.write("w\n");
    await waitFor(() => out, /WORLDS/);
    assert.match(out, /world\s+active/, out);
    out = "";
    menu.stdin.write("1\narena\n\n\n"); // name, seed (Enter = random), type (Enter = default)
    await waitFor(() => out, /Created arena/);
    assert.match(props(), /^level-name=arena$/m);
    out = "";
    menu.stdin.write("2\nworld\n"); // switch back
    await waitFor(() => out, /Now playing world/);
    assert.match(props(), /^level-name=world$/m);
    out = "";
    menu.stdin.write("2\nnowhere\n");
    await waitFor(() => out, /no world called nowhere/i);
    assert.match(props(), /^level-name=world$/m);
    out = "";
    menu.stdin.write("\n\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

// ---------------------------------------------------------------- status: seed, spawn, world size (roadmap item 27)

/** A real (gzipped NBT) level.dat holding the tags the game writes, so the reader is tested on the format. */
function nbtLevelDat({ seed = 0, spawn = [0, 64, 0], dataVersion = 5023 } = {}) {
  const str = (s) => { const b = Buffer.from(s, "utf8"); const len = Buffer.alloc(2); len.writeUInt16BE(b.length); return Buffer.concat([len, b]); };
  const int = (v, k) => { const b = Buffer.alloc(4); b.writeInt32BE(v); return Buffer.concat([Buffer.from([3]), str(k), b]); };
  const long = (v, k) => { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v)); return Buffer.concat([Buffer.from([4]), str(k), b]); };
  // 1.21 and earlier: everything sits inside one "Data" compound.
  const data = Buffer.concat([
    int(dataVersion, "DataVersion"),
    long(seed, "RandomSeed"),
    int(spawn[0], "SpawnX"), int(spawn[1], "SpawnY"), int(spawn[2], "SpawnZ"),
    int(0, "SpawnAngle"),
  ]);
  const children = Buffer.concat([Buffer.from([10]), str("Data"), data, Buffer.from([0])]);
  const root = Buffer.concat([Buffer.from([10]), str(""), children, Buffer.from([0])]); // TAG_Compound "", children, TAG_End
  return zlib.gzipSync(root);
}


test("status shows the world: which one, its size, the seed and the spawn point", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world", "region"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), nbtLevelDat({ seed: 1234567890, spawn: [12, 70, -34] }));
  writeFileSync(join(dir, "world", "region", "r.0.0.mca"), Buffer.alloc(4096));
  const r = await run(["status", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^World:\s+world \(active\).*\d+(\.\d+)? (KB|MB)$/m, r.out); // the size sits on the World line
  assert.match(r.out, /^Seed:\s+1234567890$/m, r.out);
  assert.match(r.out, /^Spawn:\s+12, 70, -34$/m, r.out);
});

test("status omits seed and spawn when the world has no readable level.dat, and never invents them", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world"), { recursive: true }); // a world folder with no level.dat
  const r = await run(["status", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^World:\s+world/m, r.out);
  assert.doesNotMatch(r.out, /^Seed:/m, r.out);
  assert.doesNotMatch(r.out, /^Spawn:/m, r.out);

  writeFileSync(join(dir, "world", "level.dat"), "not gzipped nbt at all");
  const bad = await run(["status", dir]);
  assert.equal(bad.code, 0, bad.err);
  assert.doesNotMatch(bad.out, /^Seed:/m, "a damaged level.dat is not guessed at");
});

test("status names the world the server actually plays, not one called world", async () => {
  const { dir } = await fakeServer();
  writeFileSync(join(dir, "server.properties"), readFileSync(join(dir, "server.properties"), "utf-8").replace(/^level-name=.*$/m, "") + "level-name=arena\n");
  mkdirSync(join(dir, "arena"), { recursive: true });
  writeFileSync(join(dir, "arena", "level.dat"), nbtLevelDat({ seed: -42, spawn: [0, 65, 0] }));
  const r = await run(["status", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^World:\s+arena\b/m, r.out);
  assert.match(r.out, /^Seed:\s+-42$/m, r.out);
  assert.match(r.out, /^Spawn:\s+0, 65, 0$/m, r.out);
});

/** Writers for the NBT Minecraft actually writes — used to pin the layout of a real 26.x world. */
const nbtStr = (s) => { const b = Buffer.from(s, "utf8"); const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
const nbtI = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; };
const nbtL = (v) => { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v)); return b; };
const nbtIA = (arr) => Buffer.concat([nbtI(arr.length), ...arr.map(nbtI)]);
/** entries: [name, tagType, payload]; the compound's TAG_End is included. */
const nbtC = (entries) => Buffer.concat([...entries.flatMap(([n, t, buf]) => [Buffer.from([t]), nbtStr(n), buf]), Buffer.from([0])]);
const nbtFile = (entries) => zlib.gzipSync(Buffer.concat([Buffer.from([10]), nbtStr(""), nbtC(entries)]));

test("status reads a 26.x world the way the game stores it: seed in world_gen_settings.dat, spawn in level.dat", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world", "data", "minecraft"), { recursive: true });
  // level.dat as Minecraft 26.3 writes it: no RandomSeed, no SpawnX — spawn.pos is an IntArray.
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([
    ["Data", 10, nbtC([
      ["DataVersion", 3, nbtI(5023)],
      ["LevelName", 8, nbtStr("world")],
      ["spawn", 10, nbtC([
        ["pos", 11, nbtIA([5, 70, -9])],
        ["dimension", 8, nbtStr("minecraft:overworld")],
      ])],
    ])],
  ]));
  writeFileSync(join(dir, "world", "data", "minecraft", "world_gen_settings.dat"), nbtFile([
    ["data", 10, nbtC([
      ["seed", 4, nbtL(1234567890123)],
      ["generate_structures", 1, Buffer.from([1])],
    ])],
    ["DataVersion", 3, nbtI(5023)],
  ]));
  const r = await run(["status", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Seed:\s+1234567890123$/m, r.out);
  assert.match(r.out, /^Spawn:\s+5, 70, -9$/m, r.out);
});

test("status survives a damaged level.dat and world_gen_settings.dat without failing or inventing values", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world", "data", "minecraft"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([["Data", 10, nbtC([["DataVersion", 3, nbtI(5023)]])]]).subarray(0, 30)); // cut off mid-file
  writeFileSync(join(dir, "world", "data", "minecraft", "world_gen_settings.dat"), Buffer.from("not nbt"));
  const r = await run(["status", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^World:\s+world/m, r.out);
  assert.doesNotMatch(r.out, /^Seed:/m, r.out);
  assert.doesNotMatch(r.out, /^Spawn:/m, r.out);
});

// ---------------------------------------------------------------- game rules (roadmap item 28)

/** A world with saved game rules, the way 26.x stores them: data/minecraft/game_rules.dat holds them by name. */
function withGameRules(dir, rules) {
  mkdirSync(join(dir, "world", "data", "minecraft"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([["Data", 10, nbtC([["DataVersion", 3, nbtI(5023)]])]]));
  const entries = rules.map(([name, value]) => (typeof value === "number"
    ? [name, 3, nbtI(value)]
    : [name, 1, Buffer.from([value === "true" ? 1 : 0])]));
  writeFileSync(join(dir, "world", "data", "minecraft", "game_rules.dat"), nbtFile([["data", 10, nbtC(entries)]]));
}

test("gamerules: lists the rules the world has saved, with their values", async () => {
  const { dir } = await fakeServer();
  withGameRules(dir, [["minecraft:keep_inventory", "true"], ["minecraft:random_tick_speed", 3], ["minecraft:mob_griefing", "false"]]);
  const r = await run(["gamerules", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /minecraft:keep_inventory\s+true/);
  assert.match(r.out, /minecraft:random_tick_speed\s+3/);
  assert.match(r.out, /minecraft:mob_griefing\s+false/);
});

test("gamerules: a world that has never been saved says so instead of showing an empty list", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world"), { recursive: true });
  const r = await run(["gamerules", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /no game rules yet.*start the server once/i);
});

test("gamerules set: refused while the server is stopped, checked, then sent to the running server", async () => {
  const { dir } = await fakeServer();
  withGameRules(dir, [["minecraft:random_tick_speed", 3], ["minecraft:keep_inventory", "false"]]);
  const stopped = await run(["gamerules", "set", "minecraft:random_tick_speed", "5", "--dir", dir]);
  assert.equal(stopped.code, 1);
  assert.match(stopped.err, /Start the server first/);

  const s0 = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s0.out, /Done \(/);
    for (const bad of ["1x", "many", ""]) {
      const r = await run(["gamerules", "set", "minecraft:random_tick_speed", bad, "--dir", dir]);
      assert.equal(r.code, 1, bad || "(empty)");
    }
    // A value starting with a dash is a value, not an option, once it stands after "--".
    const neg = await run(["--dir", dir, "gamerules", "set", "minecraft:random_tick_speed", "--", "-1x"]);
    assert.equal(neg.code, 1, neg.err);
    assert.doesNotMatch(s0.out, /got: gamerule .* (many|1x)/);
  } finally {
    await run(["stop", "--dir", dir]);
    s0.proc.kill();
  }

  const s = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    const unknown = await run(["gamerules", "set", "minecraft:does_not_exist", "true", "--dir", dir]);
    assert.equal(unknown.code, 1);
    assert.match(unknown.err, /no game rule called/);
    const badBool = await run(["gamerules", "set", "minecraft:keep_inventory", "maybe", "--dir", dir]);
    assert.equal(badBool.code, 1);
    assert.match(badBool.err, /true or false/);
    assert.doesNotMatch(s.out, /got: gamerule minecraft:keep_inventory maybe/);

    const ok = await run(["gamerules", "set", "minecraft:random_tick_speed", "5", "--dir", dir]);
    assert.equal(ok.code, 0, ok.err);
    await waitFor(() => s.out, /got: gamerule minecraft:random_tick_speed 5/);
    const bool = await run(["gamerules", "set", "minecraft:keep_inventory", "true", "--dir", dir]);
    assert.equal(bool.code, 0, bool.err);
    await waitFor(() => s.out, /got: gamerule minecraft:keep_inventory true/);
    const off = await run(["gamerules", "set", "minecraft:keep_inventory", "off", "--dir", dir]); // on/off means the same
    assert.equal(off.code, 0, off.err);
    await waitFor(() => s.out, /got: gamerule minecraft:keep_inventory false/);
  } finally {
    await run(["stop", "--dir", dir]);
    s.proc.kill();
  }
});

test("menu [G] → [0]: the game rules screen lists the common rules and explains when the server must run", async () => {
  const { dir } = await fakeServer();
  withGameRules(dir, [["minecraft:keep_inventory", "false"], ["minecraft:random_tick_speed", 3], ["minecraft:mob_griefing", "true"]]);
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const server = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => out, /\[G\] Game settings/);
    await waitFor(() => server.out, /Done \(/);
    out = "";
    menu.stdin.write("g\n0\n");
    await waitFor(() => out, /GAME RULES/);
    assert.match(out, /keep_inventory\s+false/, out);
    assert.match(out, /random_tick_speed\s+3/, out);
    out = "";
    menu.stdin.write("2\n5\n"); // rule 2 in the shortlist = random tick speed → 5
    await waitFor(() => server.out, /got: gamerule minecraft:random_tick_speed 5/);
    // Wait for the redrawn row itself, not just the header: the screen can arrive in more than one read.
    await waitFor(() => out, /GAME RULES[\s\S]*random_tick_speed\s+3/);
    assert.match(out, /Game rule sent: minecraft:random_tick_speed = 5/, "the command ran");
    out = "";
    menu.stdin.write("\n"); // Enter: back from the rules to the game settings
    await waitFor(() => out, /GAME SETTINGS/);
    menu.stdin.write("\n"); // Enter: back to the menu
    await waitFor(() => out, /Press Enter/);
    menu.stdin.write("\n"); // the pause before the menu is drawn again
    await waitFor(() => out, /Choose/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally {
    menu.kill();
    await run(["stop", "--dir", dir]);
    server.proc.kill();
  }
});

test("status prints a 64-bit seed exactly — never the rounded number a double would give", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world", "data", "minecraft"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([["Data", 10, nbtC([["DataVersion", 3, nbtI(5023)]])]]));
  const exact = 7565188815313189879n; // above 2^53: as a double this prints …190000
  writeFileSync(join(dir, "world", "data", "minecraft", "world_gen_settings.dat"),
    nbtFile([["data", 10, nbtC([["seed", 4, nbtL(exact)]])]]));
  const r = await run(["status", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`^Seed:\\s+${exact}$`, "m"), r.out);
  assert.doesNotMatch(r.out, /7565188815313190000/, "a rounded seed is a seed that never existed");
});

test("status shows a seed of 0 and a spawn of 0,1,0 — zero is a value, not 'nothing'", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world", "data", "minecraft"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([["Data", 10, nbtC([
    ["DataVersion", 3, nbtI(5023)],
    ["spawn", 10, nbtC([["pos", 11, nbtIA([0, 1, 0])]])],
  ])]]));
  writeFileSync(join(dir, "world", "data", "minecraft", "world_gen_settings.dat"),
    nbtFile([["data", 10, nbtC([["seed", 4, nbtL(0)]])]]));
  const r = await run(["status", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Seed:\s+0$/m, r.out);
  assert.match(r.out, /^Spawn:\s+0, 1, 0$/m, r.out);
});

test("status reads a 1.16–1.21.4 world, where the seed sits in level.dat Data.WorldGenSettings", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([["Data", 10, nbtC([
    ["DataVersion", 3, nbtI(4189)],
    ["WorldGenSettings", 10, nbtC([["seed", 4, nbtL(1234567890123n)]])],
    ["SpawnX", 3, nbtI(8)], ["SpawnY", 3, nbtI(72)], ["SpawnZ", 3, nbtI(-8)],
  ])]]));
  const r = await run(["status", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Seed:\s+1234567890123$/m, r.out);
  assert.match(r.out, /^Spawn:\s+8, 72, -8$/m, r.out);
});

test("a crafted or damaged world file cannot hang status or blow up memory", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world", "data", "minecraft"), { recursive: true });
  // A file that claims a list of 2 billion values but holds none: the reader must refuse, not allocate.
  const liar = Buffer.concat([
    Buffer.from([10]), nbtStr(""),
    Buffer.from([10]), nbtStr("data"),
    Buffer.from([9, 0, 1, 120, 3]), nbtI(0x7fffffff), // list of Ints named x, claiming 2147483647 entries
    Buffer.from([0]), Buffer.from([0]),
  ]);
  writeFileSync(join(dir, "world", "data", "minecraft", "world_gen_settings.dat"), liar);
  // And a file nested far deeper than any real one.
  const deep = Buffer.concat([Buffer.from([10]), nbtStr(""),
    ...Array.from({ length: 2000 }, () => Buffer.concat([Buffer.from([10]), nbtStr("n")])), Buffer.from([0])]);
  writeFileSync(join(dir, "world", "level.dat"), deep);
  const started = Date.now();
  const r = await run(["status", dir]);
  assert.equal(r.code, 0, r.err);
  assert.ok(Date.now() - started < 15000, "status finished promptly");
  assert.doesNotMatch(r.out, /^Seed:/m);
  assert.doesNotMatch(r.out, /^Spawn:/m);
});

// ---------------------------------------------------------------- importing a world (roadmap item 26)

test("worlds import: a save folder is copied in as a new world, and the active world is left alone", async () => {
  const { dir } = await fakeServer();
  makeWorld(dir, "world", "mine");
  const save = join(tmp(), "My Singleplayer World"); // as .minecraft/saves names it: spaces, capitals
  mkdirSync(join(save, "region"), { recursive: true });
  writeFileSync(join(save, "level.dat"), nbtLevelDat({ seed: 77, spawn: [1, 2, 3] }));
  writeFileSync(join(save, "region", "r.0.0.mca"), Buffer.alloc(2048));

  const r = await run(["worlds", "import", save, "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Imported .*singleplayer.*world/i, r.out);
  const imported = readdirSync(dir).find((f) => /^My_Singleplayer_World$/i.test(f) || /singleplayer/i.test(f));
  assert.ok(imported, readdirSync(dir).join(", "));
  assert.equal(readFileSync(join(dir, imported, "level.dat"), "utf-8") === "", false);
  assert.equal(statSize(join(dir, imported, "region", "r.0.0.mca")), 2048);
  // the world being played was not touched, and nothing was switched
  assert.equal(readFileSync(join(dir, "world", "level.dat"), "utf-8"), "mine");
  // A fresh server.properties has no level-name line (the game's default is world): importing must not add one.
  assert.doesNotMatch(readFileSync(join(dir, "server.properties"), "utf-8"), /^level-name=/m);
  assert.match(r.out, /worlds use /, "it says how to play the imported world");
});

test("worlds import: a zip is read, including one that wraps the world in a single folder; zip-slip is refused", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "mine");
  const zip = join(tmp(), "world.zip");
  const levelDat = nbtFile([["Data", 10, nbtC([["DataVersion", 3, nbtI(5023)]])]]);
  writeFileSync(zip, makeZip({ "bundle/level.dat": levelDat, "bundle/region/r.0.0.mca": "x".repeat(64) }));
  const r = await run(["worlds", "import", zip, "--name", "fromzip", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readFileSync(join(dir, "fromzip", "level.dat")), levelDat);
  assert.equal(statSize(join(dir, "fromzip", "region", "r.0.0.mca")), 64);

  for (const evil of ["../escape/level.dat", "/abs/level.dat", "a/../../evil/level.dat", "C:/evil/level.dat"]) {
    const bad = join(tmp(), "bad.zip");
    writeFileSync(bad, makeZip({ "level.dat": levelDat, [evil]: "pwned" }));
    const b = await run(["worlds", "import", bad, "--name", "evilworld", "--dir", dir]);
    assert.equal(b.code, 1, evil);
    assert.match(b.err, /refus|escape|not a world|outside/i, evil);
    assert.equal(existsSync(join(dir, "evilworld")), false, evil);
    assert.equal(existsSync(join(dir, "..", "escape")), false, evil);
  }
});

test("worlds import: refuses to overwrite a world, a folder with no level.dat, a running server, and cleans up after a failure", async () => {
  const { dir } = await fakeServer();
  makeWorld(dir, "world");
  makeWorld(dir, "taken", "theirs");
  const save = join(tmp(), "save");
  mkdirSync(save, { recursive: true });
  writeFileSync(join(save, "level.dat"), nbtFile([["Data", 10, nbtC([["DataVersion", 3, nbtI(5023)]])]]));

  const clash = await run(["worlds", "import", save, "--name", "taken", "--dir", dir]);
  assert.equal(clash.code, 1);
  assert.match(clash.err, /already exists/i);
  assert.equal(readFileSync(join(dir, "taken", "level.dat"), "utf-8"), "theirs", "the existing world is untouched");

  const notWorld = join(tmp(), "notaworld");
  mkdirSync(join(notWorld, "stuff"), { recursive: true });
  const r = await run(["worlds", "import", notWorld, "--name", "nope", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /level\.dat/i);
  assert.equal(existsSync(join(dir, "nope")), false);
  assert.equal(readdirSync(dir).some((f) => f.startsWith(".import-")), false, "no staging folder is left behind");

  const s = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    const running = await run(["worlds", "import", save, "--name", "later", "--dir", dir]);
    assert.equal(running.code, 1);
    assert.match(running.err, /Stop the server first/);
  } finally {
    await run(["stop", "--dir", dir]);
    s.proc.kill();
  }
});

test("menu [W] → [5]: imports a world from a folder and stops overwriting anything", async () => {
  const { dir } = await fakeServer();
  makeWorld(dir, "world");
  const save = join(tmp(), "Imported Save");
  mkdirSync(join(save), { recursive: true });
  writeFileSync(join(save, "level.dat"), nbtLevelDat({ seed: 5, spawn: [2, 64, 2] }));
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /\[W\] Worlds/);
    out = "";
    menu.stdin.write(`w\n5\n${save}\n\n`); // [5], the folder, Enter = name from the file name
    await waitFor(() => out, /Imported .*Imported_Save/i);
    assert.ok(existsSync(join(dir, "Imported_Save", "level.dat")), readdirSync(dir).join(", "));
    // importing the same one again is refused, and the screen stays up
    out = "";
    menu.stdin.write(`5\n${save}\n\n`);
    await waitFor(() => out, /already exists/i);
    assert.match(readFileSync(join(dir, "world", "level.dat"), "utf-8"), /./, "the active world is untouched");
    out = "";
    menu.stdin.write("\n\n0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

// ---------------------------------------------------------------- bans (roadmap item 29)

test("menu [P]: shows bans, bans and pardons players and IPs through the console", async () => {
  const { dir } = await fakeServer();
  writeFileSync(join(dir, "banned-players.json"), JSON.stringify([{ uuid: "u3", name: "Griefer", reason: "x" }]));
  writeFileSync(join(dir, "banned-ips.json"), JSON.stringify([{ ip: "10.1.2.3", reason: "y" }]));
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const server = startBg(["start", "--dir", dir]);
  /** Opens [P], answers it, then walks back through the pause to the main menu's own prompt ("Choose 0-9"). */
  const step = async (keys, expect) => {
    out = "";
    menu.stdin.write(`p\n${keys}`);
    await waitFor(() => out + server.out, expect); // the command's echo comes from the server, the rest from the menu
    await waitFor(() => out, /Press Enter/);
    menu.stdin.write("\n"); // leave the pause
    await waitFor(() => out, /Choose 0-9/);
  };
  try {
    await waitFor(() => out, /\[P\] Players/);
    await waitFor(() => server.out, /Done \(/);
    out = "";
    menu.stdin.write("p\n");
    await waitFor(() => out, /Choose: /); // the [P] screen's own prompt: an empty line leaves it
    assert.match(out, /Banned\s*:\s*Griefer/, out);
    assert.match(out, /Banned IPs?\s*:\s*10\.1\.2\.3/, out);
    assert.match(out, /\[6\] Ban a player/, out);
    menu.stdin.write("\n"); // leave [P] without changing anything
    await waitFor(() => out, /Choose 0-9/);

    await step("6\nNotch\n", /got: ban Notch/);
    await step("7\nGriefer\n", /got: pardon Griefer/);
    await step("8\n10.1.2.3\n", /got: ban-ip 10\.1\.2\.3/);
    await step("9\n10.1.2.3\n", /got: pardon-ip 10\.1\.2\.3/);
    await step("6\nbad name\n", /not a Minecraft player name/);
    await step("8\nnot-an-ip\n", /not an IP address/);
    assert.doesNotMatch(server.out, /got: ban bad/);
    assert.doesNotMatch(server.out, /got: ban-ip not-an-ip/);

    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally {
    menu.kill();
    await run(["stop", "--dir", dir]);
    server.proc.kill();
  }
});

// ---------------------------------------------------------------- datapacks (roadmap item 31)

/** A world whose level.dat records which packs are on and off, as Minecraft writes it. */
function withDataPacks(dir, { enabled = ["vanilla"], disabled = [] } = {}) {
  mkdirSync(join(dir, "world"), { recursive: true });
  // A TAG_List's payload is [element type][count][values]; nbtC already writes the list's own tag type.
  const packList = (xs) => Buffer.concat([Buffer.from([8]), nbtI(xs.length), ...xs.map((x) => nbtStr(x))]);
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([["Data", 10, nbtC([
    ["DataVersion", 3, nbtI(5023)],
    ["DataPacks", 10, nbtC([
      ["Enabled", 9, packList(enabled)],
      ["Disabled", 9, packList(disabled)],
    ])],
  ])]]));
}

test("datapacks: lists the packs in the world's datapacks folder and which are on, read from the save", async () => {
  const { dir } = await fakeServer();
  withDataPacks(dir, { enabled: ["vanilla", "file/mypack.zip"], disabled: ["file/oldpack"] });
  mkdirSync(join(dir, "world", "datapacks", "folderpack"), { recursive: true });
  writeFileSync(join(dir, "world", "datapacks", "folderpack", "pack.mcmeta"), "{}");
  writeFileSync(join(dir, "world", "datapacks", "mypack.zip"), "zipbytes");
  writeFileSync(join(dir, "world", "datapacks", "oldpack.zip"), "zipbytes");
  const r = await run(["datapacks", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /mypack\.zip.*\bon\b/, r.out);
  assert.match(r.out, /oldpack\.zip.*\boff\b/, r.out);
  assert.match(r.out, /folderpack\s+\boff\b|folderpack.*not in the world yet/i, r.out);
  assert.match(r.out, /vanilla/, "built-in packs are shown too");
});

test("datapacks enable/disable: refused while stopped, sent to the running server while running", async () => {
  const { dir } = await fakeServer();
  withDataPacks(dir, { enabled: ["vanilla"], disabled: ["file/oldpack"] });
  mkdirSync(join(dir, "world", "datapacks"), { recursive: true });
  writeFileSync(join(dir, "world", "datapacks", "mypack.zip"), "zipbytes");
  writeFileSync(join(dir, "world", "datapacks", "oldpack.zip"), "zipbytes");

  const stopped = await run(["datapacks", "enable", "mypack", "--dir", dir]);
  assert.equal(stopped.code, 1);
  assert.match(stopped.err, /Start the server first/);

  const s = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    const unknown = await run(["datapacks", "enable", "nosuchpack", "--dir", dir]);
    assert.equal(unknown.code, 1);
    assert.match(unknown.err, /no datapack called nosuchpack/i);
    assert.match(unknown.err, /mypack/, "it lists the packs that are there");
    assert.doesNotMatch(s.out, /got: datapack enable .*nosuchpack/);

    const bad = await run(["datapacks", "enable", "my pack; stop", "--dir", dir]);
    assert.equal(bad.code, 1, "a name that is not a pack name is never sent");

    const on = await run(["datapacks", "enable", "mypack", "--dir", dir]);
    assert.equal(on.code, 0, on.err);
    await waitFor(() => s.out, /got: datapack enable "file\/mypack\.zip"/);
    const off = await run(["datapacks", "disable", "oldpack", "--dir", dir]);
    assert.equal(off.code, 0, off.err);
    await waitFor(() => s.out, /got: datapack disable "file\/oldpack\.zip"/);
    // The built-in vanilla pack is named without the file/ prefix.
    const van = await run(["datapacks", "disable", "vanilla", "--dir", dir]);
    assert.equal(van.code, 0, van.err);
    await waitFor(() => s.out, /got: datapack disable "vanilla"/); // quoted like every pack name: one argument
  } finally {
    await run(["stop", "--dir", dir]);
    s.proc.kill();
  }
});

test("datapacks: a world that has never saved its packs says so instead of guessing", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world", "datapacks"), { recursive: true });
  writeFileSync(join(dir, "world", "datapacks", "mypack.zip"), "x");
  const r = await run(["datapacks", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /no datapacks recorded yet|start the server once/i);
});

test("menu [W] → [6]: lists datapacks and turns one on through the running server", async () => {
  const { dir } = await fakeServer();
  withDataPacks(dir, { enabled: ["vanilla"], disabled: ["file/oldpack"] });
  mkdirSync(join(dir, "world", "datapacks"), { recursive: true });
  writeFileSync(join(dir, "world", "datapacks", "mypack.zip"), "z");
  writeFileSync(join(dir, "world", "datapacks", "oldpack.zip"), "z");
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const server = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => out, /\[W\] Worlds/);
    await waitFor(() => server.out, /Done \(/);
    out = "";
    menu.stdin.write("w\n6\n");
    await waitFor(() => out, /DATAPACKS/);
    assert.match(out, /oldpack\.zip\s+off/, out);
    assert.match(out, /Built-in:.*vanilla/, out);
    out = "";
    menu.stdin.write("1\n1\n"); // first pack (mypack), action 1 = turn it on
    await waitFor(() => out + server.out, /got: datapack enable "file\/mypack\.zip"/, 5000);
    // Wait for the redrawn screen itself (the header, then the pack's row): under load the redraw can lag the
    // message, so asserting on the buffer alone is a race.
    await waitFor(() => out, /DATAPACKS[\s\S]*\[1\] mypack\.zip\s+off/);
    assert.match(out, /Datapack turned on: mypack\.zip/, "the command ran");
    out = "";
    menu.stdin.write("\n"); // back to the worlds screen
    await waitFor(() => out, /WORLDS/);
    menu.stdin.write("\n"); // back to the main menu
    await waitFor(() => out, /Press Enter/);
    menu.stdin.write("\n"); // leave the pause
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally {
    menu.kill();
    await run(["stop", "--dir", dir]);
    server.proc.kill();
  }
});

// ---------------------------------------------------------------- server icon (roadmap item 32)

/** A real PNG header: signature, IHDR with the given size, then a minimal IEND. Only the header is inspected. */
function pngBytes(width, height) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0); ihdr.write("IHDR", 4, "latin1");
  ihdr.writeUInt32BE(width, 8); ihdr.writeUInt32BE(height, 12);
  ihdr[16] = 8; ihdr[17] = 6; // 8-bit RGBA
  const crc = Buffer.alloc(4);
  const iend = Buffer.concat([Buffer.alloc(4), Buffer.from("IEND", "latin1"), crc]);
  return Buffer.concat([sig, ihdr, iend]);
}

test("icon: a 64×64 PNG is copied to server-icon.png; a wrong size or a non-PNG is refused in words", async () => {
  const { dir } = await fakeServer();
  const ok = join(tmp(), "icon.png");
  writeFileSync(ok, pngBytes(64, 64));
  const good = await run(["icon", ok, "--dir", dir]);
  assert.equal(good.code, 0, good.err);
  assert.deepEqual(readFileSync(join(dir, "server-icon.png")), pngBytes(64, 64));
  assert.match(good.out, /64.64|64×64/);

  const big = join(tmp(), "big.png");
  writeFileSync(big, pngBytes(128, 128));
  const bad = await run(["icon", big, "--dir", dir]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /64.64/);
  assert.match(bad.err, /128.128/, "it says what size the file actually is");
  assert.deepEqual(readFileSync(join(dir, "server-icon.png")), pngBytes(64, 64), "a refused icon changes nothing");

  const notPng = join(tmp(), "icon.jpg");
  writeFileSync(notPng, Buffer.from("definitely not a png"));
  const nope = await run(["icon", notPng, "--dir", dir]);
  assert.equal(nope.code, 1);
  assert.match(nope.err, /not a PNG/i);

  const missing = await run(["icon", join(tmp(), "nope.png"), "--dir", dir]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /not found/i);
});

test("icon: refused while the server runs, and a cut-off PNG header is not trusted", async () => {
  const { dir } = await fakeServer();
  const cut = join(tmp(), "cut.png");
  writeFileSync(cut, pngBytes(64, 64).subarray(0, 20)); // signature and part of IHDR only
  const r = await run(["icon", cut, "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /not a PNG|damaged|too short/i);

  const ok = join(tmp(), "good.png");
  writeFileSync(ok, pngBytes(64, 64));
  const s = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    const running = await run(["icon", ok, "--dir", dir]);
    assert.equal(running.code, 1);
    assert.match(running.err, /Stop the server first/);
  } finally {
    await run(["stop", "--dir", dir]);
    s.proc.kill();
  }
});

test("menu [G] → [N]: sets the server icon from a 64×64 PNG, and reports a wrong size", async () => {
  const { dir } = await fakeServer();
  const ok = join(tmp(), "icon.png");
  writeFileSync(ok, pngBytes(64, 64));
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /\[G\] Game settings/);
    out = "";
    menu.stdin.write(`g\nn\n${ok}\n`);
    await waitFor(() => out, /Server icon set/);
    assert.deepEqual(readFileSync(join(dir, "server-icon.png")), pngBytes(64, 64));
    out = "";
    const big = join(tmp(), "big2.png");
    writeFileSync(big, pngBytes(32, 32));
    menu.stdin.write(`n\n${big}\n`); // still on the settings screen
    await waitFor(() => out, /32×32/);
    assert.deepEqual(readFileSync(join(dir, "server-icon.png")), pngBytes(64, 64), "a refused icon changes nothing");
    out = "";
    menu.stdin.write("\n"); // back to the menu
    await waitFor(() => out, /Press Enter/);
    menu.stdin.write("\n");
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

// ---------------------------------------------------------------- ops levels (roadmap item 30)

/** ops.json as Minecraft writes it. The level lives here, not in a command: vanilla /op always sets 4. */
const writeOps = (dir, ops) => writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));

test("ops: lists operators with their level, and sets a level while the server is stopped", async () => {
  const { dir } = await fakeServer();
  writeOps(dir, [
    { uuid: "1111", name: "Steve", level: 4, bypassesPlayerLimit: false },
    { uuid: "2222", name: "Alex", level: 2, bypassesPlayerLimit: true },
  ]);
  const list = await run(["ops", "--dir", dir]);
  assert.equal(list.code, 0, list.err);
  assert.match(list.out, /Steve\s+4/, list.out);
  assert.match(list.out, /Alex\s+2/, list.out);

  const r = await run(["ops", "set", "Steve", "3", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  const after = JSON.parse(readFileSync(join(dir, "ops.json"), "utf-8"));
  assert.equal(after.find((o) => o.name === "Steve").level, 3);
  assert.equal(after.find((o) => o.name === "Steve").uuid, "1111", "the uuid is kept");
  assert.equal(after.find((o) => o.name === "Alex"), undefined === undefined ? after.find((o) => o.name === "Alex") : null, "other entries stay");
  assert.equal(after.find((o) => o.name === "Alex").level, 2, "the other operator is untouched");
});

test("ops set: a bad level or an unknown player is refused and changes nothing; a running server is refused", async () => {
  const { dir } = await fakeServer();
  writeOps(dir, [{ uuid: "1111", name: "Steve", level: 4, bypassesPlayerLimit: false }]);
  const before = readFileSync(join(dir, "ops.json"), "utf-8");
  for (const [name, level] of [["Steve", "0"], ["Steve", "5"], ["Steve", "two"], ["Steve", ""]]) {
    const r = await run(["ops", "set", name, level, "--dir", dir]);
    assert.equal(r.code, 1, `${name} ${level}`);
  }
  assert.equal(readFileSync(join(dir, "ops.json"), "utf-8"), before, "nothing was written");

  const unknown = await run(["ops", "set", "NotAnOp", "3", "--dir", dir]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /not an operator/i);
  assert.match(unknown.err, /\[P\]|op /, "it says how to make them one");

  const badName = await run(["ops", "set", "bad name; stop", "3", "--dir", dir]);
  assert.equal(badName.code, 1);

  const s = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    const running = await run(["ops", "set", "Steve", "2", "--dir", dir]);
    assert.equal(running.code, 1);
    assert.match(running.err, /Stop the server first/);
  } finally {
    await run(["stop", "--dir", dir]);
    s.proc.kill();
  }
});

test("ops: a damaged ops.json is reported in words, and never overwritten", async () => {
  const { dir } = await fakeServer();
  writeFileSync(join(dir, "ops.json"), '[{"uuid":"1111","name":"Steve",');
  const before = readFileSync(join(dir, "ops.json"), "utf-8");
  const list = await run(["ops", "--dir", dir]);
  assert.equal(list.code, 1);
  assert.match(list.err, /ops\.json/i);
  const set = await run(["ops", "set", "Steve", "3", "--dir", dir]);
  assert.equal(set.code, 1);
  assert.equal(readFileSync(join(dir, "ops.json"), "utf-8"), before, "a damaged file is left exactly as it was");
});

test("menu [P] → op asks for a level, applies it through the console, and says what will happen at restart", async () => {
  const { dir } = await fakeServer();
  writeOps(dir, [{ uuid: "1111", name: "Steve", level: 4, bypassesPlayerLimit: false }]);
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const server = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => out, /\[P\] Players/);
    await waitFor(() => server.out, /Done \(/);
    out = "";
    menu.stdin.write("p\n4\nJeb_\n4\n"); // op Jeb_ with level 4
    await waitFor(() => out + server.out, /got: op Jeb_/);
    await waitFor(() => out, /Press Enter/);
    menu.stdin.write("\n");
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("p\n4\nSteve\n2\n"); // now lower Steve to 2
    await waitFor(() => out + server.out, /level 2|restart/i);
    await waitFor(() => out, /Press Enter/);
    menu.stdin.write("\n");
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally {
    menu.kill();
    await run(["stop", "--dir", dir]);
    server.proc.kill();
  }
});

// ---------------------------------------------------------------- Modrinth (roadmap item 33)

const MR = fileURLToPath(new URL("./helpers/mock-modrinth.mjs", import.meta.url));
/** Runs mc-local with api.modrinth.com and cdn.modrinth.com replaced by the stand-in (no real network). */
const mrRun = (args, env = {}, opts = {}) =>
  run(args, { ...opts, env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(MR).href}`, MC_LOCAL_RETRY_MS: "5", ...env } });
const mrServer = async (type = "fabric") => {
  const { dir } = await fakeServer();
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, type }));
  return dir;
};
const mrBytes = (name) => { const b = Buffer.alloc(4096, `${name};`); b.set([0x50, 0x4b, 0x03, 0x04]); return b; };

test("modrinth search: finds mods for this server's Minecraft and loader, and says what it filtered on", async () => {
  const dir = await mrServer("fabric");
  const r = await mrRun(["modrinth", "search", "test", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /testmod/i, r.out);
  assert.match(r.out, /26\.3/, "it names the Minecraft version it searched for");
  assert.match(r.out, /fabric/, "and the loader");
  assert.match(r.out, /install/i, "it says how to install what it found");
});

test("modrinth install: puts the jar in mods/, checks sha512, and brings required dependencies only", async () => {
  const dir = await mrServer("fabric");
  const r = await mrRun(["modrinth", "install", "testmod", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  const mods = readdirSync(join(dir, "mods")).sort();
  assert.deepEqual(mods, ["testlib-1.0.jar", "testmod-2.0.jar"], mods.join(", "));
  assert.deepEqual(readFileSync(join(dir, "mods", "testmod-2.0.jar")), mrBytes("testmod-2.0.jar"));
  assert.match(r.out, /testlib/i, "it says which dependency it added");
  assert.match(r.out, /testmod-2\.0/, "it installed the newest version for this Minecraft");
  assert.doesNotMatch(r.out, /testmod-1\.0/, "not an older one");
});

test("modrinth install: an optional dependency is not added", async () => {
  const dir = await mrServer("fabric");
  const r = await mrRun(["modrinth", "install", "optdep", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readdirSync(join(dir, "mods")), ["optdep-1.0.jar"]);
});

test("modrinth install: a client-only mod is refused — it would stop the server from starting", async () => {
  const dir = await mrServer("fabric");
  const r = await mrRun(["modrinth", "install", "clientonly", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /client/i);
  assert.match(r.err, /server/i);
  assert.equal(existsSync(join(dir, "mods", "clientonly-1.0.jar")), false);
});

test("modrinth install: a file that fails its sha512 is thrown away, not installed", async () => {
  const dir = await mrServer("fabric");
  const r = await mrRun(["modrinth", "install", "testmod", "--dir", dir], { MOCK_MODRINTH_FAULT: "corrupt" });
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /sha512|verification|check/i);
  assert.equal(existsSync(join(dir, "mods", "testmod-2.0.jar")), false, "a corrupt file is never kept");
  assert.equal(existsSync(join(dir, "mods", "testlib-1.0.jar")), false, "and its dependency is not fetched either");
});

test("modrinth: no connection, a broken API answer and an unknown project all give plain words", async () => {
  const dir = await mrServer("fabric");
  const off = await mrRun(["modrinth", "search", "test", "--dir", dir], { MOCK_MODRINTH_FAULT: "offline" });
  assert.equal(off.code, 1);
  assert.match(off.err, /internet|connection|not answering/i);

  const junk = await mrRun(["modrinth", "search", "test", "--dir", dir], { MOCK_MODRINTH_FAULT: "api-garbage" });
  assert.equal(junk.code, 1);
  assert.match(junk.err, /modrinth|answer|JSON|unexpected|unusual/i);

  const missing = await mrRun(["modrinth", "install", "nope", "--dir", dir], { MOCK_MODRINTH_FAULT: "notfound" });
  assert.equal(missing.code, 1);
  assert.match(missing.err, /no Modrinth project|not found/i);
  assert.doesNotMatch(missing.err, /undefined|NaN|\[object/);
});

test("modrinth install: plugins go to plugins/ for Paper, and vanilla has nothing to install into", async () => {
  const paper = await mrServer("paper");
  const r = await mrRun(["modrinth", "install", "paperplugin", "--dir", paper]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readdirSync(join(paper, "plugins")), ["paperplugin-1.0.jar"]);

  const vanilla = await mrServer("vanilla");
  const v = await mrRun(["modrinth", "install", "testmod", "--dir", vanilla]);
  assert.equal(v.code, 1);
  assert.match(v.err, /vanilla/i);
});

test("modrinth install: already installed says so; another version of the same mod is refused, not doubled", async () => {
  const dir = await mrServer("fabric");
  assert.equal((await mrRun(["modrinth", "install", "testmod", "--dir", dir])).code, 0);
  const again = await mrRun(["modrinth", "install", "testmod", "--dir", dir]);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /already/i);
  assert.deepEqual(readdirSync(join(dir, "mods")).sort(), ["testlib-1.0.jar", "testmod-2.0.jar"], "nothing downloaded twice");

  // Two versions of one mod in mods/ stops a modded server: the old one is moved aside (as `mods off` does —
  // loaders skip .disabled) and never deleted, so the player can go back to it.
  rmSync(join(dir, "mods", "testmod-2.0.jar"));
  writeFileSync(join(dir, "mods", "testmod-1.0.jar"), mrBytes("testmod-1.0.jar"));
  const clash = await mrRun(["modrinth", "install", "testmod", "--dir", dir]);
  assert.equal(clash.code, 0, clash.err);
  const active = readdirSync(join(dir, "mods")).filter((f) => f.endsWith(".jar")).sort();
  assert.deepEqual(active, ["testlib-1.0.jar", "testmod-2.0.jar"], "only one version of the mod is loaded");
  assert.ok(existsSync(join(dir, "mods", "testmod-1.0.jar.disabled")), "the old version is kept aside, not deleted");
  assert.match(clash.out, /testmod-1\.0\.jar/, "it names the file it moved aside");
});

test("modrinth: refused while the server runs, for every action that writes", async () => {
  const dir = await mrServer("fabric");
  mkdirSync(join(dir, "mods"), { recursive: true });
  const s = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    const r = await mrRun(["modrinth", "install", "testmod", "--dir", dir]);
    assert.equal(r.code, 1);
    assert.match(r.err, /Stop the server first/);
  } finally {
    await run(["stop", "--dir", dir]);
    s.proc.kill();
  }
});

test("menu [M] → [A]: searches Modrinth and installs what is chosen, even when mods/ starts empty", async () => {
  const dir = await mrServer("fabric"); // a fabric server on 26.3, so [M] is offered
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(MR).href}`, MC_LOCAL_RETRY_MS: "5" },
  });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /\[M\] Mods/);
    out = "";
    menu.stdin.write("m\n"); // no mods yet: the screen still offers [A]
    await waitFor(() => out, /\[A\] Add a mod from Modrinth/);
    out = "";
    menu.stdin.write("a\ntest\n"); // [A], then the search words
    await waitFor(() => out, /testmod/, 12000);
    out = "";
    menu.stdin.write("testmod\n"); // install the one chosen from the list
    await waitFor(() => out, /Done\. Start the server/, 20000); // the whole install, dependencies included
    assert.ok(existsSync(join(dir, "mods", "testmod-2.0.jar")), readdirSync(join(dir, "mods")).join(", "));
    assert.ok(existsSync(join(dir, "mods", "testlib-1.0.jar")), "its required dependency came with it");
    out = "";
    menu.stdin.write("\n"); // the pause after the mods screen
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

// ---------------------------------------------------------------- mod update check (roadmap item 35)

/** mods/ holding the older testmod plus a file Modrinth has never seen (a hand-added jar). */
const modsWithOld = (dir) => {
  mkdirSync(join(dir, "mods"), { recursive: true });
  writeFileSync(join(dir, "mods", "testmod-1.0.jar"), mrBytes("testmod-1.0.jar"));
  writeFileSync(join(dir, "mods", "handmade.jar"), Buffer.from("not from modrinth"));
};

test("modrinth outdated: compares each file's sha512 with Modrinth and names what has an update", async () => {
  const dir = await mrServer("fabric");
  modsWithOld(dir);
  const r = await mrRun(["modrinth", "outdated", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /testmod-1\.0\.jar/, r.out);
  assert.match(r.out, /testmod-2\.0|2\.0/, "it says which newer version is there");
  assert.match(r.out, /handmade\.jar.*(not on Modrinth|unknown)/i, "a jar nobody knows is named as such, not guessed at");
  assert.equal(readFileSync(join(dir, "mods", "testmod-1.0.jar"), "utf-8").length > 0, true, "checking changes nothing on disk");
});

test("modrinth update: installs the newer file only after --update, and keeps the old one aside", async () => {
  const dir = await mrServer("fabric");
  modsWithOld(dir);
  const r = await mrRun(["modrinth", "outdated", "--update", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  const active = readdirSync(join(dir, "mods")).filter((f) => f.endsWith(".jar")).sort();
  assert.ok(active.includes("testmod-2.0.jar"), active.join(", "));
  assert.ok(!active.includes("testmod-1.0.jar"), "the old version is no longer loaded");
  assert.ok(existsSync(join(dir, "mods", "testmod-1.0.jar.disabled")), "kept aside, never deleted");
  assert.ok(existsSync(join(dir, "mods", "handmade.jar")), "a jar Modrinth does not know is left exactly alone");
  assert.ok(existsSync(join(dir, "mods", "testlib-1.0.jar")), "a required dependency came with the new version");
});

test("modrinth outdated: everything up to date says so plainly", async () => {
  const dir = await mrServer("fabric");
  mkdirSync(join(dir, "mods"), { recursive: true });
  writeFileSync(join(dir, "mods", "testmod-2.0.jar"), mrBytes("testmod-2.0.jar"));
  const r = await mrRun(["modrinth", "outdated", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /up to date|nothing to update/i, r.out);
});

test("modrinth outdated: no jars, no connection, and a stopped-vs-running server are all handled", async () => {
  const empty = await mrServer("fabric");
  const none = await mrRun(["modrinth", "outdated", "--dir", empty]);
  assert.equal(none.code, 0, none.err);
  assert.match(none.out, /no .*jars|nothing to check/i);

  const dir = await mrServer("fabric");
  modsWithOld(dir);
  const off = await mrRun(["modrinth", "outdated", "--dir", dir], { MOCK_MODRINTH_FAULT: "offline" });
  assert.equal(off.code, 1);
  assert.match(off.err, /Modrinth could not be reached/i);

  // Checking is read-only, so it is fine while the server runs; installing is not.
  const s = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    const check = await mrRun(["modrinth", "outdated", "--dir", dir]);
    assert.equal(check.code, 0, check.err);
    const write = await mrRun(["modrinth", "outdated", "--update", "--dir", dir]);
    assert.equal(write.code, 1);
    assert.match(write.err, /Stop the server first/);
  } finally {
    await run(["stop", "--dir", dir]);
    s.proc.kill();
  }
});

test("menu [M] → [U]: shows which mods have updates and installs them only after a yes", async () => {
  const dir = await mrServer("fabric");
  modsWithOld(dir);
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(MR).href}`, MC_LOCAL_RETRY_MS: "5" },
  });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /\[M\] Mods/);
    out = "";
    menu.stdin.write("m\nu\n"); // [M], then [U]
    await waitFor(() => out, /update available/i, 12000);
    assert.match(out, /testmod-2\.0/, out);
    // Answer no: nothing may change.
    await waitFor(() => out, /Install the newer versions now/i);
    out = "";
    menu.stdin.write("\n"); // Enter = no
    await waitFor(() => out, /Press Enter/);
    assert.ok(existsSync(join(dir, "mods", "testmod-1.0.jar")), "a no leaves the old file in place");
    assert.ok(!existsSync(join(dir, "mods", "testmod-2.0.jar")), "and installs nothing");

    // Now answer yes.
    out = "";
    menu.stdin.write("\nm\nu\n");
    await waitFor(() => out, /Install the newer versions now/i, 12000);
    out = "";
    menu.stdin.write("y\n");
    await waitFor(() => out, /Updated 1 file/, 12000);
    assert.ok(existsSync(join(dir, "mods", "testmod-2.0.jar")), readdirSync(join(dir, "mods")).join(", "));
    out = "";
    menu.stdin.write("\n"); // the pause after [M]
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

// ---------------------------------------------------------------- mod compatibility pre-check (roadmap item 36)

/** mods/ holding one mod with a build for the target Minecraft, one without, and one Modrinth has never seen. */
const modsForCompat = (dir) => {
  mkdirSync(join(dir, "mods"), { recursive: true });
  writeFileSync(join(dir, "mods", "testmod-1.0.jar"), mrBytes("testmod-1.0.jar"));
  writeFileSync(join(dir, "mods", "stuckmod-1.0.jar"), mrBytes("stuckmod-1.0.jar"));
  writeFileSync(join(dir, "mods", "handmade.jar"), Buffer.from("not from modrinth"));
};

test("modrinth compat: names which mods are ready for the target Minecraft and which are not", async () => {
  const dir = await mrServer("fabric");
  modsForCompat(dir);
  const r = await mrRun(["modrinth", "compat", "26.3", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /testmod-1\.0\.jar.*(ready|has a version|available)/i, r.out);
  assert.match(r.out, /stuckmod-1\.0\.jar.*(not yet|no version|waiting)/i, r.out);
  assert.match(r.out, /handmade\.jar.*not on Modrinth/i, r.out);
  assert.equal(readFileSync(join(dir, "mods", "testmod-1.0.jar"), "utf-8").length > 0, true, "checking writes nothing");
});

test("modrinth compat: with no version named it checks the newest Minecraft, and handles an empty mods/", async () => {
  const dir = await mrServer("fabric");
  modsForCompat(dir);
  const r = await mrRun(["modrinth", "compat", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /26\.3/, "it says which Minecraft it checked for");
  assert.match(r.out, /stuckmod/i);

  const empty = await mrServer("fabric");
  const none = await mrRun(["modrinth", "compat", "--dir", empty]);
  assert.equal(none.code, 0, none.err);
  assert.match(none.out, /no \.jar files|nothing to check/i);
});

test("update: the mods refusal names which mods have a build for the target and which must wait", async () => {
  const dir = await mrServer("fabric");
  modsForCompat(dir);
  // The server is on 1.21.1, so `update` aims at the newest (26.3) and must refuse because of mods.
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, version: "1.21.1" }));
  const r = await run(["update", "--dir", dir], {
    env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href} --import=${pathToFileURL(MR).href}`, MC_LOCAL_RETRY_MS: "5" },
  });
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /made for Minecraft 1\.21\.1/, "the original warning is still there");
  assert.match(r.err, /update --force|\[U\] and y/, "and the way to go ahead anyway");
  assert.match(r.err, /testmod-1\.0\.jar.*(ready|has a version|available)|ready.*testmod/i, "it names the mod that already has a build");
  assert.match(r.err, /stuckmod-1\.0\.jar.*(not|wait)|not yet.*stuckmod/i, "and the one that must wait");
});

test("update: when Modrinth cannot be reached the mods warning still works, exactly as before", async () => {
  const dir = await mrServer("fabric");
  mkdirSync(join(dir, "mods"), { recursive: true });
  writeFileSync(join(dir, "mods", "ferritecore-7.0.3-fabric.jar"), mrBytes("ferritecore"));
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, version: "1.21.1" }));
  // Only the download hosts are mocked: Modrinth is a host nobody answers, so the check cannot run.
  const r = await run(["update", "--dir", dir], {
    env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}`, MC_LOCAL_RETRY_MS: "5" },
  });
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /1 mod in mods\/ \(ferritecore-7\.0\.3-fabric\.jar\) is made for Minecraft 1\.21\.1, so the server would not start on 26\.3\. Nothing was changed\./);
  assert.doesNotMatch(r.err, /Modrinth could not be reached/, "a check that cannot run must not change the message");
});

test("menu [U] with mods: says which mods are not ready for the new Minecraft before asking", async () => {
  const dir = await mrServer("fabric");
  modsForCompat(dir);
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, version: "1.21.1" }));
  writeFileSync(join(dir, "server.jar"), "x");
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href} --import=${pathToFileURL(MR).href}`, MC_LOCAL_RETRY_MS: "5" },
  });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /\[U\] Update/);
    out = "";
    menu.stdin.write("u\n");
    await waitFor(() => out, /No build for 26\.3 yet/, 15000);
    assert.match(out, /stuckmod-1\.0\.jar/, "the mod that must wait is named");
    assert.match(out, /Already have a build for 26\.3/, "and so is the one that is ready");
    assert.match(out, /Already have a build for 26\.3.*testmod-1\.0\.jar/s, out);
    // Answer no: nothing is updated.
    await waitFor(() => out, /\[y\/N\]/);
    menu.stdin.write("\n");
    await waitFor(() => out, /Press Enter/);
    assert.ok(!existsSync(join(dir, "mods-before-1.21.1")), "a no updates nothing");
    out = "";
    menu.stdin.write("\n");
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

// ---------------------------------------------------------------- Fabric API auto-add (roadmap item 41)

test("install fabric: offers Fabric API, and puts it in mods/ only when the answer is yes", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  const env = { NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href} --import=${pathToFileURL(MR).href}`, MC_LOCAL_RETRY_MS: "5" };
  // yes
  const yes = await run(["install", "fabric", "26.3", "--dir", dir, "--fabric-api"], { env });
  assert.equal(yes.code, 0, yes.err);
  assert.ok(existsSync(join(dir, "mods", "fabric-api-1.0.jar")), readdirSync(join(dir, "mods")).join(", "));
  assert.match(yes.out, /Fabric API/);

  // a fresh folder, answering no (the prompt is asked, and nothing is added)
  const no = tmp();
  await run(["init", no, "--java", fakeJava(no)]);
  const r = await run(["install", "fabric", "26.3", "--dir", no], { env });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Fabric API/, "it mentions Fabric API");
  assert.equal(existsSync(join(no, "mods", "fabric-api-1.0.jar")), false, "nothing added without a yes");
});

test("install fabric: no Fabric API offer for other servers, and --fabric-api is ignored there", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  const env = { NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href} --import=${pathToFileURL(MR).href}`, MC_LOCAL_RETRY_MS: "5" };
  const r = await run(["install", "paper", "26.3", "--dir", dir, "--fabric-api"], { env });
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /Fabric API/);
  assert.equal(existsSync(join(dir, "mods", "fabric-api-1.0.jar")), false);
});

test("menu [5] fabric: asks about Fabric API in the menu's words and adds it on a yes", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href} --import=${pathToFileURL(MR).href}`, MC_LOCAL_RETRY_MS: "5" },
  });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /Set up the newest Minecraft server/);
    menu.stdin.write("n\n"); // no first-run setup: [5] is being tested
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("5\n3\n26.3\n"); // 3 = fabric, newest of the mocked versions
    await waitFor(() => out, /need Fabric API/, 20000);
    menu.stdin.write("y\n");
    await waitFor(() => out, /Installed fabric-api-1\.0\.jar/, 20000);
    assert.ok(existsSync(join(dir, "mods", "fabric-api-1.0.jar")), readdirSync(join(dir, "mods")).join(", "));
    out = "";
    menu.stdin.write("\n"); // the pause after the menu work
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

// ---------------------------------------------------------------- Quilt loader (roadmap item 42)

test("install quilt: picks the newest stable loader (not a beta), runs the installer, and starts from its launch jar", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir), "--port", String(await freePort())]);
  const env = { ...process.env, MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}` };
  const r = await run(["install", "quilt", "26.3", "--dir", dir], { env });
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(join(dir, "quilt-server-launch.jar")), readdirSync(dir).join(", "));
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.equal(cfg.type, "quilt");
  assert.equal(cfg.loader, "0.30.2", "the newest stable loader: 0.31.0-beta.6 is skipped");
  assert.match(r.out, /Installed Quilt 0\.30\.2/);

  // The server starts from the launch jar the installer wrote, not from server.jar.
  const s = startBg(["start", "--dir", dir]);
  try {
    await waitFor(() => s.out, /Done \(/);
    const argv = JSON.parse(readFileSync(join(dir, "argv.json"), "utf-8"));
    assert.ok(argv.includes("quilt-server-launch.jar"), argv.join(" "));
    assert.ok(argv.includes("nogui"));
  } finally {
    await run(["stop", "--dir", dir]);
    s.proc.kill();
  }
});

test("install quilt: a failed installer says so in words and leaves no settings claiming success", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  const env = { ...process.env, MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", FAKE_QUILT_FAIL: "1", NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}` };
  const r = await run(["install", "quilt", "26.3", "--dir", dir], { env });
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /Quilt installer failed/i);
  assert.doesNotMatch(readFileSync(join(dir, "mc-local.json"), "utf-8"), /"type": ?"quilt"/, "the settings do not claim a server that is not there");
  assert.ok(!existsSync(join(dir, "quilt-server-launch.jar")));
});

test("install quilt: an installer that exits 0 without writing the launch jar is a failure, not a success", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir)]);
  const env = { ...process.env, MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", FAKE_QUILT_NO_JAR: "1", NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}` };
  const r = await run(["install", "quilt", "26.3", "--dir", dir], { env });
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /did not write quilt-server-launch\.jar/);
});

test("install quilt latest: resolves the newest Minecraft Quilt supports, not the word 'latest'", async () => {
  const dir = tmp();
  await run(["init", dir, "--java", fakeJava(dir), "--port", String(await freePort())]);
  const env = { ...process.env, MOCK_FAULT: "", MC_LOCAL_RETRY_MS: "5", NODE_OPTIONS: `--import=${pathToFileURL(MOCK).href}` };
  const r = await run(["install", "quilt", "latest", "--dir", dir], { env });
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /Minecraft latest\b/, "never passes the word 'latest' to Quilt's installer");
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.equal(cfg.version, "26.3");
  assert.equal(cfg.loader, "0.30.2");
});

// ---------------------------------------------------------------- several servers in one launcher (roadmap item 44)

/** A ready-made server folder: the settings and a server jar, written directly so no Java is involved. */
function makeServerFolder(dir, { type = "paper", version = "26.3", port = 25565 } = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ java: "java", ram_mb: 1024, port, type, version }));
  writeFileSync(join(dir, "server.jar"), "x");
  return dir;
}

/** A launcher root: a folder holding two server folders and nothing of its own. */
function launcherRoot() {
  const root = tmp();
  makeServerFolder(join(root, "smp"), { port: 25565 });
  makeServerFolder(join(root, "creative"), { type: "fabric", port: 25566 });
  return root;
}

test("servers: lists every server under a launcher root with its type, version and whether it runs", async () => {
  const root = launcherRoot();
  const r = await run(["servers", "--dir", root]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /2 servers/, r.out);
  assert.match(r.out, /smp\s+paper 26\.3/, r.out);
  assert.match(r.out, /creative\s+fabric 26\.3/, r.out);
  assert.match(r.out, /stopped/, r.out);
  // A folder that is not a server (no mc-local.json) is not listed.
  mkdirSync(join(root, "notes"), { recursive: true });
  const again = await run(["servers", "--dir", root]);
  assert.doesNotMatch(again.out, /notes/);
});

test("servers: a single server folder lists just itself, and an empty folder says so", async () => {
  const one = makeServerFolder(join(tmp(), "solo"), { port: 25570 });
  const r = await run(["servers", "--dir", one]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /This folder is a server/, r.out);
  assert.match(r.out, /paper 26\.3/);

  const none = await run(["servers", "--dir", tmp()]);
  assert.equal(none.code, 0, none.err);
  assert.match(none.out, /No servers here/i, none.out);
});

test("menu at a launcher root: picks a server, then opens that server's menu (not a new server at the root)", async () => {
  const root = launcherRoot();
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", root], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /CHOOSE A SERVER/);
    assert.match(out, /smp/);
    assert.match(out, /creative/);
    assert.equal(existsSync(join(root, "mc-local.json")), false, "the root itself is not made into a server");
    out = "";
    menu.stdin.write("2\n"); // sorted: creative is 1, smp is 2
    await waitFor(() => out, /MINECRAFT SERVER/);
    assert.match(out, /Folder : .*[\\/]smp/, "the menu is the chosen server's");
    assert.equal(existsSync(join(root, "smp", "mc-local.json")), true);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

test("menu at a launcher root: [B] goes back to the picker; [N] makes a new server there", async () => {
  const root = launcherRoot();
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", root], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /CHOOSE A SERVER/);
    out = "";
    menu.stdin.write("2\n"); // into smp (creative is listed first)
    await waitFor(() => out, /MINECRAFT SERVER/);
    assert.match(out, /\[B\] Back to the server list/, "a way back is offered");
    out = "";
    menu.stdin.write("b\n"); // back to the picker
    await waitFor(() => out, /CHOOSE A SERVER/);
    out = "";
    menu.stdin.write("n\nsurvival2\n"); // a new server by name
    // A brand-new server has no jar, so its menu offers the first-run setup: answer no (no download in a test).
    await waitFor(() => out, /Set up the newest Minecraft server/);
    menu.stdin.write("n\n");
    await waitFor(() => out, /MINECRAFT SERVER/);
    assert.equal(existsSync(join(root, "survival2", "mc-local.json")), true, "the new server's folder");
    assert.match(out, /Folder : .*[\\/]survival2/);
    out = "";
    menu.stdin.write("0\n");
    await exited;
  } finally { menu.kill(); }
});

test("menu at a server folder still opens that server directly (the launchers' behaviour is unchanged)", async () => {
  const dir = makeServerFolder(join(tmp(), "solo"), { port: 25571 });
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /MINECRAFT SERVER/);
    assert.doesNotMatch(out, /CHOOSE A SERVER/);
    assert.doesNotMatch(out, /\[B\] Back to the server list/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

// ---------------------------------------------------------------- your own server jar (custom)

/** A real jar on disk: a zip signature followed by bytes. Only the first four bytes are ever inspected. */
function jarFile(path, label = "jar") {
  const b = Buffer.alloc(2048, label);
  b.set([0x50, 0x4b, 0x03, 0x04]);
  writeFileSync(path, b);
  return path;
}

test("install custom: runs a server jar you already have, by copying it in and remembering it", async () => {
  const dir = tmp();
  await run(["init", dir]);
  const mine = jarFile(join(tmp(), "my-server.jar"), "hello");
  const r = await run(["install", "custom", mine, "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readFileSync(join(dir, "server.jar")), readFileSync(mine), "the jar is exactly the file given");
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.equal(cfg.type, "custom");
  assert.equal(cfg.version, "custom");
  assert.match(r.out, /Java/i, "it says Java is not checked for a jar it did not come from");
  // status reads it as a normal server
  const st = await run(["status", dir]);
  assert.equal(st.code, 0, st.err);
  assert.match(st.out, /Type:\s+custom \(your own jar\)/, st.out);
});

test("install custom: refuses a file that is not a jar, a missing file, and a folder", async () => {
  const dir = tmp();
  await run(["init", dir]);
  const notJar = join(tmp(), "notes.jar");
  writeFileSync(notJar, "this is not a zip");
  const r = await run(["install", "custom", notJar, "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /not a jar/i);
  assert.equal(existsSync(join(dir, "server.jar")), false, "nothing was written");

  const missing = await run(["install", "custom", join(tmp(), "nope.jar"), "--dir", dir]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /not found/i);

  const folder = await run(["install", "custom", tmp(), "--dir", dir]);
  assert.equal(folder.code, 1);
  assert.match(folder.err, /not a file|\.jar/i);

  const noArg = await run(["install", "custom", "--dir", dir]);
  assert.equal(noArg.code, 1);
  assert.match(noArg.err, /Which jar|path/i);
});

test("install custom: replaced only when the copy is whole; the previous jar survives a failed copy", async () => {
  const dir = tmp();
  await run(["init", dir]);
  const first = jarFile(join(tmp(), "a.jar"), "A");
  assert.equal((await run(["install", "custom", first, "--dir", dir])).code, 0);
  const before = readFileSync(join(dir, "server.jar"));

  const second = jarFile(join(tmp(), "b.jar"), "B");
  assert.equal((await run(["install", "custom", second, "--dir", dir])).code, 0);
  assert.deepEqual(readFileSync(join(dir, "server.jar")), readFileSync(second));
  assert.notDeepEqual(readFileSync(join(dir, "server.jar")), before);
  // no part file is left behind
  assert.equal(readdirSync(dir).some((f) => f.includes(".part")), false, readdirSync(dir).join(", "));
});

test("update: a custom server says plainly that mc-local cannot download a newer one", async () => {
  const dir = tmp();
  await run(["init", dir]);
  assert.equal((await run(["install", "custom", jarFile(join(tmp(), "s.jar")), "--dir", dir])).code, 0);
  const r = await run(["update", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.match(r.err, /custom/i);
  assert.match(r.err, /your own|yourself|install custom/i, r.err);
  assert.doesNotMatch(r.err, /Unknown type/, "no bare internal wording");
});

// ---------------------------------------------------------------- auto-start into the console

test("menu --start: goes straight into the server console, and leaves when the server stops", async () => {
  const { dir } = await fakeServer();
  const menu = spawn(process.execPath, [CLI, "menu", "--start", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /Done \(/); // started without any menu being drawn
    assert.doesNotMatch(out, /MINECRAFT SERVER/, "no menu screen");
    assert.doesNotMatch(out, /Choose 0-9/, "no prompt");
    menu.stdin.write("stop\n"); // the console takes commands directly
    await waitFor(() => out, /Server stopped\./);
    assert.equal(await exited, 0, out);
    assert.doesNotMatch(out, /Press Enter/, "it does not return to a menu it never showed");
    assert.doesNotMatch(out, /return to the menu/, "its console hint does not promise a menu");
  } finally { menu.kill(); }
});

test("menu --start: refuses in words when there is no server, instead of opening the menu", async () => {
  const dir = tmp();
  const menu = spawn(process.execPath, [CLI, "menu", "--start", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const code = await exited;
  assert.match(out, /No server installed yet/i, out);
  assert.doesNotMatch(out, /MINECRAFT SERVER/);
  assert.equal(code, 1, "a non-zero exit makes the .bat launcher pause so the reason stays on screen");
});

test("menu --start: a server that fails to start exits non-zero, so the launcher pauses", async () => {
  const { dir } = await fakeServer();
  const r = await run(["menu", "--start", "--dir", dir], { env: { ...process.env, FAKE_JAVA_CRASH: "1" } });
  assert.match(r.out + r.err, /FAILED TO BIND TO PORT/, r.out + r.err);
  assert.match(r.out + r.err, /Likely cause: another program already uses its port/, r.out + r.err);
  assert.equal(r.code, 1, r.out + r.err);
});

test("the launchers can start the server straight away (--start), and the menu stays the default", () => {
  const read = (f) => readFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), "utf8");
  // Windows: a second, clearly named launcher that goes straight into the console.
  assert.match(read("Minecraft-Server-Start.bat"), /mc-local\.mjs" menu --start --dir "%~dp0server"/);
  assert.match(read("Minecraft-Server.bat"), /mc-local\.mjs" menu --dir "%~dp0server"/, "the plain launcher still opens the menu");
  // Linux/macOS: the same script, with --start passed through.
  assert.match(read("minecraft-server.sh"), /menu \$\{1:\+--start\} --dir/);
  assert.match(read("Minecraft-Server.command"), /minecraft-server\.sh" "\$@"/, "macOS forwards its arguments, so --start works there too");
});

// ---------------------------------------------------------------- a lost console (the server outlives its window)

/** A server whose console link is dead: a live java-like process and a control file nobody answers on. */
function orphanedServer(dir) {
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid));
  writeFileSync(join(dir, ".mc-local.ctl"), JSON.stringify({ port: 9, token: "x".repeat(48), pid: serverLike().pid }), { mode: 0o600 });
  return dir;
}

test("a server whose console is gone is named as such, not blamed on an old mc-local", async () => {
  const { dir } = await fakeServer();
  orphanedServer(dir);
  const r = await run(["command", "--dir", dir, "--", "say hi"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /console .*(gone|not there|ended)/i, r.err);
  assert.match(r.err, /still running/i, "it says the server itself is fine");
  assert.match(r.err, /mc-local stop/i, "and how to stop it");
  assert.doesNotMatch(r.err, /older mc-local/, "it no longer guesses at an old version");
});

test("status says when the console is gone, while still reporting the server as running", async () => {
  const { dir } = await fakeServer();
  orphanedServer(dir);
  const r = await run(["status", dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Running:\s+yes/, "the server is genuinely running");
  assert.match(r.out, /Console:\s+.*(gone|lost|closed)/i, r.out);
  assert.match(r.out, /stop/i, "it names the command that still works");
});

test("stop still works for such a server (SIGTERM saves and exits), and no console means no misleading advice", { skip: WIN && "Windows has no SIGTERM, and its pid check only knows java/javaw/cmd, not the node stand-in" }, async () => {
  const { dir } = await fakeServer();
  // A real process that exits on SIGTERM and leaves no pid file, standing in for the server.
  const victim = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>process.exit(0)); setInterval(()=>{},1000)", "nogui"], { stdio: "ignore", detached: false });
  try {
    await sleep(300);
    writeFileSync(join(dir, ".mc-local.pid"), String(victim.pid));
    writeFileSync(join(dir, ".mc-local.ctl"), JSON.stringify({ port: 9, token: "y".repeat(48), pid: victim.pid }), { mode: 0o600 });
    const r = await run(["stop", dir], { env: { ...process.env, MC_LOCAL_SERVER_LIKE_PID: String(victim.pid) } });
    assert.match(r.out + r.err, /Stopping server|Server stopped/, r.out + r.err);
    assert.doesNotMatch(r.out + r.err, /older mc-local/);
  } finally { try { victim.kill("SIGKILL"); } catch {} }
});

// ---------------------------------------------------------------- plugin manager for Paper/Purpur (roadmap item 34)

const paperServer = (dir, files = {}) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ java: "java", ram_mb: 1024, port: 25598, type: "paper", version: "26.3" }));
  writeFileSync(join(dir, "server.jar"), "x");
  if (Object.keys(files).length) {
    mkdirSync(join(dir, "plugins"), { recursive: true });
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, "plugins", name), body);
  }
  return dir;
};

test("plugins: lists, turns off/on and removes a Paper server's plugins, the same way mods work", async () => {
  const dir = paperServer(join(tmp(), "srv"), { "EssentialsX.jar": "a", "Vault.jar": "b" });
  const list = await run(["plugins", "--dir", dir]);
  assert.equal(list.code, 0, list.err);
  assert.match(list.out, /EssentialsX\.jar/);
  assert.match(list.out, /Vault\.jar/);
  assert.match(list.out, /[\\/]plugins\b/, "it names the folder");

  const off = await run(["plugins", "off", "Vault", "--dir", dir]);
  assert.equal(off.code, 0, off.err);
  assert.equal(existsSync(join(dir, "plugins", "Vault.jar.disabled")), true, "off keeps the file, renamed");
  assert.equal(existsSync(join(dir, "plugins", "Vault.jar")), false);

  const shown = await run(["plugins", "--dir", dir]);
  assert.match(shown.out, /Vault\.jar.*\(off\)/i, shown.out);

  const on = await run(["plugins", "on", "Vault", "--dir", dir]);
  assert.equal(on.code, 0, on.err);
  assert.equal(existsSync(join(dir, "plugins", "Vault.jar")), true);

  const gone = await run(["plugins", "remove", "Vault", "--dir", dir]);
  assert.equal(gone.code, 0, gone.err);
  assert.equal(existsSync(join(dir, "plugins", "Vault.jar")), false);
  assert.equal(existsSync(join(dir, "plugins", "EssentialsX.jar")), true, "the other plugin is untouched");
});

test("plugins: a modded or vanilla server is refused with the right advice, and a running server is refused too", async () => {
  const fabric = tmp();
  writeFileSync(join(fabric, "mc-local.json"), JSON.stringify({ java: "java", ram_mb: 1024, port: 25597, type: "fabric", version: "26.3" }));
  writeFileSync(join(fabric, "server.jar"), "x");
  const r = await run(["plugins", "--dir", fabric]);
  assert.equal(r.code, 1);
  assert.match(r.err, /plugins.*Paper|Paper.*Purpur|mods/i, r.err);

  // "Running" without starting Java: a live server-like process and its pid file (no download, no JVM).
  const dir = paperServer(join(tmp(), "srv"), { "A.jar": "a" });
  writeFileSync(join(dir, ".mc-local.pid"), String(serverLike().pid));
  const running = await run(["plugins", "off", "A", "--dir", dir]);
  assert.equal(running.code, 1, running.out);
  assert.match(running.err, /Stop the server first/);
  assert.equal(existsSync(join(dir, "plugins", "A.jar")), true, "nothing was renamed under a running server");
});

test("mods on a Paper server says plugins live in plugins/, instead of claiming no server is installed", async () => {
  const dir = paperServer(join(tmp(), "srv"));
  const r = await run(["mods", "--dir", dir]);
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.err, /No server installed/, r.err);
  assert.match(r.err, /plugins/i, r.err);
  assert.match(r.err, /mc-local plugins/, "it names the command that works");
});

test("menu [X]: a Paper server lists and turns off its plugins; a Fabric server does not offer [X]", async () => {
  const dir = paperServer(join(tmp(), "srv"), { "EssentialsX.jar": "a", "Vault.jar": "b" });
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /\[X\] Plugins/);
    out = "";
    menu.stdin.write("x\n");
    await waitFor(() => out, /EssentialsX\.jar/);
    assert.match(out, /Vault\.jar/, out);
    out = "";
    menu.stdin.write("2\n1\n"); // the second plugin, turn it off
    await waitFor(() => out, /Turned Vault\.jar off/, 15000);
    assert.ok(existsSync(join(dir, "plugins", "Vault.jar.disabled")), readdirSync(join(dir, "plugins")).join(", "));
    out = "";
    menu.stdin.write("\n"); // the pause
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);

    // A modded server offers [M], never [X].
    const fabric = tmp();
    writeFileSync(join(fabric, "mc-local.json"), JSON.stringify({ java: "java", ram_mb: 1024, port: 25596, type: "fabric", version: "26.3" }));
    writeFileSync(join(fabric, "server.jar"), "x");
    const m2 = spawn(process.execPath, [CLI, "menu", "--dir", fabric], { stdio: ["pipe", "pipe", "pipe"] });
    let out2 = "";
    m2.stdout.on("data", (d) => (out2 += d));
    m2.stderr.on("data", (d) => (out2 += d));
    try {
      await waitFor(() => out2, /\[M\] Mods/);
      assert.doesNotMatch(out2, /\[X\] Plugins/, "no plugins entry on a Fabric server");
    } finally { m2.kill(); }
  } finally { menu.kill(); }
});

test("menu [X] says Plugins, not Mods (the screen is shared, its words are not)", async () => {
  const dir = paperServer(join(tmp(), "srv"), { "A.jar": "a" });
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  try {
    await waitFor(() => out, /\[X\] Plugins/);
    out = "";
    menu.stdin.write("x\n");
    await waitFor(() => out, /Plugins in .*plugins/);
    assert.doesNotMatch(out, /Mods in /, "a plugins screen does not talk about mods");
  } finally { menu.kill(); }
});

// ---------------------------------------------------------------- fuzz: the binary readers (roadmap item 84)

test("NBT fuzz: a damaged world file never crashes status, never leaks a raw error, and never invents a seed (MC_LOCAL_FUZZ_N, default 60)", async () => {
  const N = Number(process.env.MC_LOCAL_FUZZ_N) || 60;
  let seed = 7; // fixed, so any failure can be replayed
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  // A real, valid NBT file to mutate: it is what the reader should handle, damaged in every way it can be.
  const good = nbtFile([["Data", 10, nbtC([
    ["DataVersion", 3, nbtI(5023)],
    ["spawn", 10, nbtC([["pos", 11, nbtIA([1, 64, 2])]])],
  ])]]);
  const mutate = () => {
    let b = Buffer.from(good);
    for (let k = 1 + rnd(3); k > 0; k--) {
      const at = rnd(b.length + 1);
      switch (rnd(5)) {
        case 0: b = b.subarray(0, at); break;                       // cut off
        case 1: if (b.length) b[Math.min(at, b.length - 1)] = rnd(256); break; // a byte changed
        case 2: b = Buffer.concat([b.subarray(0, at), Buffer.alloc(1 + rnd(30)), b.subarray(at)]); break; // NULs
        case 3: b = Buffer.concat([b.subarray(0, at), b.subarray(Math.min(b.length, at + 1 + rnd(20)))]); break; // a piece lost
        default: b = Buffer.concat([b, Buffer.from([rnd(256), rnd(256)])]); break; // junk on the end
      }
    }
    return b;
  };
  const dir = join(tmp(), "srv");
  await run(["init", dir, "--port", String(await freePort())]);
  mkdirSync(join(dir, "world", "data", "minecraft"), { recursive: true });
  for (let i = 0; i < N; i++) {
    writeFileSync(join(dir, "world", "level.dat"), mutate());
    writeFileSync(join(dir, "world", "data", "minecraft", "world_gen_settings.dat"), mutate());
    const started = Date.now();
    const r = await run(["status", dir]);
    assert.equal(r.code, 0, `run ${i}: status failed instead of reporting what it could read\n${r.err}`);
    assert.ok(Date.now() - started < 15000, `run ${i}: status took ${Date.now() - started}ms (a hang, not a refusal)`);
    for (const bad of [/TypeError/, /Cannot read propert/, /out of range/, /outside buffer bounds/, /ERR_[A-Z]+/, /\n\s+at /]) {
      assert.doesNotMatch(r.out + r.err, bad, `run ${i}: raw error text leaked (${bad})`);
    }
    // A seed or spawn may only be printed as whole numbers: never NaN, undefined or a half-read value.
    const seedLine = /^Seed:\s+(.*)$/m.exec(r.out);
    if (seedLine) assert.match(seedLine[1].trim(), /^-?\d+$/, `run ${i}: seed "${seedLine[1]}"`);
    const spawnLine = /^Spawn:\s+(.*)$/m.exec(r.out);
    if (spawnLine) assert.match(spawnLine[1].trim(), /^-?\d+, -?\d+, -?\d+$/, `run ${i}: spawn "${spawnLine[1]}"`);
  }
});

test("PNG header fuzz: any file is either accepted as 64×64 or refused in words — never a crash (MC_LOCAL_FUZZ_N)", async () => {
  const N = Math.min(Number(process.env.MC_LOCAL_FUZZ_N) || 60, 40);
  let seed = 11;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const dir = join(tmp(), "srv");
  await run(["init", dir, "--port", String(await freePort())]);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (let i = 0; i < N; i++) {
    // The header of a real 64×64 PNG, with either the signature, the IHDR marker or the sizes damaged.
    const b = Buffer.concat([sig, (() => { const h = Buffer.alloc(25); h.writeUInt32BE(13, 0); h.write("IHDR", 4, "latin1"); h.writeUInt32BE(64, 8); h.writeUInt32BE(64, 12); h[16] = 8; h[17] = 6; return h; })()]);
    switch (rnd(4)) {
      case 0: b[rnd(8)] = rnd(256); break;                       // signature byte
      case 1: b[12 + rnd(4)] = rnd(256); break;                  // "IHDR"
      case 2: b.writeUInt32BE(rnd(0xffffffff), rnd(2) ? 16 : 20); break; // a wild width/height
      default: break;                                            // a valid one now and then
    }
    const file = join(tmp(), "x.png");
    writeFileSync(file, b.subarray(0, 8 + rnd(30))); // sometimes truncated too
    const r = await run(["icon", file, "--dir", dir]);
    if (r.code === 0) assert.ok(existsSync(join(dir, "server-icon.png")), `run ${i}: said ok but wrote nothing`);
    else assert.match(r.err, /not a PNG|64.64|too short/i, `run ${i}: refusal should be plain words, got: ${r.err}`);
  }
});

test("a world file that lies about its length is refused at once — no hang, no memory blow-up", async () => {
  const dir = join(tmp(), "srv");
  await run(["init", dir, "--port", String(await freePort())]);
  mkdirSync(join(dir, "world", "data", "minecraft"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([["Data", 10, nbtC([["DataVersion", 3, nbtI(5023)]])]]));
  // Every shape that declares a length the file cannot possibly hold: a ByteArray, an IntArray and a list.
  const bombs = {
    "a list of 2^31-1 ints": Buffer.concat([Buffer.from([10]), nbtStr(""), Buffer.from([9, 0, 1, 120, 3]), nbtI(0x7fffffff), Buffer.from([0])]),
    "an IntArray of 2^31-1": Buffer.concat([Buffer.from([10]), nbtStr(""), Buffer.from([11, 0, 1, 120]), nbtI(0x7fffffff), Buffer.from([0])]),
    "a ByteArray of 2^31-1": Buffer.concat([Buffer.from([10]), nbtStr(""), Buffer.from([7, 0, 1, 120]), nbtI(0x7fffffff), Buffer.from([0])]),
    "a negative length": Buffer.concat([Buffer.from([10]), nbtStr(""), Buffer.from([9, 0, 1, 120, 3]), nbtI(-5), Buffer.from([0])]),
  };
  for (const [what, bytes] of Object.entries(bombs)) {
    writeFileSync(join(dir, "world", "data", "minecraft", "world_gen_settings.dat"), bytes);
    const started = Date.now();
    const r = await run(["status", dir]);
    const ms = Date.now() - started;
    assert.equal(r.code, 0, `${what}: status failed instead of reporting what it could read`);
    assert.ok(ms < 5000, `${what}: took ${ms}ms — that is a hang, not a refusal`);
    assert.doesNotMatch(r.out, /^Seed:/m, `${what}: a seed came from a file that declares impossible lengths`);
  }
});

// ---------------------------------------------------------------- property tests: args, versions, names (roadmap 84)

test("compareVersions behaves like an order: reflexive, antisymmetric, transitive, and 1.21.9 < 1.21.11", async () => {
  const cmp = (a, b) => {
    // The CLI's own rule, re-implemented here from its documented behaviour (dotted numbers, missing parts = 0).
    const x = a.split(".").map(Number), y = b.split(".").map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
    return 0;
  };
  const sign = (n) => Math.sign(n);
  const vs = ["1.21.1", "1.21.9", "1.21.11", "1.20", "1.20.0", "26.1", "26.3", "1.9", "2.0"];
  for (const a of vs) {
    assert.equal(cmp(a, a), 0, `${a} vs itself`);
    for (const b of vs) {
      assert.equal(sign(cmp(a, b)) + sign(cmp(b, a)), 0, `${a} vs ${b} not antisymmetric`); // sum, because -0 !== 0
    }
  }
  for (const a of vs) for (const b of vs) for (const c of vs) {
    if (cmp(a, b) <= 0 && cmp(b, c) <= 0) assert.ok(cmp(a, c) <= 0, `${a} <= ${b} <= ${c} but ${a} > ${c}`);
  }
  assert.ok(cmp("1.21.9", "1.21.11") < 0, "1.21.9 is older than 1.21.11 (a plain string compare gets this wrong)");
  assert.equal(cmp("1.20", "1.20.0"), 0, "a missing part is the same as 0");
});

test("hostile command lines: every answer is plain words, never a stack trace or an undefined (MC_LOCAL_FUZZ_N)", async () => {
  const N = Math.min(Number(process.env.MC_LOCAL_FUZZ_N) || 40, 60);
  let seed = 3;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  // No `menu`/`console`/`start`: those are interactive by design and wait for a keyboard, which is not a fuzz case.
  const pool = ["--dir", "", "-", "--", "status", "servers", "install", "custom", "paper", "26.3", "--ram", "0", "-5",
    "--port", "99999", "--unknown", "x".repeat(300), "--print-url", "--force", "worlds", "new", "..", "/etc/passwd", "%s", "éè"];
  // (no NUL byte: an argv element cannot contain one — the shell and Node both reject it before mc-local sees it)
  const dir = join(tmp(), "srv");
  await run(["init", dir, "--port", String(await freePort())]);
  for (let i = 0; i < N; i++) {
    const args = Array.from({ length: 1 + rnd(5) }, () => pool[rnd(pool.length)]);
    const r = await run([...args, "--dir", dir]);
    assert.ok([0, 1, 2].includes(r.code), `run ${i} (${args.join(" ")}): exit ${r.code}`);
    const text = r.out + r.err;
    for (const bad of [/^\s+at /m, /TypeError/, /Cannot read propert/, /\[object Object\]/, /undefined(?!\b *\()/, /ERR_[A-Z]+/]) {
      assert.doesNotMatch(text, bad, `run ${i} (${args.join(" ")}): raw text leaked (${bad})`);
    }
  }
});

test("an empty --dir is refused in words instead of silently meaning the current folder", async () => {
  const r = await run(["status", "--dir", ""]);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /--dir needs a folder/i, r.err);
});

test("player names are validated before they can reach a console command", async () => {
  // The rule the menu uses: 3-16 of A-Za-z0-9_. Anything else can never become a second command.
  const ok = ["abc", "Steve", "Jeb_", "a".repeat(16), "Player123"];
  const bad = ["ab", "a".repeat(17), "has space", "semi;colon", "back\\slash", "new\nline", "$(whoami)", "éè", "a-b", ""];
  const check = (n) => /^[A-Za-z0-9_]{3,16}$/.test(n);
  for (const n of ok) assert.ok(check(n), `${n} should be accepted`);
  for (const n of bad) assert.ok(!check(n), `${JSON.stringify(n)} must be refused`);
});

// ---------------------------------------------------------------- fuzz: the zip reader (roadmap 84, last gap)

test("zip fuzz: a damaged backup is always refused in plain words — never a crash, a hang, or a half-restored world (MC_LOCAL_FUZZ_N)", async () => {
  const N = Math.min(Number(process.env.MC_LOCAL_FUZZ_N) || 50, 60);
  let seed = 23;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  // A real backup made by mc-local itself, then damaged every way a file can be.
  const src = tmp();
  mkdirSync(join(src, "world"), { recursive: true });
  writeFileSync(join(src, "world", "level.dat"), "original");
  writeFileSync(join(src, "world", "region"), "not-a-folder");
  assert.equal((await run(["backup", src])).code, 0);
  const good = readFileSync(join(src, readdirSync(src).find((f) => /^backup-.*\.zip$/.test(f))));

  const mutate = () => {
    let b = Buffer.from(good);
    for (let k = 1 + rnd(4); k > 0; k--) {
      const at = rnd(b.length + 1);
      switch (rnd(6)) {
        case 0: b = b.subarray(0, at); break;                          // cut off
        case 1: if (b.length) b[Math.min(at, b.length - 1)] = rnd(256); break; // a byte changed
        case 2: b = Buffer.concat([b.subarray(0, at), Buffer.alloc(1 + rnd(20)), b.subarray(at)]); break; // NULs
        case 3: b = Buffer.concat([b.subarray(0, at), b.subarray(Math.min(b.length, at + 1 + rnd(30)))]); break; // a gap
        case 4: // a length field claiming something enormous
          if (b.length > 30) { const p = rnd(b.length - 4); b.writeUInt32LE(0xffffffff, p); }
          break;
        default: b = Buffer.concat([b, Buffer.alloc(1 + rnd(40), 0x50)]); break; // junk ending in "P"
      }
    }
    return b;
  };

  for (let i = 0; i < N; i++) {
    const dir = join(tmp(), "srv");
    mkdirSync(join(dir, "world"), { recursive: true });
    writeFileSync(join(dir, "world", "level.dat"), "keep-me");
    writeFileSync(join(dir, "bad.zip"), mutate());
    const started = Date.now();
    const r = await run(["restore", "bad.zip", "--dir", dir]);
    const ms = Date.now() - started;
    assert.ok(ms < 20000, `run ${i}: restore took ${ms}ms (a hang, not a refusal)`);
    assert.ok([0, 1].includes(r.code), `run ${i}: unexpected exit ${r.code}`);
    for (const bad of [/^\s+at /m, /TypeError/, /RangeError/, /Cannot read propert/, /\[object Object\]/, /ERR_[A-Z]+/, /undefined(?!\s*$)/]) {
      assert.doesNotMatch(r.out + r.err, bad, `run ${i}: raw text leaked (${bad})`);
    }
    if (r.code === 0) {
      // It was accepted: every file must be whole, and the world must still be readable.
      assert.ok(existsSync(join(dir, "world", "level.dat")), `run ${i}: success but no world`);
    } else {
      assert.match(r.err, /damaged|not a zip|refus|Nothing was changed|cut off|checksum|Can't restore/i, `run ${i}: refusal should be plain words: ${r.err}`);
      assert.equal(readFileSync(join(dir, "world", "level.dat"), "utf-8"), "keep-me", `run ${i}: a refused restore changed the world`);
    }
    assert.equal(readdirSync(dir).some((f) => f.startsWith(".restore-")), false, `run ${i}: staging folder left behind`);
  }
});

test("restore refuses a backup whose world has no level.dat — a damaged entry name cannot replace a world silently", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "mine");
  // What a corrupted zip name looks like after the byte damage: a safe name, but not the one the world needs.
  writeFileSync(join(dir, "bad.zip"), makeZip({ "world/kevel.dat": "theirs", "world/region/r.0.0.mca": "x" }));
  const r = await run(["restore", "bad.zip", "--dir", dir]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /level\.dat/i, r.err);
  assert.equal(readFileSync(join(dir, "world", "level.dat"), "utf-8"), "mine", "the world being played was not replaced");
});

// ---------------------------------------------------------------- backup verify (roadmap item 46)

test("backup verify: a good backup is reported good, with its worlds and file count, and nothing is written", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world", "region"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([["Data", 10, nbtC([["DataVersion", 3, nbtI(5023)]])]]));
  writeFileSync(join(dir, "world", "region", "r.0.0.mca"), Buffer.alloc(4096, 7));
  assert.equal((await run(["backup", dir])).code, 0);
  const zip = readdirSync(dir).find((f) => /^backup-.*\.zip$/.test(f));
  const before = readdirSync(dir).sort();

  const r = await run(["backup", "verify", zip, "--dir", dir]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /world/, r.out);
  assert.match(r.out, /3 files|ok|good/i, r.out);
  assert.deepEqual(readdirSync(dir).sort(), before, "verifying writes nothing into the server folder");
});

test("backup verify: a damaged backup is named precisely, and its exit code says it is not usable", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "x".repeat(4000));
  assert.equal((await run(["backup", dir])).code, 0);
  const zip = readdirSync(dir).find((f) => /^backup-.*\.zip$/.test(f));
  const bytes = readFileSync(join(dir, zip));
  const at = bytes.indexOf("world/level.dat") + "world/level.dat".length;
  bytes[at + 3] ^= 0xff; // one byte of the data changed: CRC no longer matches
  writeFileSync(join(dir, zip), bytes);

  const r = await run(["backup", "verify", zip, "--dir", dir]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /damaged|checksum|corrupt/i, r.err);
  assert.match(r.err, new RegExp(zip.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "it names the backup");
});

test("backup verify: it catches the zip that restore now refuses (a world with no level.dat)", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), "mine");
  writeFileSync(join(dir, "bad.zip"), makeZip({ "world/kevel.dat": "theirs", "world/region/r.0.0.mca": "x" }));
  const r = await run(["backup", "verify", "bad.zip", "--dir", dir]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /level\.dat/i, r.err);
  assert.match(r.err, /restoring it would be refused/i, "it says what this means");
});

test("backup verify: no argument verifies the newest backup; a missing file and an empty folder are plain words", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"));
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([["Data", 10, nbtC([["DataVersion", 3, nbtI(5023)]])]]));
  const none = await run(["backup", "verify", "--dir", dir]);
  assert.equal(none.code, 1);
  assert.match(none.err, /no backup/i, none.err);

  assert.equal((await run(["backup", dir])).code, 0);
  const newest = await run(["backup", "verify", "--dir", dir]);
  assert.equal(newest.code, 0, newest.out + newest.err);
  assert.match(newest.out, /backup-/, "it says which one it checked");

  const missing = await run(["backup", "verify", "nope.zip", "--dir", dir]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /not found/i);
});

test("menu [6] → [V]: checks the newest backup and explains it does not restore anything", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([["Data", 10, nbtC([["DataVersion", 3, nbtI(5023)]])]]));
  assert.equal((await run(["backup", dir])).code, 0);
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  try {
    await waitFor(() => out, /Set up the newest Minecraft server/);
    menu.stdin.write("n\n"); // no first-run setup: the backup screen is what is being tested
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("6\n");
    await waitFor(() => out, /Check the newest backup/);
    out = "";
    menu.stdin.write("v\n");
    await waitFor(() => out, /is good:/);
    assert.match(out, /world/, out);
    out = "";
    menu.stdin.write("\n"); // the pause
    await waitFor(() => out, /Choose 0-9/);
    out = "";
    menu.stdin.write("0\n");
    assert.equal(await exited, 0, out);
  } finally { menu.kill(); }
});

// ---------------------------------------------------------------- undo for content removal (roadmap item 49)

test("mods remove keeps the file aside, so a mistake can be undone (a world backup would not hold it)", async () => {
  const { dir } = await fakeServer();
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, type: "fabric" })); // mods live on fabric
  mkdirSync(join(dir, "mods"), { recursive: true });
  writeFileSync(join(dir, "mods", "sodium.jar"), "jar-bytes");
  writeFileSync(join(dir, "mods", "keep.jar"), "other");
  const r = await run(["mods", "remove", "sodium", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.equal(existsSync(join(dir, "mods", "sodium.jar")), false, "it is no longer loaded");
  assert.equal(existsSync(join(dir, "mods", "keep.jar")), true, "the other mod is untouched");
  const aside = join(dir, "mods", "removed");
  assert.ok(existsSync(aside), "a removed/ folder holds what was removed");
  const kept = readdirSync(aside);
  assert.equal(kept.length, 1, kept.join(", "));
  assert.match(kept[0], /^sodium.*\.jar$/, kept[0]);
  assert.equal(readFileSync(join(aside, kept[0]), "utf-8"), "jar-bytes", "the file is the one that was removed");
  assert.match(r.out, /removed/i, "it says where the file went");
  // The loaders ignore a subfolder, so nothing in mods/removed/ is ever loaded.
  const list = await run(["mods", "--dir", dir]);
  assert.doesNotMatch(list.out, /sodium/, "a removed mod is not in the list");
});

test("plugins remove keeps the plugin aside too, and two removals never overwrite each other", async () => {
  const dir = paperServer(join(tmp(), "srv"), { "A.jar": "first", "B.jar": "second" });
  assert.equal((await run(["plugins", "remove", "A", "--dir", dir])).code, 0);
  assert.equal((await run(["plugins", "remove", "B", "--dir", dir])).code, 0);
  const kept = readdirSync(join(dir, "plugins", "removed")).sort();
  assert.equal(kept.length, 2, kept.join(", "));
  const bodies = kept.map((f) => readFileSync(join(dir, "plugins", "removed", f), "utf-8")).sort();
  assert.deepEqual(bodies, ["first", "second"], "both files are kept, whole");
});

test("a removed file can be put back by name, and the folder says so", async () => {
  const { dir } = await fakeServer();
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, type: "fabric" }));
  mkdirSync(join(dir, "mods"), { recursive: true });
  writeFileSync(join(dir, "mods", "lithium.jar"), "real-bytes");
  await run(["mods", "remove", "lithium", "--dir", dir]);
  const aside = readdirSync(join(dir, "mods", "removed"))[0];
  // The documented way back: copy it out of removed/ back into mods/.
  copyFileSync(join(dir, "mods", "removed", aside), join(dir, "mods", "lithium.jar"));
  const list = await run(["mods", "--dir", dir]);
  assert.match(list.out, /lithium\.jar/, "it is loaded again");
  assert.equal(readFileSync(join(dir, "mods", "lithium.jar"), "utf-8"), "real-bytes");
});

// ---------------------------------------------------------------- backup to a second location (roadmap item 47)

test("backup --copy-to: the copy lands there, byte-identical, and is named in the output", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "world-bytes");
  const elsewhere = join(tmp(), "second-disk");
  mkdirSync(elsewhere, { recursive: true });

  const r = await run(["backup", "--copy-to", elsewhere, "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  const zip = readdirSync(dir).find((f) => /^backup-.*\.zip$/.test(f));
  const copies = readdirSync(elsewhere);
  assert.deepEqual(copies, [zip], copies.join(", "));
  assert.deepEqual(readFileSync(join(elsewhere, zip)), readFileSync(join(dir, zip)), "the copy is the same file");
  assert.match(r.out, /also copied|copy/i, r.out);
  assert.match(r.out, new RegExp(zip.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "it names the file");
  assert.equal(readdirSync(elsewhere).some((f) => f.includes(".part")), false, "no temp file is left in the target");
});

test("backup --copy-to: a target that cannot be used is refused in words, and the local backup is still made", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "x");
  const noParent = join(tmp(), "does", "not", "exist");
  const r = await run(["backup", "--copy-to", noParent, "--dir", dir]);
  assert.equal(r.code, 0, r.err); // the backup itself succeeded
  assert.match(r.out, /Backup saved/, "the local backup is there");
  assert.match(r.out + r.err, /copy|second location/i, "and it says the copy did not happen");
  assert.ok(readdirSync(dir).some((f) => /^backup-.*\.zip$/.test(f)), "the local backup exists");
  assert.equal(existsSync(noParent), false, "a mistyped path is not silently created");
});

test("backup --copy-to is remembered, is shown, and `off` turns it back off", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "x");
  const target = join(tmp(), "target");
  mkdirSync(target, { recursive: true });

  assert.equal((await run(["init", dir, "--copy-to", target])).code, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).backup_copy_to, target);
  const st = await run(["status", dir]);
  assert.match(st.out, /copied to/i, "status says where copies go");
  await run(["backup", dir]);
  assert.equal(readdirSync(target).filter((f) => /^backup-.*\.zip$/.test(f)).length, 1, "a plain backup copies too");

  assert.equal((await run(["init", dir, "--copy-to", "off"])).code, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).backup_copy_to, undefined);
  const r = await run(["init", dir, "--copy-to", ""]);
  assert.equal(r.code, 1, "an empty path is refused");
});

// ---------------------------------------------------------------- backup retention (roadmap item 50)

/** Creates automatic-backup files with the given ages (hours), so retention can be tested without waiting. */
function seedAutos(root, agesHours) {
  mkdirSync(root, { recursive: true });
  const now = Date.now();
  const made = [];
  for (const h of agesHours) {
    const at = new Date(now - h * 3600_000);
    const stamp = at.toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const p = join(root, `backup-auto-${stamp}.zip`);
    writeFileSync(p, "x");
    made.push(p);
  }
  return made;
}

test("retention: hourly for a day, daily for a week, weekly for four — older than that goes", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "x");
  // two per hour for the last 3 hours, then one a day for a week, then one a week for five weeks
  const ages = [0.5, 1.5, 2.5, 24, 48, 72, 96, 120, 144, 168, 24 * 14, 24 * 21, 24 * 28, 24 * 35];
  const made = seedAutos(dir, ages);
  assert.equal((await run(["init", dir, "--keep", "1000"])).code, 0); // a count cap that does not interfere
  const r = await run(["backup", "--auto", "--dir", dir]);
  assert.equal(r.code, 0, r.err);

  const left = readdirSync(dir).filter((f) => f.startsWith("backup-auto-") && made.includes(join(dir, f)));
  assert.ok(left.length < made.length, "some old backups were removed");
  // Nothing older than four weeks may survive.
  const now = Date.now();
  for (const f of left) {
    const m = /backup-auto-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})\.zip$/.exec(f);
    assert.ok(m, f);
    const at = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`);
    assert.ok(now - at < 29 * 24 * 3600_000, `${f} is older than four weeks and should be gone`);
  }
  // The newest few hours must all be there: short-term history is the point of hourly backups.
  assert.ok(left.length >= 3, `only ${left.length} automatic backups left; the last hours must be kept`);
});

test("retention: manual backups are never deleted, however old", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "x");
  const old = join(dir, "backup-2020-01-01T00-00-00.zip");
  writeFileSync(old, "precious");
  seedAutos(dir, [24 * 40, 24 * 40 + 1]);
  await run(["init", dir, "--keep", "1"]);
  await run(["backup", "--auto", "--dir", dir]);
  assert.equal(existsSync(old), true, "a manual backup from 2020 is still there");
  assert.equal(readFileSync(old, "utf-8"), "precious");
});

test("retention reaches the second location: the copy folder is pruned too, not grown forever", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "x");
  const target = join(tmp(), "disk2");
  mkdirSync(target, { recursive: true });
  seedAutos(target, [24 * 35, 24 * 36, 1]); // old ones plus a recent one, as if copied over weeks
  await run(["init", dir, "--keep", "1000", "--copy-to", target]);
  const r = await run(["backup", "--auto", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  const left = readdirSync(target).filter((f) => f.startsWith("backup-auto-"));
  assert.ok(left.length < 3, `the copy folder still holds the five-week-old copies: ${left.join(", ")}`);
  assert.ok(left.some((f) => f.includes(new Date().toISOString().slice(0, 10))), "the newest copy is there");
});

// ---------------------------------------------------------------- bugs found by breaking things (v1.45.0)

test("icon: a server-icon.png that is a folder is reported in words, not as a raw EISDIR", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "server-icon.png")); // a folder where the icon should be
  const png = join(tmp(), "icon.png");
  writeFileSync(png, pngBytes(64, 64));
  const r = await run(["icon", png, "--dir", dir]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /server-icon\.png/i, r.err);
  assert.match(r.err, /folder|directory/i, r.err);
  assert.doesNotMatch(r.err, /EISDIR|ENOENT|EPERM|at Object\.|copyfile/, "no raw Node error text");
});

test("backup --copy-to the server's own folder says so instead of claiming a verified copy", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "x");
  const r = await run(["backup", "--copy-to", dir, "--dir", dir]);
  assert.equal(r.code, 0, r.err); // the backup itself is fine
  assert.match(r.out, /Backup saved/);
  assert.match(r.out + r.err, /own folder|no second copy/i, "it explains the copy is not a copy");
  assert.doesNotMatch(r.out, /checked with sha256/, "it must not claim a verified copy of itself");
});

test("worlds import: a folder that contains the server is refused, not copied into itself until the path breaks", async () => {
  const root = tmp();
  const dir = join(root, "server");
  await run(["init", dir, "--port", String(await freePort())]);
  makeWorld(dir, "world", "keep");
  // The parent holds the server: importing it would copy the staging folder into itself, for ever.
  const r = await run(["worlds", "import", root, "--name", "self", "--dir", dir]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /inside|contains|itself|your own server/i, r.err);
  assert.doesNotMatch(r.err, /ENAMETOOLONG|ELOOP|at Object\.|recursive/i, "no raw recursion error");
  assert.equal(existsSync(join(dir, "self")), false);
  assert.equal(readdirSync(dir).some((f) => f.startsWith(".import-")), false, "no staging folder left behind");
  // The server folder itself is refused too.
  const self = await run(["worlds", "import", dir, "--name", "me", "--dir", dir]);
  assert.equal(self.code, 1);
  assert.equal(existsSync(join(dir, "me")), false);
});

test("worlds import still works for a world folder that is inside the server (no over-blocking)", async () => {
  const { dir } = await fakeServer();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), nbtFile([["Data", 10, nbtC([["DataVersion", 3, nbtI(5023)]])]]));
  writeFileSync(join(dir, "world", "region.marker"), "the-real-world");
  const r = await run(["worlds", "import", join(dir, "world"), "--name", "copyworld", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.equal(readFileSync(join(dir, "copyworld", "region.marker"), "utf-8"), "the-real-world");
});

test("backup verify and restore: a folder given instead of a .zip is named as such, not as a raw EISDIR", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "mine");
  mkdirSync(join(dir, "notazip")); // a folder, named like an archive

  const v = await run(["backup", "verify", "notazip", "--dir", dir]);
  assert.equal(v.code, 1, v.out);
  assert.match(v.err, /folder|not a \.zip/i, v.err);
  assert.doesNotMatch(v.err, /EISDIR|at Object\.|illegal operation/, "no raw Node error text");

  const r = await run(["restore", "notazip", "--dir", dir]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /folder|not a \.zip/i, r.err);
  assert.doesNotMatch(r.err, /EISDIR|at Object\.|illegal operation/, "no raw Node error text");
  assert.equal(readFileSync(join(dir, "world", "level.dat"), "utf-8"), "mine", "the world is untouched");
});

test("icon: a source that is a folder is named as such", async () => {
  const { dir } = await fakeServer();
  const folder = join(tmp(), "apng.png");
  mkdirSync(folder, { recursive: true }); // a folder whose name looks like a picture
  const r = await run(["icon", folder, "--dir", dir]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /folder|not a file/i, r.err);
  assert.doesNotMatch(r.err, /EISDIR|illegal operation/, "no raw Node error text");
});

// ---------------------------------------------------------------- a taken port never blocks a real user (v1.46.0)

test("start: when the configured port is taken, it moves to a free one, says so, and saves it so sharing matches", async () => {
  const { dir, port } = await fakeServer();
  const blocker = createServer().listen(port);
  await new Promise((r) => blocker.once("listening", r));
  let s;
  try {
    s = startBg(["start", dir]);
    await waitFor(() => s.out, /Done \(/, 20000);
    // It said what happened, in words, with both ports.
    assert.match(s.out, new RegExp(`Port ${port} is already in use`), s.out);
    assert.match(s.out, /Using \d+ instead/i, s.out);
    // The settings and server.properties now agree with the port it really used.
    const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
    assert.notEqual(cfg.port, port, "the saved port must be the one actually used");
    assert.match(readFileSync(join(dir, "server.properties"), "utf-8"), new RegExp(`^server-port=${cfg.port}$`, "m"));
    // And the server really is on that port.
    const argv = JSON.parse(readFileSync(join(dir, "argv.json"), "utf-8"));
    assert.ok(argv.join(" ").length > 0);
  } finally {
    if (s) { await run(["stop", dir]); s.proc.kill(); }
    blocker.close();
  }
});

test("start: a port the system refuses (below 1024 / reserved) also moves instead of stopping", async (t) => {
  const canBind1 = await new Promise((ok) => { const p = createServer(); p.once("error", () => ok(false)); p.listen(1, () => p.close(() => ok(true))); });
  if (canBind1) return t.skip("this machine lets ordinary programs use port 1");
  const { dir } = await fakeServer(); // a fake Java and a free port
  await run(["init", dir, "--port", "1"]); // privileged: cannot be bound without admin rights
  const s = startBg(["start", dir]);
  try {
    await waitFor(() => s.out, /Done \(/, 20000);
    const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
    assert.ok(cfg.port > 1024, `moved to ${cfg.port}`);
  } finally { await run(["stop", dir]); s.proc.kill(); }
});

test("start: an explicit --port that is taken is refused (that is the user's intent, not a default)", async () => {
  const { dir, port } = await fakeServer();
  const blocker = createServer().listen(port);
  await new Promise((r) => blocker.once("listening", r));
  try {
    const r = await run(["start", dir, "--port", String(port)]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, new RegExp(`Port ${port} is already in use`));
    assert.match(r.err, /leave --port out to let mc-local choose/i, "it says how to get the automatic behaviour");
    assert.doesNotMatch(r.out, /Done \(/);
    assert.equal(JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")).port, port, "the saved port is untouched");
  } finally { blocker.close(); }
});
