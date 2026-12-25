// Runs every way a server gets installed N times each and reports pass/fail per scenario: the four jar server
// types and Forge/NeoForge (through their installer), "latest" and exact versions, re-installs, the Java download, the menu's first-run setup, start's
// automatic Java — and each of them over connections and hosts that misbehave.
//   npm run stress:install                         # every scenario x100, offline (tests/helpers/mock-hosts.mjs)
//   node tests/stress/install-stress.mjs 10 drop   # 10 runs of the scenarios whose name contains "drop"
// No real host is contacted, so this is safe to loop; `npm run stress:net` does the real downloads (a few).
// Unix only: the stand-in Java is a shell script packed with tar.
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, chmodSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir, cpus } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { jarFor, LATEST } from "../helpers/mock-hosts.mjs";

const CLI = fileURLToPath(new URL("../../mc-local.mjs", import.meta.url));
const MOCK = pathToFileURL(fileURLToPath(new URL("../helpers/mock-hosts.mjs", import.meta.url))).href;
const N = Number(process.argv[2] || 100);
const ONLY = process.argv[3];
const ROOT = mkdtempSync(join(tmpdir(), "installstress-"));
const TYPES = ["paper", "vanilla", "fabric", "purpur"];
const MODDED = ["forge", "neoforge"];
/** What the stand-in hosts (mock-hosts.mjs) serve: Minecraft version → Forge/NeoForge build. */
const LOADER = {
  neoforge: { "1.21.1": "21.1.209", "1.21.11": "21.11.48", [LATEST]: "26.3.0.113" },
  forge: { "1.21.1": "52.1.0", "1.21.11": "61.2.5", [LATEST]: "66.1.9" },
};
const CHECKED = ["paper", "vanilla", "purpur"]; // these publish a checksum; fabric does not
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

// ---- a stand-in Java, packed the way Adoptium packs a JRE. It reports the version of the folder it is
// unpacked into (java/jre-25 → 25) and behaves like a tiny Minecraft server once started.
const stage = join(ROOT, "java-stage", "jdk-fake-jre", "bin");
mkdirSync(stage, { recursive: true });
writeFileSync(join(stage, "java.cjs"), `
const v = (/jre-(\\d+)/.exec(__dirname) || [0, "25"])[1];
if (process.argv.includes("-version")) { console.error('openjdk version "' + v + '.0.1"'); process.exit(0); }
if (process.argv.includes("install") && process.argv.includes("server")) { // the Quilt installer: writes a launch jar
  const fs = require("fs");
  if (process.env.STRESS_INSTALLER_FAIL || process.env.FAKE_QUILT_FAIL) { console.log("There was an error installing"); process.exit(1); }
  if (process.env.STRESS_INSTALLER_SLOW) require("child_process").execSync("sleep 30"); // to be killed half-way
  if (process.env.FAKE_QUILT_NO_JAR) { console.log("finished without writing the jar"); process.exit(0); }
  fs.writeFileSync("quilt-server-launch.jar", "launcher");
  console.log("The server installed successfully");
  process.exit(0);
}
if (process.argv.includes("--installServer")) { // a Forge/NeoForge installer: the stand-in installer jar says which
  const fs = require("fs"), path = require("path");
  const jar = process.argv[process.argv.indexOf("-jar") + 1];
  const [, type, ver] = /;(forge|neoforge)-([^;]+);/.exec(fs.readFileSync(jar, "latin1")) || [];
  if (!type || process.env.STRESS_INSTALLER_FAIL) { console.log("There was an error during installation"); process.exit(1); }
  const libs = type === "neoforge" ? "libraries/net/neoforged/neoforge/" + ver : "libraries/net/minecraftforge/forge/" + ver;
  fs.mkdirSync(libs, { recursive: true });
  if (process.env.STRESS_INSTALLER_SLOW) require("child_process").execSync("sleep 30"); // to be killed half-way
  for (const os of ["unix", "win"]) fs.writeFileSync(path.join(libs, os + "_args.txt"), "-cp " + type + ".jar Main\\n");
  console.log("The server installed successfully");
  process.exit(0);
}
console.log('[Server] Done (0.1s)! For help, type "help"');
require("readline").createInterface({ input: process.stdin }).on("line", (l) => { if (l === "stop") process.exit(0); });`);
writeFileSync(join(stage, "java"), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/java.cjs" "$@"\n`);
chmodSync(join(stage, "java"), 0o755);
const JAVA_TGZ = join(ROOT, "jre-fake.tar.gz");
/** The stand-in used directly (--java): it reports Java 25. */
const JAVA_OK = join(stage, "java");
execFileSync("tar", ["-czf", JAVA_TGZ, "-C", join(ROOT, "java-stage"), "jdk-fake-jre"]);
/** A PATH with tar and friends but no java: what a computer without Java looks like. */
const NO_JAVA_PATH = join(ROOT, "bin-no-java");
mkdirSync(NO_JAVA_PATH);
for (const tool of ["tar", "gzip", "sh", "dirname"]) {
  writeFileSync(join(NO_JAVA_PATH, tool), `#!/bin/sh\nexec ${execFileSync("sh", ["-c", `command -v ${tool}`]).toString().trim()} "$@"\n`);
  chmodSync(join(NO_JAVA_PATH, tool), 0o755);
}

const env = (fault, extra = {}) => ({ ...process.env, NO_COLOR: "1", MOCK_FAULT: fault || "", MOCK_JAVA_TGZ: JAVA_TGZ, MC_LOCAL_RETRY_MS: "5", NODE_OPTIONS: `--import=${MOCK}`, ...extra });
const run = (args, { fault, cwd, extra, timeout = 60_000 } = {}) => new Promise((ok) =>
  execFile(process.execPath, [CLI, ...args], { timeout, cwd, env: env(fault, extra) }, (e, out, err) => ok({ code: e ? e.code ?? `signal ${e.signal}` : 0, out, err, all: out + err })));
const freePort = () => new Promise((ok) => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const waitFor = (get, re, ms = 20_000) => new Promise((ok, fail) => {
  const end = Date.now() + ms;
  const poll = () => (re.test(get()) ? ok() : Date.now() > end ? fail(new Error(`timeout waiting for ${re}; saw:\n${get().slice(-700)}`)) : setTimeout(poll, 25));
  poll();
});

let dirs = 0;
const newDir = (name = "server") => join(mkdtempSync(join(ROOT, `d${dirs++}-`)), name);
const cfgOf = (dir) => JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
const jarOf = (dir) => (existsSync(join(dir, "server.jar")) ? readFileSync(join(dir, "server.jar")) : null);
const check = (cond, msg) => { if (!cond) throw new Error(msg); };

/** What must hold after every mc-local run, whatever happened. */
function invariants(dir, r, { allowPart = false } = {}) {
  check([0, 1, 2].includes(r.code), `exit code ${r.code}\n${r.all}`);
  check(!/^\s+at .+:\d+:\d+\)?$/m.test(r.all), `stack trace in the output:\n${r.all}`);
  check(!/TypeError|ReferenceError|undefined|\[object Object\]|\bNaN\b|is not a function|Cannot read prop/.test(r.all), `raw JavaScript error in the output:\n${r.all}`);
  if (r.code !== 0) check(/^Error: \S/m.test(r.err), `failed without an 'Error: …' line:\n${r.all}`);
  if (!existsSync(dir)) return;
  const names = readdirSync(dir);
  if (!allowPart) check(!names.some((f) => f.endsWith(".part")), `left a .part file: ${names}`);
  check(!names.some((f) => /\.(tar\.gz|zip)$/.test(f) && !f.startsWith("backup-")), `left the Java archive: ${names}`);
  if (!allowPart) check(!names.some((f) => /^\.mc-local-.*-installer\.jar/.test(f)), `left the installer: ${names}`);
  if (names.includes("mc-local.json")) cfgOf(dir); // must parse
  const jar = jarOf(dir);
  if (jar) check(jar.subarray(0, 2).toString() === "PK", `server.jar is not a jar (starts with ${JSON.stringify(jar.subarray(0, 20).toString())})`);
}

/** server.jar and mc-local.json describe the same server. */
function installed(dir, type, version) {
  const jar = jarOf(dir);
  check(jar && sha(jar) === sha(jarFor(type, version)), `server.jar is not ${type} ${version}`);
  const cfg = cfgOf(dir);
  check(cfg.type === type && cfg.version === version, `config says ${cfg.type} ${cfg.version}, expected ${type} ${version}`);
}

/** A folder that already holds a working older server; returns a check that nothing in it changed. */
async function withOldServer(type = "paper") {
  const dir = newDir();
  const r = await run(["install", type, "1.21.1", "--dir", dir]);
  check(r.code === 0, "setup install failed: " + r.all);
  const before = [sha(jarOf(dir)), readFileSync(join(dir, "mc-local.json"), "utf-8")];
  return { dir, untouched: () => check(sha(jarOf(dir)) === before[0] && readFileSync(join(dir, "mc-local.json"), "utf-8") === before[1], "a failed install changed the existing server") };
}

/** The Forge/NeoForge argument file and mc-local.json describe the same server. */
function moddedInstalled(dir, type, version) {
  const cfg = cfgOf(dir);
  const loader = LOADER[type][version];
  check(cfg.type === type && cfg.version === version && cfg.loader === loader, `config says ${cfg.type} ${cfg.version} ${cfg.loader}, expected ${type} ${version} ${loader}`);
  const libs = type === "neoforge" ? `libraries/net/neoforged/neoforge/${loader}` : `libraries/net/minecraftforge/forge/${version}-${loader}`;
  check(existsSync(join(dir, libs, "unix_args.txt")), `no ${libs}/unix_args.txt`);
}
/** Quilt's marker of a finished install: the launch jar its installer writes (it has no argument file). */
function quiltInstalled(dir, version) {
  const cfg = cfgOf(dir);
  check(cfg.type === "quilt" && cfg.version === version && /^\d+\.\d+\.\d+$/.test(cfg.loader || ""), `config says ${cfg.type} ${cfg.version} ${cfg.loader}`);
  check(existsSync(join(dir, "quilt-server-launch.jar")), "no quilt-server-launch.jar");
}

/** A folder holding a working Forge/NeoForge 1.21.1; returns a check that its settings did not change. */
async function withOldModded(type) {
  const dir = newDir();
  await run(["init", dir, "--java", JAVA_OK]); // install itself takes no --java
  const r = await run(["install", type, "1.21.1", "--dir", dir]);
  check(r.code === 0, "setup install failed: " + r.all);
  const before = readFileSync(join(dir, "mc-local.json"), "utf-8");
  return { dir, untouched: () => { check(readFileSync(join(dir, "mc-local.json"), "utf-8") === before, "a failed install changed the settings"); moddedInstalled(dir, type, "1.21.1"); } };
}

const scenarios = {};
for (const type of TYPES) {
  scenarios[`${type}: latest`] = async () => {
    const dir = newDir();
    const r = await run(["install", type, "latest", "--dir", dir]);
    invariants(dir, r);
    check(r.code === 0 && /Downloaded 0\.3 MB/.test(r.out), r.all);
    installed(dir, type, LATEST);
  };
  scenarios[`${type}: exact version`] = async () => {
    const dir = newDir("my server (ü) & co");
    const r = await run(["install", type, "1.21.11", "--dir", dir]);
    invariants(dir, r);
    check(r.code === 0, r.all);
    installed(dir, type, "1.21.11");
  };
  scenarios[`${type}: again → up to date, --force → downloads`] = async () => {
    const dir = newDir();
    await run(["install", type, "latest", "--dir", dir]);
    const again = await run(["install", type, "latest", "--dir", dir]);
    invariants(dir, again);
    check(again.code === 0, again.all);
    if (CHECKED.includes(type)) check(/already installed and up to date/.test(again.out), "downloaded again: " + again.all);
    const forced = await run(["install", type, "latest", "--dir", dir, "--force"]);
    invariants(dir, forced);
    check(forced.code === 0 && /Downloaded/.test(forced.out), forced.all);
    installed(dir, type, LATEST);
  };
  scenarios[`${type}: upgrade an older server`] = async () => {
    const { dir } = await withOldServer(type);
    const r = await run(["install", type, "latest", "--dir", dir]);
    invariants(dir, r);
    check(r.code === 0, r.all);
    installed(dir, type, LATEST);
  };
  scenarios[`${type}: connection drops once → retried`] = async () => {
    const dir = newDir();
    const r = await run(["install", type, "latest", "--dir", dir], { fault: "drop-once" });
    invariants(dir, r);
    check(r.code === 0 && /trying again \(2\/3\)/.test(r.out), r.all);
    installed(dir, type, LATEST);
  };
  scenarios[`${type}: connection always drops → old server kept`] = async () => {
    const { dir, untouched } = await withOldServer(type);
    const r = await run(["install", type, "latest", "--dir", dir], { fault: "drop-always" });
    invariants(dir, r);
    check(r.code === 1 && /failed 3 times/.test(r.err), r.all);
    untouched();
  };
  scenarios[`${type}: host answers HTTP 500 once → retried`] = async () => {
    const dir = newDir();
    const r = await run(["install", type, "latest", "--dir", dir], { fault: "http500-once" });
    invariants(dir, r);
    check(r.code === 0, r.all);
    installed(dir, type, LATEST);
  };
  for (const fault of ["http500-always", "offline", "api-garbage", "api-empty", "html-jar", "empty-jar"]) {
    scenarios[`${type}: ${fault} → clear error, old server kept`] = async () => {
      const { dir, untouched } = await withOldServer(type);
      const r = await run(["install", type, "latest", "--dir", dir, "--force"], { fault });
      invariants(dir, r);
      check(r.code === 1, `exit ${r.code}, expected an error:\n${r.all}`);
      untouched();
      const fresh = newDir(); // and in an empty folder: nothing half-installed is left behind
      const r2 = await run(["install", type, "latest", "--dir", fresh], { fault });
      invariants(fresh, r2);
      check(r2.code === 1 && !jarOf(fresh), `exit ${r2.code}, jar ${!!jarOf(fresh)}:\n${r2.all}`);
    };
  }
  scenarios[`${type}: version that doesn't exist`] = async () => {
    const { dir, untouched } = await withOldServer(type);
    const r = await run(["install", type, "9.99.9", "--dir", dir]);
    invariants(dir, r);
    check(r.code === 1 && /9\.99\.9/.test(r.err), r.all);
    untouched();
  };
  scenarios[`${type}: two installs at once in one folder`] = async () => {
    const dir = newDir();
    const rs = await Promise.all([0, 1, 2].map(() => run(["install", type, "latest", "--dir", dir])));
    for (const r of rs) {
      invariants(dir, r, { allowPart: true });
      check(r.code === 0 || /Another install is already running/.test(r.err), r.all);
    }
    check(rs.some((r) => r.code === 0), "no install succeeded:\n" + rs.map((r) => r.all).join("---\n"));
    invariants(dir, rs[0]);
    installed(dir, type, LATEST);
  };
  scenarios[`${type}: killed mid-download, then installed again`] = async () => {
    const { dir, untouched } = await withOldServer(type);
    const p = spawn(process.execPath, [CLI, "install", type, "latest", "--dir", dir], { env: env("stall"), stdio: ["ignore", "pipe", "pipe"] });
    const exited = new Promise((ok) => p.on("exit", ok));
    await waitFor(() => (readdirSync(dir).some((f) => f.endsWith(".part")) ? "part" : ""), /part/);
    p.kill("SIGKILL");
    await exited;
    untouched();
    const r = await run(["install", type, "latest", "--dir", dir]);
    invariants(dir, r);
    check(r.code === 0, r.all);
    installed(dir, type, LATEST);
  };
}
for (const type of CHECKED) {
  scenarios[`${type}: download arrives corrupted once → retried`] = async () => {
    const dir = newDir();
    const r = await run(["install", type, "latest", "--dir", dir], { fault: "corrupt-once" });
    invariants(dir, r);
    check(r.code === 0 && /check\); trying again/.test(r.out), r.all);
    installed(dir, type, LATEST);
  };
  scenarios[`${type}: download always corrupted → old server kept`] = async () => {
    const { dir, untouched } = await withOldServer(type);
    const r = await run(["install", type, "latest", "--dir", dir], { fault: "corrupt-always" });
    invariants(dir, r);
    check(r.code === 1, r.all);
    untouched();
  };
}
scenarios["fabric: download arrives as garbage → refused"] = async () => {
  const { dir, untouched } = await withOldServer("fabric");
  const r = await run(["install", "fabric", "latest", "--dir", dir], { fault: "corrupt-always" });
  invariants(dir, r);
  check(r.code === 1, `installed garbage as server.jar (exit ${r.code}):\n${r.all}`);
  untouched();
};

// v1.20.0: a failing host with an official second source (Mojang's two metadata hosts and two jar URLs, Adoptium's
// API and its GitHub releases) still installs; a host without one says so in plain words and changes nothing.
for (const [fault, other] of [["down:piston-meta.mojang.com", "launchermeta.mojang.com"], ["down:piston-data.mojang.com", "launcher.mojang.com"],
  ["garbage:piston-meta.mojang.com", "launchermeta.mojang.com"]]) {
  scenarios[`vanilla: ${fault} → ${other}, same jar`] = async () => {
    const { dir } = await withOldServer("vanilla");
    const r = await run(["install", "vanilla", "latest", "--dir", dir], { fault });
    invariants(dir, r);
    check(r.code === 0 && r.err.includes(`using ${other} instead`), r.all);
    installed(dir, "vanilla", LATEST);
  };
}
scenarios["vanilla: every Mojang host down → plain words, old server kept"] = async () => {
  const { dir, untouched } = await withOldServer("vanilla");
  const r = await run(["install", "vanilla", "latest", "--dir", dir], { fault: "down:piston-meta.mojang.com,launchermeta.mojang.com" });
  invariants(dir, r);
  check(r.code === 1 && /is not answering right now \(HTTP 503\)\. Nothing was changed; try again later\./.test(r.err), r.all);
  untouched();
};
for (const [type, host] of [["paper", "fill.papermc.io"], ["purpur", "api.purpurmc.org"], ["fabric", "meta.fabricmc.net"]]) {
  scenarios[`${type}: ${host} down → plain words, old server kept`] = async () => {
    const { dir, untouched } = await withOldServer(type);
    const r = await run(["install", type, "latest", "--dir", dir, "--force"], { fault: `down:${host}` });
    invariants(dir, r);
    check(r.code === 1 && r.err.includes(`${host} is not answering right now (HTTP 503). Nothing was changed; try again later.`), r.all);
    untouched();
  };
}

scenarios["different installs at once in one folder → jar and settings still match"] = async () => {
  const dir = newDir();
  const rs = await Promise.all([...TYPES.map((t) => run(["install", t, "latest", "--dir", dir])), run(["java", "25", "--dir", dir])]);
  for (const r of rs) check(r.code === 0 || /Another install is already running/.test(r.err), r.all);
  check(rs.some((r) => r.code === 0), "nothing succeeded");
  invariants(dir, rs[0]);
  const cfg = cfgOf(dir);
  if (jarOf(dir)) installed(dir, cfg.type, LATEST);
  check(cfg.java === "java" || existsSync(join(dir, cfg.java)), `config java = ${cfg.java}`);
  check(!existsSync(join(dir, ".mc-local.install")), "the install lock was left behind");
};
scenarios["a lock left by a killed install doesn't block the next one"] = async () => {
  const dir = newDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".mc-local.install"), "2147483646"); // no such process
  writeFileSync(join(dir, "server.jar.part"), "left by an older mc-local");
  const r = await run(["install", "paper", "latest", "--dir", dir]);
  invariants(dir, r);
  check(r.code === 0, r.all);
  installed(dir, "paper", LATEST);
};
scenarios["usage: unknown type, missing version, stray argument"] = async () => {
  const dir = newDir();
  mkdirSync(dir, { recursive: true });
  for (const args of [["install"], ["install", "paper"], ["install", "spigot", "latest"], ["install", "paper", "latest", "extra"], ["install", "paper", "latest", "--nope"]]) {
    const r = await run([...args, "--dir", dir], { cwd: dir });
    invariants(dir, r);
    check(r.code !== 0 && !jarOf(dir), `'mc-local ${args.join(" ")}' exit ${r.code}, jar ${!!jarOf(dir)}:\n${r.all}`);
  }
  const upper = await run(["install", "Paper", "LATEST", "--dir", dir]); // people type it like the name
  invariants(dir, upper);
  check(upper.code === 0, upper.all);
  installed(dir, "paper", LATEST);
};
scenarios["--print-url downloads nothing"] = async () => {
  for (const type of TYPES) {
    const dir = newDir();
    const r = await run(["install", type, "latest", "--dir", dir, "--print-url"]);
    invariants(dir, r);
    check(r.code === 0 && /^https:\/\/\S+\n$/.test(r.out) && !existsSync(dir), `${type}: ${r.all} (folder created: ${existsSync(dir)})`);
  }
};
scenarios["broken mc-local.json → clear error, jar untouched"] = async () => {
  const { dir } = await withOldServer();
  const jar = sha(jarOf(dir));
  writeFileSync(join(dir, "mc-local.json"), "{ not json");
  const r = await run(["install", "paper", "latest", "--dir", dir]);
  check(r.code === 1 && /not valid JSON/.test(r.err) && sha(jarOf(dir)) === jar, r.all);
  check(!readdirSync(dir).some((f) => f.endsWith(".part")), "left a .part file");
};
scenarios["folder that can't be written → clear error"] = async () => {
  if (process.getuid?.() === 0) return; // root writes anywhere
  const dir = newDir();
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o555);
  try {
    for (const args of [["install", "paper", "latest"], ["java", "25"]]) {
      const r = await run([...args, "--dir", dir]);
      invariants(dir, r);
      check(r.code === 1, `'${args.join(" ")}': ${r.all}`);
    }
  } finally { chmodSync(dir, 0o755); }
};
// Three installs at once over a lock left by a killed install: at most one may hold the folder at a time. Each
// install writes "in <pid>" / "out <pid>" to a trace (MC_LOCAL_LOCK_TRACE); an "in" while another is in = two winners.
scenarios["three installs at once over a stale lock → never two holders"] = async () => {
  const dir = newDir();
  mkdirSync(dir);
  writeFileSync(join(dir, ".mc-local.install"), "2147483646"); // its process is gone
  const trace = join(dir, "lock-trace.txt");
  const n = Number(process.env.STRESS_LOCK_N) || 3;
  const rs = await Promise.all(Array.from({ length: n }, () => run(["install", "paper", "latest", "--dir", dir], { extra: { MC_LOCAL_LOCK_TRACE: trace } })));
  for (const r of rs) check(r.code === 0 || /Another install is (already running|starting)/.test(r.err), r.all);
  check(rs.some((r) => r.code === 0), "no install succeeded:\n" + rs.map((r) => r.all).join("---\n"));
  let holder = null;
  for (const line of readFileSync(trace, "utf-8").trim().split("\n")) {
    const [what, pid] = line.split(" ");
    if (what === "in") { check(holder === null, `two holders at once: ${holder} and ${pid}\n${readFileSync(trace, "utf-8")}`); holder = pid; }
    else { check(holder === pid, `out ${pid} while ${holder} held it`); holder = null; }
  }
  check(!existsSync(join(dir, ".mc-local.install")), "lock left behind");
  installed(dir, "paper", LATEST);
};

scenarios["install while the server runs → refused"] = async () => {
  const { dir, untouched } = await withOldServer();
  // A live process that looks like a server (its command line ends in "nogui"): since v1.12.4 mc-local does not
  // trust a pid file naming any other program, so this runner's own pid no longer counts as a running server.
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "nogui"], { stdio: "ignore" });
  try {
    writeFileSync(join(dir, ".mc-local.pid"), String(server.pid));
    const r = await run(["install", "paper", "latest", "--dir", dir]);
    invariants(dir, r);
    check(r.code === 1 && /Stop the server first/.test(r.err), r.all);
    untouched();
  } finally { server.kill(); }
};

// ---- Java
const javaOk = (dir, feature) => {
  const cfg = cfgOf(dir);
  check(cfg.java.startsWith(`java/jre-${feature}/`) && existsSync(join(dir, cfg.java)), `config java = ${cfg.java}`);
  const v = execFileSync(join(dir, cfg.java), ["-version"], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf-8" });
  return v;
};
scenarios["java: download, again → up to date, --force"] = async () => {
  const dir = newDir("srv with space");
  await run(["install", "paper", "latest", "--dir", dir]);
  const r = await run(["java", "--dir", dir]);
  invariants(dir, r);
  check(r.code === 0 && /Java 25 ready/.test(r.out), r.all);
  javaOk(dir, 25);
  const again = await run(["java", "--dir", dir]);
  invariants(dir, again);
  check(again.code === 0 && /already installed and up to date/.test(again.out), again.all);
  const forced = await run(["java", "--dir", dir, "--force"]);
  invariants(dir, forced);
  check(forced.code === 0 && /Java 25 ready/.test(forced.out), forced.all);
  javaOk(dir, 25);
};
scenarios["java: the version the server needs (1.21.1 → 21), and a chosen one"] = async () => {
  const { dir } = await withOldServer();
  const r = await run(["java", "--dir", dir]);
  invariants(dir, r);
  check(r.code === 0 && /Java 21 ready/.test(r.out), r.all);
  javaOk(dir, 21);
  const r17 = await run(["java", "17", "--dir", dir]);
  invariants(dir, r17);
  check(r17.code === 0, r17.all);
  javaOk(dir, 17);
};
scenarios["java: connection drops once → retried"] = async () => {
  const dir = newDir();
  const r = await run(["java", "25", "--dir", dir], { fault: "java-drop-once" });
  invariants(dir, r);
  check(r.code === 0 && /trying again/.test(r.out), r.all);
  javaOk(dir, 25);
};
for (const fault of ["java-corrupt-always", "java-bad-archive", "http500-always", "offline", "api-garbage", "api-empty"]) {
  scenarios[`java: ${fault} → clear error, working Java kept`] = async () => {
    const dir = newDir();
    check((await run(["java", "25", "--dir", dir])).code === 0, "setup java failed");
    const before = readFileSync(join(dir, "mc-local.json"), "utf-8");
    const r = await run(["java", "25", "--dir", dir, "--force"], { fault });
    invariants(dir, r);
    check(r.code === 1, `exit ${r.code}:\n${r.all}`);
    check(readFileSync(join(dir, "mc-local.json"), "utf-8") === before, "config changed by a failed Java download");
    try { javaOk(dir, 25); } catch (e) { throw new Error(`the Java that worked before is gone after a failed download: ${e.message.split("\n")[0]}`); }
    const fresh = newDir();
    const r2 = await run(["java", "25", "--dir", fresh], { fault });
    invariants(fresh, r2);
    check(r2.code === 1, `exit ${r2.code}:\n${r2.all}`);
    check(!existsSync(join(fresh, "mc-local.json")) || cfgOf(fresh).java === "java", "config points at a Java that was never installed");
  };
}
for (const fault of ["down:api.adoptium.net", "garbage:api.adoptium.net"]) {
  scenarios[`java: ${fault} → Adoptium's releases on GitHub`] = async () => {
    const dir = newDir();
    const r = await run(["java", "25", "--dir", dir], { fault });
    invariants(dir, r);
    check(r.code === 0 && /Adoptium's releases on GitHub instead/.test(r.err) && /Java 25 ready/.test(r.out), r.all);
    javaOk(dir, 25);
    const again = await run(["java", "25", "--dir", dir]); // the same release from either source
    check(again.code === 0 && /already installed and up to date/.test(again.out), again.all);
  };
}
scenarios["java: Adoptium and GitHub both down → plain words, working Java kept"] = async () => {
  const dir = newDir();
  check((await run(["java", "25", "--dir", dir])).code === 0, "setup java failed");
  const r = await run(["java", "25", "--dir", dir, "--force"], { fault: "down:api.adoptium.net,api.github.com" });
  invariants(dir, r);
  check(r.code === 1 && /Nothing was changed; try again later\./.test(r.err), r.all);
  javaOk(dir, 25);
};
scenarios["java: bad version argument"] = async () => {
  const dir = newDir();
  for (const v of ["abc", "0", "-5", "25.5", "999"]) {
    const r = await run(["java", "--dir", dir, "--", v]);
    invariants(dir, r);
    check(r.code !== 0, `java ${v}: ${r.all}`);
  }
};

// ---- the automatic paths: start on a computer without Java, and the menu's first run
scenarios["start: no Java on this computer → fetched automatically, server boots"] = async () => {
  const dir = newDir();
  await run(["install", "paper", "latest", "--dir", dir]);
  const port = await freePort();
  const p = spawn(process.execPath, [CLI, "start", dir, "--port", String(port), "--ram", "512", "--accept-eula"], { env: env("", { PATH: NO_JAVA_PATH }), stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => p.on("exit", ok));
  try {
    await waitFor(() => out, /Done \(|Error/);
    check(/getting it automatically/.test(out) && /Done \(/.test(out), out);
    p.stdin.write("stop\n");
    check((await exited) === 0, "exit code\n" + out);
  } finally { p.kill("SIGKILL"); }
  javaOk(dir, 25);
};
scenarios["start: no Java and the download fails → clear error, nothing started"] = async () => {
  const dir = newDir();
  await run(["install", "paper", "latest", "--dir", dir]);
  const r = await run(["start", dir, "--port", String(await freePort())], { fault: "java-corrupt-always", extra: { PATH: NO_JAVA_PATH } });
  invariants(dir, r);
  check(r.code === 1 && !existsSync(join(dir, ".mc-local.pid")), r.all);
  check(cfgOf(dir).java === "java", "config points at a Java that was never installed");
};
async function menuFirstRun(fault, answers = [""]) {
  const dir = newDir();
  const m = spawn(process.execPath, [CLI, "menu", "--dir", dir], { env: env(fault, { PATH: NO_JAVA_PATH }), stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  m.stdout.on("data", (d) => (out += d));
  m.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => m.on("exit", ok));
  try {
    await waitFor(() => out, /Set up the newest/);
    for (const a of answers) m.stdin.write(a + "\n");
    return { dir, m, exited, get out() { return out; } };
  } catch (e) { m.kill("SIGKILL"); throw e; }
}
scenarios["menu: first run, Enter → server and Java installed"] = async () => {
  const s = await menuFirstRun("");
  try {
    await waitFor(() => s.out, /Let friends anywhere join/);
    s.m.stdin.write("n\n");
    await waitFor(() => s.out, /Server name players see/);
    s.m.stdin.write("Alex & Sam's \"server\" سيرفر\n"); // typed as is: no shell, no quoting problems
    await waitFor(() => s.out, /Press Enter to return/);
    check(/^motd=Alex & Sam's "server" \\u0633\\u064a\\u0631\\u0641\\u0631$/m.test(readFileSync(join(s.dir, "server.properties"), "utf-8")),
      "server name: " + readFileSync(join(s.dir, "server.properties"), "utf-8").match(/^motd=.*$/m));
    s.m.stdin.write("\n");
    await waitFor(() => s.out, /Choose 0-9: $/);
    check(/Server : vanilla 26\.3/.test(s.out) && /✓/.test(s.out) && !/✗/.test(s.out), s.out.slice(-900));
    s.m.stdin.write("0\n");
    check((await s.exited) === 0, "exit code");
  } finally { s.m.kill("SIGKILL"); }
  installed(s.dir, "vanilla", LATEST); // Enter = the official server.jar
  check(/^white-list=false$/m.test(readFileSync(join(s.dir, "server.properties"), "utf-8")), "a new server is open: Minecraft 26.x would turn the whitelist on with nobody on it");
  javaOk(s.dir, 25);
  invariants(s.dir, { code: 0, all: s.out, err: "" });
};
scenarios["menu: first run over a dropping connection → still installed"] = async () => {
  const s = await menuFirstRun("drop-once");
  try {
    await waitFor(() => s.out, /Let friends anywhere join/);
    s.m.stdin.write("n\n\n"); // no sharing; Enter keeps the default server name
    await waitFor(() => s.out, /Press Enter to return/);
    check(/^motd=My Minecraft Server$/m.test(readFileSync(join(s.dir, "server.properties"), "utf-8")), "default server name");
    s.m.stdin.write("\n0\n");
    check((await s.exited) === 0, "exit code");
  } finally { s.m.kill("SIGKILL"); }
  installed(s.dir, "vanilla", LATEST);
  javaOk(s.dir, 25);
};
scenarios["menu: first run, P → Paper instead of the official server"] = async () => {
  const s = await menuFirstRun("", ["p"]);
  try {
    await waitFor(() => s.out, /Let friends anywhere join/);
    s.m.stdin.write("n\n\n");
    await waitFor(() => s.out, /Press Enter to return/);
    s.m.stdin.write("\n0\n");
    check((await s.exited) === 0, "exit code");
  } finally { s.m.kill("SIGKILL"); }
  installed(s.dir, "paper", LATEST);
  javaOk(s.dir, 25);
};
scenarios["menu: first run with no connection → says so, menu still usable"] = async () => {
  const s = await menuFirstRun("offline");
  try {
    await waitFor(() => s.out, /Choose 0-9: $/, 30_000);
    check(/Error: /.test(s.out) && /not installed/.test(s.out), s.out.slice(-900));
    check(!/TypeError|undefined|^\s+at /m.test(s.out), s.out);
    s.m.stdin.write("0\n");
    check((await s.exited) === 0, "exit code");
  } finally { s.m.kill("SIGKILL"); }
  check(!jarOf(s.dir), "a jar appeared without a connection");
};
scenarios["menu: [5] install each type by number"] = async () => {
  const s = await menuFirstRun("", ["n"]);
  try {
    for (const [i, type] of TYPES.entries()) {
      await waitFor(() => s.out, /Choose 0-9: $/);
      let at = s.out.length;
      s.m.stdin.write("5\n");
      await waitFor(() => s.out.slice(at), /Server type \[1\]: $/);
      s.m.stdin.write(`${i + 1}\n`);
      await waitFor(() => s.out.slice(at), /Minecraft version.*: $/);
      s.m.stdin.write("\n");
      // Since v1.30.0 a fabric install asks about Fabric API ("[Y/n]"); answer no so the loop moves on.
      try { await waitFor(() => s.out.slice(at), /Fabric API.*\[Y\/n\] $/, 4000); s.m.stdin.write("n\n"); } catch {}
      await waitFor(() => s.out.slice(at), /Press Enter to return/);
      check(!/Error/.test(s.out.slice(at)), s.out.slice(at));
      installed(s.dir, type, LATEST);
      at = s.out.length;
      s.m.stdin.write("\n");
    }
    await waitFor(() => s.out, /Choose 0-9: $/);
    s.m.stdin.write("0\n");
    check((await s.exited) === 0, "exit code");
  } finally { s.m.kill("SIGKILL"); }
  javaOk(s.dir, 25);
};

for (const type of ["quilt"]) {
  const fresh = async () => { const dir = newDir(); await run(["init", dir, "--java", JAVA_OK]); return dir; };
  scenarios[`${type}: latest`] = async () => {
    const dir = await fresh();
    const r = await run(["install", type, "latest", "--dir", dir]);
    invariants(dir, r);
    check(r.code === 0 && /Installed Quilt .* for Minecraft/.test(r.out), r.all);
    quiltInstalled(dir, LATEST);
  };
  scenarios[`${type}: install again downloads nothing new`] = async () => {
    const dir = await fresh();
    check((await run(["install", type, "latest", "--dir", dir])).code === 0, "first install");
    const r = await run(["install", type, "latest", "--dir", dir]);
    check(r.code === 0 && /already installed and up to date/.test(r.out), r.all);
    quiltInstalled(dir, LATEST);
  };
  scenarios[`${type}: an installer that writes nothing is a failure`] = async () => {
    const dir = await fresh();
    const r = await run(["install", type, "latest", "--dir", dir], { extra: { FAKE_QUILT_NO_JAR: "1" } });
    check(r.code === 1 && /did not write quilt-server-launch\.jar/.test(r.all), r.all);
    check(!existsSync(join(dir, "quilt-server-launch.jar")), "a launch jar appeared");
  };
}

for (const type of MODDED) {
  const fresh = async (name) => { const dir = newDir(name); await run(["init", dir, "--java", JAVA_OK]); return dir; };
  scenarios[`${type}: latest`] = async () => {
    const dir = await fresh("my server (ü) & co"); // the installer runs inside it: spaces and & must not matter
    const r = await run(["install", type, "latest", "--dir", dir]);
    invariants(dir, r);
    check(r.code === 0 && /Installed .* for Minecraft/.test(r.out), r.all);
    moddedInstalled(dir, type, LATEST);
  };
  scenarios[`${type}: again → up to date, --force → installs`] = async () => {
    const dir = await fresh();
    await run(["install", type, "1.21.11", "--dir", dir]);
    const again = await run(["install", type, "1.21.11", "--dir", dir]);
    invariants(dir, again);
    check(again.code === 0 && /already installed and up to date/.test(again.out), again.all);
    const forced = await run(["install", type, "1.21.11", "--dir", dir, "--force"]);
    invariants(dir, forced);
    check(forced.code === 0 && /Installed/.test(forced.out), forced.all);
    moddedInstalled(dir, type, "1.21.11");
  };
  scenarios[`${type}: update an older one (backup first)`] = async () => {
    const { dir } = await withOldModded(type);
    mkdirSync(join(dir, "world"));
    writeFileSync(join(dir, "world", "level.dat"), "data");
    const r = await run(["update", "--dir", dir]);
    invariants(dir, r);
    check(r.code === 0 && /Backup saved/.test(r.out) && /Updated/.test(r.out), r.all);
    moddedInstalled(dir, type, LATEST);
  };
  scenarios[`${type}: no Java on this computer → fetched, then installed`] = async () => {
    const dir = newDir();
    const r = await run(["install", type, "latest", "--dir", dir], { extra: { PATH: NO_JAVA_PATH } });
    invariants(dir, r);
    check(r.code === 0 && /installer needs Java 25/.test(r.out), r.all);
    moddedInstalled(dir, type, LATEST);
    check(/^java\/jre-25\//.test(cfgOf(dir).java), `java is ${cfgOf(dir).java}`);
  };
  for (const fault of ["drop-once", "http500-once", "corrupt-once"]) {
    scenarios[`${type}: ${fault} → retried`] = async () => {
      const dir = await fresh();
      const r = await run(["install", type, "latest", "--dir", dir], { fault });
      invariants(dir, r);
      check(r.code === 0, r.all);
      moddedInstalled(dir, type, LATEST);
    };
  }
  for (const fault of ["drop-always", "corrupt-always", "http500-always", "offline", "api-garbage", "api-empty", "html-jar", "empty-jar"]) {
    scenarios[`${type}: ${fault} → clear error, old one kept`] = async () => {
      const { dir, untouched } = await withOldModded(type);
      const r = await run(["install", type, "latest", "--dir", dir, "--force"], { fault });
      invariants(dir, r);
      check(r.code === 1, `exit ${r.code}, expected an error:\n${r.all}`);
      untouched();
    };
  }
  scenarios[`${type}: the installer fails → named, old one kept`] = async () => {
    const { dir, untouched } = await withOldModded(type);
    const r = await run(["install", type, "latest", "--dir", dir], { extra: { STRESS_INSTALLER_FAIL: "1" } });
    invariants(dir, r);
    check(r.code === 1 && /installer failed .*the server was not changed/.test(r.err) && /Full log:/.test(r.err), r.all);
    untouched();
  };
  scenarios[`${type}: killed while the installer runs, then installed again`] = async () => {
    const { dir, untouched } = await withOldModded(type);
    const p = spawn(process.execPath, [CLI, "install", type, "latest", "--dir", dir], { env: env("", { STRESS_INSTALLER_SLOW: "1" }), stdio: ["ignore", "pipe", "pipe"], detached: true });
    const exited = new Promise((ok) => p.on("exit", ok));
    const libs = type === "neoforge" ? `libraries/net/neoforged/neoforge/${LOADER[type][LATEST]}` : `libraries/net/minecraftforge/forge/${LATEST}-${LOADER[type][LATEST]}`;
    await waitFor(() => (existsSync(join(dir, libs)) ? "half" : ""), /half/);
    process.kill(-p.pid, "SIGKILL"); // mc-local, the installer and its sleep: like closing the window
    await exited;
    untouched();
    const r = await run(["install", type, "latest", "--dir", dir]);
    invariants(dir, r);
    check(r.code === 0, r.all);
    moddedInstalled(dir, type, LATEST);
  };
  scenarios[`${type}: two installs at once in one folder`] = async () => {
    const dir = await fresh();
    const rs = await Promise.all([0, 1, 2].map(() => run(["install", type, "latest", "--dir", dir])));
    for (const r of rs) {
      invariants(dir, r, { allowPart: true });
      check(r.code === 0 || /Another install is already running/.test(r.err), r.all);
    }
    check(rs.some((r) => r.code === 0), "no install succeeded:\n" + rs.map((r) => r.all).join("---\n"));
    invariants(dir, rs[0]);
    moddedInstalled(dir, type, LATEST);
  };
  scenarios[`${type}: installed, then start boots from the argument file`] = async () => {
    const dir = await fresh();
    await run(["install", type, "latest", "--dir", dir]);
    const port = await freePort();
    const s = spawn(process.execPath, [CLI, "start", "--dir", dir, "--port", String(port), "--accept-eula"], { env: env(""), stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    s.stdout.on("data", (d) => (out += d));
    s.stderr.on("data", (d) => (out += d));
    const exited = new Promise((ok) => s.on("exit", ok));
    try {
      await waitFor(() => out, /Done \(/);
      s.stdin.write("stop\n");
      check((await exited) === 0, "start exit code\n" + out);
    } finally { s.kill("SIGKILL"); }
  };
}

// ---- run
const names = Object.keys(scenarios).filter((n) => !ONLY || n.includes(ONLY));
const jobs = names.flatMap((name) => Array.from({ length: N }, () => name));
const results = Object.fromEntries(names.map((n) => [n, { pass: 0, fail: 0, errors: new Map() }]));
const started = Date.now();
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const name = jobs[next++];
    try { await scenarios[name](); results[name].pass++; } catch (e) {
      results[name].fail++;
      const key = String(e.message).replace(/\/tmp\/\S+|d\d+-\w+|pid \d+|port \d+/g, "…").slice(0, 700);
      results[name].errors.set(key, (results[name].errors.get(key) || 0) + 1);
    }
  }
}
await Promise.all(Array.from({ length: Math.max(2, cpus().length) }, worker));
let failed = 0;
for (const name of names) {
  const r = results[name];
  console.log(`${r.fail ? "FAIL" : "ok  "} ${String(r.pass).padStart(4)}/${r.pass + r.fail}  ${name}`);
  for (const [msg, count] of r.errors) console.log(`       x${count}: ${msg.split("\n").join("\n             ")}`);
  failed += r.fail;
}
console.log(`\n${names.length} scenarios x ${N}: ${jobs.length - failed}/${jobs.length} passed in ${((Date.now() - started) / 1000).toFixed(0)} s`);
rmSync(ROOT, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
