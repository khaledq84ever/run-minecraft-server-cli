// 100 different ways through the menu: ten for each key, [1]…[9] and [0]/typed-wrong keys, plus the letter keys.
// Every case presses real keys in a real `mc-local menu`, reads what comes back, and checks the words on screen AND
// what really changed on disk or reached the server console. Each has a folder of its own, a stand-in Java and stand-in
// download hosts (tests/helpers/mock-hosts.mjs): nothing real is started or downloaded.
//   npm run stress:menu100                                # all of them, 4 at a time
//   node tests/stress/menu-100.mjs 7                      # only the cases of key 7
//   node tests/stress/menu-100.mjs "7 negative" 1         # by name, one at a time
// Every case's input and output is kept in a file: MENU100_LOGS=<folder>, or a temp folder printed at the end.
// Unix only (the stand-in Java is a shell script).
import { spawn, execFile, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, chmodSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

if (process.platform === "win32") { console.error("Unix only."); process.exit(2); }
const CLI = fileURLToPath(new URL("../../mc-local.mjs", import.meta.url));
const MOCK = pathToFileURL(fileURLToPath(new URL("../helpers/mock-hosts.mjs", import.meta.url))).href;
const [ONLY = "", AT_ONCE = "4"] = process.argv.slice(2);
const ROOT = mkdtempSync(join(tmpdir(), "menu100-"));
const LOGS = process.env.MENU100_LOGS || join(ROOT, "logs");
mkdirSync(LOGS, { recursive: true });

// ---------------------------------------------------------------- stand-ins
const stage = join(ROOT, "java-stage", "jdk-fake-jre", "bin");
mkdirSync(stage, { recursive: true });
writeFileSync(join(stage, "java.cjs"), `
const fs = require("fs"), path = require("path");
const v = (/jre-(\\d+)/.exec(__dirname) || [0, process.env.FAKE_JAVA_VERSION || "25"])[1];
if (process.argv.includes("-version")) { console.error('openjdk version "' + v + '.0.1"'); process.exit(0); }
if (process.argv.includes("install") && process.argv.includes("server")) { fs.writeFileSync("quilt-server-launch.jar", "launcher"); process.exit(0); }
if (process.argv.includes("--installServer")) {
  const jar = process.argv[process.argv.indexOf("-jar") + 1];
  const [, type, ver] = /;(forge|neoforge)-([^;]+);/.exec(fs.readFileSync(jar, "latin1")) || [];
  if (!type) process.exit(1);
  const libs = (type === "neoforge" ? "libraries/net/neoforged/neoforge/" : "libraries/net/minecraftforge/forge/") + ver;
  fs.mkdirSync(libs, { recursive: true });
  for (const os of ["unix", "win"]) fs.writeFileSync(path.join(libs, os + "_args.txt"), "-cp x.jar Main\\n");
  process.exit(0);
}
console.log('[Server] Done (0.1s)! For help, type "help"');
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  fs.appendFileSync("console.txt", l + "\\n");
  if (l === "list") return console.log("[Server] There are 0 of a max of 20 players online: ");
  console.log("got: " + l);
  if (l === "save-all flush") console.log("[Server] Saved the game");
  if (l === "stop") { console.log("[Server] Saving worlds"); process.exit(0); }
});`);
writeFileSync(join(stage, "java"), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/java.cjs" "$@"\n`);
chmodSync(join(stage, "java"), 0o755);
const JAVA = join(stage, "java");
const JAVA_TGZ = join(ROOT, "jre-fake.tar.gz");
execFileSync("tar", ["-czf", JAVA_TGZ, "-C", join(ROOT, "java-stage"), "jdk-fake-jre"]);

const freePort = () => new Promise((ok) => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); }); });
/** The smallest level.dat mc-local reads: gzipped NBT, Data { DataVersion: 3955 } (Minecraft 1.21.1). */
const LEVEL = gzipSync(Buffer.concat([Buffer.from([10, 0, 0, 10, 0, 4]), Buffer.from("Data"), Buffer.from([3, 0, 11]), Buffer.from("DataVersion"), Buffer.from([0, 0, 0x0f, 0x73, 0, 0])]));
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const check = (ok, what) => { if (!ok) throw new Error(what); };

const MENU = /Choose 0-9: $/;
const ENTER = /Press Enter to return to the menu… $/;
/** Never right on a player's screen, whatever was typed. */
const NEVER = /\bundefined\b|\bNaN\b|\[object |TypeError|ReferenceError|\n\s+at .+:\d+:\d+|Unknown option|is ambiguous|argument missing|^Usage: mc-local/m;

class Case {
  constructor(name) { this.name = name; this.log = ""; this.procs = []; this.neverOk = false; }

  /** A stopped Paper 1.21.1 with a world, unless told otherwise. */
  async setup({ server = true, eula = true, cfg = {}, props = {}, env = {}, java = JAVA } = {}) {
    this.dir = join(mkdtempSync(join(ROOT, "case-")), "my server"); // a space in the path, like a real Desktop folder
    mkdirSync(this.dir, { recursive: true });
    this.port = await freePort();
    this.env = { ...process.env, NO_COLOR: "1", MOCK_JAVA_TGZ: JAVA_TGZ, MC_LOCAL_RETRY_MS: "5", MC_LOCAL_TEST_FREE_MB: "8000", NODE_OPTIONS: `--import=${MOCK}`, ...env };
    const r = await this.cli("init", "--java", java, "--port", String(this.port), "--ram", "768", ...(eula ? ["--accept-eula"] : []));
    check(r.code === 0, "setup: " + r.all);
    if (server) {
      this.setCfg({ type: "paper", version: "1.21.1", ...cfg });
      writeFileSync(join(this.dir, "server.jar"), "x");
      mkdirSync(join(this.dir, "world"));
      writeFileSync(join(this.dir, "world", "level.dat"), LEVEL);
      this.write("world/token.txt", "lvl");
    } else this.setCfg(cfg);
    for (const [k, v] of Object.entries(props)) this.write("server.properties", this.read("server.properties").replace(new RegExp(`^${k}=.*\n?`, "m"), "") + `${k}=${v}\n`);
  }
  cli(cmd, ...args) {
    return new Promise((ok) => execFile(process.execPath, [CLI, cmd, "--dir", this.dir, ...args], { timeout: 60_000, env: this.env },
      (e, out, err) => ok({ code: e ? e.code ?? 1 : 0, all: out + err })));
  }
  read(f) { return readFileSync(join(this.dir, f), "utf-8"); }
  write(f, s) { writeFileSync(join(this.dir, f), s); }
  has(f) { return existsSync(join(this.dir, f)); }
  get cfg() { return JSON.parse(this.read("mc-local.json")); }
  setCfg(o) { this.write("mc-local.json", JSON.stringify({ ...this.cfg, ...o })); }
  prop(k) { return (new RegExp(`^${k}=(.*)$`, "m").exec(this.read("server.properties")) || [])[1]; }
  /** What reached the server's console. */
  get console() { return this.has("console.txt") ? this.read("console.txt").split("\n") : []; }
  backups() { return readdirSync(this.dir).filter((f) => f.startsWith("backup-")); }

  async until(get, re, ms = 25_000) {
    const end = Date.now() + ms;
    while (!re.test(get())) {
      if (Date.now() > end) throw new Error(`never saw ${re}; got:\n${get().slice(-900)}`);
      await sleep(15);
    }
    return get();
  }
  /** Opens the menu; waits for the main prompt (or for `first`). */
  async open(first = MENU, env = {}) {
    this.out = "";
    this.menu = spawn(process.execPath, [CLI, "menu", "--dir", this.dir], { stdio: ["pipe", "pipe", "pipe"], env: { ...this.env, ...env } });
    this.procs.push(this.menu);
    for (const s of [this.menu.stdout, this.menu.stderr]) s.setEncoding("utf8").on("data", (d) => { this.out += d; this.log += d; });
    this.exited = new Promise((ok) => this.menu.on("exit", (code, sig) => ok(code ?? sig)));
    return this.until(() => this.out, first);
  }
  /** Types a line, waits for `re` in what comes after it, and returns that output. */
  async key(text, re) {
    const at = this.out.length;
    this.log += `«${text}⏎»\n`;
    this.menu.stdin.write(text + "\n");
    return this.until(() => this.out.slice(at), re);
  }
  /** Types the answers of a screen one by one, each at its own question, and returns everything printed. */
  async answer(...pairs) {
    let all = "";
    for (const [text, re] of pairs) all += await this.key(text, re);
    return all;
  }
  /** Enter at the pause: the menu must be drawn again. */
  back() { return this.key("", MENU); }
  async quit(key = "0") {
    this.log += `«${key}⏎»\n`;
    this.menu.stdin.write(key + "\n");
    const code = await Promise.race([this.exited, sleep(10_000).then(() => "still open")]);
    check(code === 0, `menu exit: ${code}`);
  }
  /** A server started from another window. */
  async elsewhere() {
    const p = spawn(process.execPath, [CLI, "start", this.dir], { stdio: ["pipe", "pipe", "pipe"], env: this.env });
    this.procs.push(p);
    let out = "";
    for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (out += d));
    this.serverExit = new Promise((ok) => p.on("exit", ok));
    await this.until(() => out, /Done \(/);
    await this.until(() => (this.has(".mc-local.ctl") ? "y" : ""), /y/);
    this.serverOut = () => out;
  }
  /** [7], every question answered in order. */
  settings(a = {}) {
    const q = [["7", /RAM in MB .*: $/], [a.ram ?? "", /Port \[.*: $/], [a.port ?? "", /Automatic backup every.*: $/]];
    q.push([a.every ?? "", Number(a.every) > 0 ? /Keep how many.*: $/ : /Let friends anywhere.*: $/]);
    if (Number(a.every) > 0) q.push([a.keep ?? "", /Let friends anywhere.*: $/]);
    q.push([a.share ?? "", /after a crash\?.*: $/], [a.restart ?? "", /More settings.*: $/]);
    if (a.more) q.push(["y", /never finishes starting.*: $/], [a.limit ?? "", /frozen.*: $/], [a.watch ?? "", /every day at.*: $/], [a.daily ?? "", ENTER]);
    else q.push(["", ENTER]);
    return this.answer(...q);
  }
  async close() {
    if (this.dir && this.has("mc-local.json")) await this.cli("stop", "--force");
    for (const p of this.procs) if (p.exitCode === null) p.kill("SIGKILL");
  }
}

// ---------------------------------------------------------------- the cases: "<key> <what>"
const T = {};
const running = async (c, o) => { await c.setup(o); await c.elsewhere(); await c.open(); };
const stopped = async (c, o) => { await c.setup(o); await c.open(); };
const same = (a, b, what) => check(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`);

// ---- [1] start
T["1 start, stop, back to the menu"] = async (c) => {
  await stopped(c);
  await c.key("1", /Done \(/);
  const o = await c.key("stop", ENTER);
  check(/Server stopped/.test(o), "no 'Server stopped'");
  check(/○ stopped/.test(await c.back()), "not shown as stopped");
  await c.quit();
};
T["1 console commands reach the server"] = async (c) => {
  await stopped(c);
  await c.key("1", /Done \(/);
  await c.key("say hello world", /got: say hello world/);
  await c.key("tp Steve -100 64 -200", /got: tp Steve -100 64 -200/);
  await c.key("stop", ENTER); await c.back(); await c.quit();
};
T["1 start twice in one menu"] = async (c) => {
  await stopped(c);
  for (let i = 0; i < 2; i++) { await c.key("1", /Done \(/); await c.key("stop", ENTER); await c.back(); }
  await c.quit();
};
T["1 already running"] = async (c) => {
  await running(c);
  check(/Already running/.test(await c.key("1", ENTER)), "no 'Already running'");
  await c.back(); await c.quit();
};
T["1 no server installed"] = async (c) => {
  await c.setup({ server: false }); await c.open(/\[Enter\/P\/N\] $/);
  await c.key("n", MENU);
  check(/No server installed yet/.test(await c.key("1", ENTER)), "not told to install first");
  await c.back(); await c.quit();
};
T["1 EULA answered no"] = async (c) => {
  await stopped(c, { eula: false });
  await c.key("1", /do you agree\? \[y\/N\]: $/);
  check(/Not started/.test(await c.key("n", ENTER)), "not refused");
  check(!c.has("eula.txt") || !/eula=true/.test(c.read("eula.txt")), "EULA accepted for the user");
  await c.back(); await c.quit();
};
T["1 EULA answered yes"] = async (c) => {
  await stopped(c, { eula: false });
  await c.key("1", /do you agree\? \[y\/N\]: $/);
  await c.key("y", /Done \(/);
  check(/eula=true/.test(c.read("eula.txt")), "EULA not saved");
  await c.key("stop", ENTER); await c.back(); await c.quit();
};
T["1 port already taken"] = async (c) => {
  await c.setup();
  const s = createServer(); await new Promise((ok) => s.listen(c.port, ok));
  try {
    await c.open();
    const o = await c.key("1", /Done \(/);
    check(/Using \d+ instead/.test(o), "move to another port not said");
    check(c.cfg.port !== c.port && c.prop("server-port") === String(c.cfg.port), "port not saved in both files");
    await c.key("stop", ENTER); await c.back(); await c.quit();
  } finally { s.close(); }
};
T["1 more RAM than the computer has"] = async (c) => {
  await stopped(c, { cfg: { ram_mb: 900000 } });
  check(/RAM/.test(await c.key("1", ENTER)) && !/Done \(/.test(c.out), "not refused");
  await c.back(); await c.quit();
};
T["1 started elsewhere after the menu was drawn"] = async (c) => {
  await stopped(c); await c.elsewhere();
  const o = await c.key("1", ENTER);
  check(/already running/i.test(o), "not told it is running");
  check(!/type 'stop' to save/.test(o), "shows the console hint though no console opened");
  await c.back(); await c.quit();
};

// ---- [2] stop
T["2 stop a running server"] = async (c) => {
  await running(c);
  await c.key("2", ENTER); await c.serverExit;
  check(c.console.includes("stop"), "stop never reached the console");
  check(/○ stopped/.test(await c.back()), "still shown as running"); await c.quit();
};
T["2 nothing is running"] = async (c) => {
  await stopped(c);
  check(/not running/i.test(await c.key("2", ENTER)), "no 'not running'"); await c.back(); await c.quit();
};
T["2 no server installed"] = async (c) => {
  await c.setup({ server: false }); await c.open(/\[Enter\/P\/N\] $/); await c.key("n", MENU);
  check(/not running/i.test(await c.key("2", ENTER)), "no 'not running'"); await c.back(); await c.quit();
};
T["2 twice"] = async (c) => {
  await running(c); await c.key("2", ENTER); await c.back();
  check(/not running/i.test(await c.key("2", ENTER)), "second stop"); await c.back(); await c.quit();
};
T["2 with spaces around it"] = async (c) => { await running(c); await c.key("  2  ", ENTER); await c.serverExit; await c.back(); await c.quit(); };
T["2 stopped elsewhere after the menu was drawn"] = async (c) => {
  await running(c); await c.cli("stop"); await c.serverExit;
  check(/not running/i.test(await c.key("2", ENTER)), "no 'not running'"); await c.back(); await c.quit();
};
T["2 started elsewhere after the menu was drawn"] = async (c) => {
  await stopped(c); await c.elsewhere(); await c.key("2", ENTER); await c.serverExit; await c.back(); await c.quit();
};
T["2 leftover pid file of a dead server"] = async (c) => {
  await c.setup(); c.write("server.pid", "999999"); c.write(".mc-local.pid", "999999"); await c.open();
  check(/○ stopped/.test(c.out), "a dead pid counts as running");
  check(/not running/i.test(await c.key("2", ENTER)), "no 'not running'"); await c.back(); await c.quit();
};
T["2 then 1 starts it again"] = async (c) => {
  await running(c); await c.key("2", ENTER); await c.serverExit; await c.back();
  await c.key("1", /Done \(/); await c.key("stop", ENTER); await c.back(); await c.quit();
};
T["2 with damaged settings"] = async (c) => {
  await running(c); c.write("mc-local.json", "{ broken"); await c.key("2", ENTER); await c.serverExit; await c.back(); await c.quit();
};

// ---- [3] restart
T["3 restart a running server"] = async (c) => {
  await running(c); await c.key("3", /Done \(/); await c.serverExit; await c.key("stop", ENTER); await c.back(); await c.quit();
};
T["3 when stopped it starts"] = async (c) => { await stopped(c); await c.key("3", /Done \(/); await c.key("stop", ENTER); await c.back(); await c.quit(); };
T["3 no server installed"] = async (c) => {
  await c.setup({ server: false }); await c.open(/\[Enter\/P\/N\] $/); await c.key("n", MENU);
  check(/No server installed yet/.test(await c.key("3", ENTER)), "not told"); await c.back(); await c.quit();
};
T["3 twice"] = async (c) => {
  await running(c);
  for (let i = 0; i < 2; i++) { await c.key("3", /Done \(/); await c.key("stop", ENTER); await c.back(); }
  await c.quit();
};
T["3 EULA answered no"] = async (c) => {
  await stopped(c, { eula: false }); await c.key("3", /do you agree\? \[y\/N\]: $/);
  check(/Not started/.test(await c.key("", ENTER)), "Enter must mean no"); await c.back(); await c.quit();
};
T["3 console works after it"] = async (c) => {
  await running(c); await c.key("3", /Done \(/); await c.key("say back", /got: say back/); await c.key("stop", ENTER); await c.back(); await c.quit();
};
T["3 started elsewhere after the menu was drawn"] = async (c) => {
  await stopped(c); await c.elsewhere();
  await c.key("3", /Done \(/); await c.serverExit; // the running copy is really restarted
  await c.key("stop", ENTER); await c.back(); await c.quit();
};
T["3 stopped elsewhere after the menu was drawn"] = async (c) => {
  await running(c); await c.cli("stop"); await c.serverExit;
  await c.key("3", /Done \(/); await c.key("stop", ENTER); await c.back(); await c.quit();
};
T["3 a new port is used after it"] = async (c) => {
  await running(c); const p = await freePort();
  await c.settings({ port: String(p) }); await c.back();
  await c.key("3", /Done \(/); same(c.prop("server-port"), String(p), "port"); await c.key("stop", ENTER); await c.back(); await c.quit();
};
T["3 Java too old, download refused"] = async (c) => {
  await stopped(c, { env: { FAKE_JAVA_VERSION: "8" } });
  await c.key("3", /Download Java \d+ .*\[Y\/n\] $/); await c.key("n", ENTER);
  check(!c.has("java"), "downloaded anyway"); await c.back(); await c.quit();
};

// ---- [4] send a command
const send = async (c, text, want = text) => {
  await c.key("4", /Command \(.*: $/); await c.key(text, ENTER);
  await c.until(() => c.console.join("\n"), new RegExp("^" + want.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "m"), 5000);
  await c.back();
};
T["4 say hi"] = async (c) => { await running(c); await send(c, "say hi"); await c.quit(); };
T["4 negative numbers"] = async (c) => { await running(c); await send(c, "tp Steve -100 64 -200"); await c.quit(); };
T["4 starts with a dash"] = async (c) => { await running(c); await send(c, "--help"); await c.quit(); };
T["4 quotes and shell characters"] = async (c) => { await running(c); await send(c, `say "a" 'b' $HOME; touch pwned && \`id\` | x`); check(!c.has("pwned"), "ran in a shell"); await c.quit(); };
T["4 Arabic and emoji"] = async (c) => { await running(c); await send(c, "say مرحبا 🎮"); await c.quit(); };
T["4 Enter sends nothing"] = async (c) => {
  await running(c); await c.key("4", /Command \(.*: $/); const n = c.console.filter((l) => l && l !== "list").length;
  await c.key("", ENTER); same(c.console.filter((l) => l && l !== "list").length, n, "lines sent"); await c.back(); await c.quit();
};
T["4 not running"] = async (c) => { await stopped(c); check(/not running/.test(await c.key("4", ENTER)), "not told"); await c.back(); await c.quit(); };
T["4 stop typed as the command"] = async (c) => {
  await running(c); await c.key("4", /Command \(.*: $/); await c.key("stop", ENTER); await c.serverExit;
  check(/○ stopped/.test(await c.back()), "still running"); await c.quit();
};
T["4 started elsewhere after the menu was drawn"] = async (c) => { await stopped(c); await c.elsewhere(); await send(c, "say now"); await c.quit(); };
T["4 a very long line"] = async (c) => { await running(c); await send(c, "say " + "x".repeat(3000)); await c.quit(); };

// ---- [5] install
const install = async (c, type, ver, end = ENTER) => { await c.key("5", /Server type \[1\]: $/); await c.key(type, /Minecraft version .*: $/); return c.key(ver, end); };
const installed = (c, type, version) => same([c.cfg.type, c.cfg.version], [type, version], "installed");
T["5 Enter, Enter = newest Paper"] = async (c) => { await stopped(c); await install(c, "", ""); installed(c, "paper", "26.3"); await c.back(); await c.quit(); };
T["5 vanilla by number"] = async (c) => { await stopped(c); await install(c, "2", "1.21.11"); installed(c, "vanilla", "1.21.11"); await c.back(); await c.quit(); };
T["5 PURPUR by name in capitals"] = async (c) => { await stopped(c); await install(c, "PURPUR", "1.21.1"); installed(c, "purpur", "1.21.1"); await c.back(); await c.quit(); };
T["5 fabric without Fabric API"] = async (c) => { await stopped(c); await install(c, "3", "1.21.1", /Fabric API.*\[Y\/n\] $/); await c.key("n", ENTER); installed(c, "fabric", "1.21.1"); check(/\[M\]/.test(await c.back()), "no [M]"); await c.quit(); };
T["5 neoforge"] = async (c) => { await stopped(c); await install(c, "neoforge", "1.21.1"); installed(c, "neoforge", "1.21.1"); await c.back(); await c.quit(); };
T["5 a type that is not in the list"] = async (c) => {
  await stopped(c);
  for (const bad of ["9", "0", "-1", "spigot"]) { await c.key("5", /Server type \[1\]: $/); check(/Not a valid choice/.test(await c.key(bad, ENTER)), bad + " accepted"); await c.back(); }
  installed(c, "paper", "1.21.1"); await c.quit();
};
T["5 a version that does not exist"] = async (c) => { await stopped(c); const o = await install(c, "1", "9.9.9"); check(/Error|not|no /i.test(o), "no reason given"); installed(c, "paper", "1.21.1"); same(c.read("server.jar"), "x", "jar"); await c.back(); await c.quit(); };
T["5 a version starting with a dash"] = async (c) => { await stopped(c); const o = await install(c, "1", "-1.21"); check(/-1\.21/.test(o), "the wrong version is not named"); installed(c, "paper", "1.21.1"); await c.back(); await c.quit(); };
T["5 while running"] = async (c) => { await running(c); check(/Stop the server first/.test(await c.key("5", ENTER)), "not refused"); await c.back(); await c.quit(); };
T["5 no internet"] = async (c) => { await stopped(c, { env: { MOCK_FAULT: "offline" } }); const o = await install(c, "1", ""); check(/internet|connect|reach/i.test(o), "no plain reason:\n" + o); same(c.read("server.jar"), "x", "jar"); await c.back(); await c.quit(); };

// ---- [6] backup and restore
const backup = async (c, k = "1") => { await c.key("6", /Choose \[1\]: $/); const o = await c.key(k, ENTER); await c.back(); return o; };
T["6 Enter makes a backup"] = async (c) => { await stopped(c); check(/Backup saved/.test(await backup(c, "")), "not saved"); same(c.backups().length, 1, "backups"); await c.quit(); };
T["6 backup while running"] = async (c) => { await running(c); check(/Backup saved/.test(await backup(c)), "not saved"); check(c.console.includes("save-all flush"), "world not flushed first"); await c.quit(); };
T["6 restore brings the world back"] = async (c) => {
  await stopped(c); await backup(c); c.write("world/token.txt", "griefed");
  await c.key("6", /Choose \[1\]: $/); await c.key("2", /\[y\/N\] $/); await c.key("y", ENTER);
  same(c.read("world/token.txt"), "lvl", "world"); await c.back(); await c.quit();
};
T["6 restore answered with Enter"] = async (c) => {
  await stopped(c); await backup(c); c.write("world/token.txt", "newer");
  await c.key("6", /Choose \[1\]: $/); await c.key("2", /\[y\/N\] $/); await c.key("", ENTER);
  same(c.read("world/token.txt"), "newer", "world"); await c.back(); await c.quit();
};
T["6 restore while running"] = async (c) => { await running(c); await backup(c); await c.key("6", /Choose \[1\]: $/); check(/Stop the server first/.test(await c.key("2", ENTER)), "not refused"); await c.back(); await c.quit(); };
T["6 V checks the newest backup"] = async (c) => { await stopped(c); await backup(c); await c.key("6", /\[V\][\s\S]*Choose \[1\]: $/); const o = await c.key("V", ENTER); check(!/Error/.test(o), o); await c.back(); await c.quit(); };
T["6 choices that are not in the list"] = async (c) => {
  await stopped(c); await backup(c);
  for (const bad of ["3", "0", "-2", "abc", "2.5", "0x2", "2e0", "1e0"]) { const o = await backup(c, bad); check(/Not a valid choice/.test(o), `'${bad}' accepted:\n${o}`); }
  same(c.backups().length, 1, "backups"); await c.quit();
};
T["6 no world yet"] = async (c) => { await c.setup(); rmSync(join(c.dir, "world"), { recursive: true }); await c.open(); const o = await backup(c); check(!/Backup saved/.test(o) && /world/i.test(o), o); await c.quit(); };
T["6 V with no backup"] = async (c) => { await stopped(c); check(/Not a valid choice/.test(await backup(c, "v")), "accepted"); await c.quit(); };
T["6 a damaged backup"] = async (c) => {
  await stopped(c); await backup(c); c.write(c.backups()[0], "not an archive");
  await c.key("6", /Choose \[1\]: $/); await c.key("2", /\[y\/N\] $/); check(/Error/.test(await c.key("y", ENTER)), "no error");
  same(c.read("world/token.txt"), "lvl", "world"); await c.back(); await c.quit();
};

// ---- [7] settings
const rejected = async (c, a, why) => { // refused in words, nothing changed, and no "restart to apply"
  const before = c.cfg; const o = await c.settings(a);
  check(why.test(o), `not refused with ${why}:\n${o.slice(-500)}`); same(c.cfg, before, "settings"); check(!/Settings saved/.test(o), "says saved"); await c.back(); return o;
};
T["7 Enter everywhere changes nothing"] = async (c) => { await stopped(c); const b = c.cfg; await c.settings(); same(c.cfg, b, "settings"); await c.back(); await c.quit(); };
T["7 every setting at once"] = async (c) => {
  await stopped(c); const p = await freePort();
  await c.settings({ ram: "2048", port: String(p), every: "30", keep: "5", share: "y", restart: "n", more: true, limit: "15", watch: "n", daily: "04:30" });
  const g = c.cfg; same([g.ram_mb, g.port, g.backup_every_min, g.backup_keep, g.share, g.auto_restart, g.start_timeout_min, g.watchdog, g.restart_daily], [2048, p, 30, 5, true, false, 15, false, "04:30"], "settings");
  same(c.prop("server-port"), String(p), "server-port"); await c.back(); await c.quit();
};
T["7 negative numbers"] = async (c) => { await stopped(c); await rejected(c, { ram: "-2048" }, /whole number/); await rejected(c, { port: "-1" }, /whole number/); await rejected(c, { every: "-5" }, /whole number/); await c.quit(); };
T["7 words where a number belongs"] = async (c) => { await stopped(c); await rejected(c, { ram: "lots" }, /whole number/); await rejected(c, { port: "abc" }, /whole number/); await rejected(c, { ram: "2.5" }, /whole number/); await c.quit(); };
T["7 numbers out of range"] = async (c) => { await stopped(c); await rejected(c, { ram: "100" }, /whole number/); await rejected(c, { port: "99999" }, /whole number/); await rejected(c, { port: "0" }, /whole number/); await c.quit(); };
T["7 a bad daily time"] = async (c) => { await stopped(c); for (const daily of ["25:00", "4:75", "noon", "-1:00"]) await rejected(c, { more: true, daily }, /HH:MM/); await c.quit(); };
T["7 share answered with nonsense"] = async (c) => { await stopped(c); const o = await c.settings({ share: "maybe", restart: "5" }); check(/Sharing not changed/.test(o) && /Restart after a crash not changed/.test(o), o); await c.back(); await c.quit(); };
T["7 rejected while running"] = async (c) => { await running(c); const o = await rejected(c, { port: "99999" }, /whole number/); check(!/to apply/.test(o), "says 'restart to apply' though nothing was saved"); await c.quit(); };
T["7 daily restart on, then off"] = async (c) => { await stopped(c); await c.settings({ more: true, daily: "05:00" }); check(/Restarts every day at 05:00/.test(await c.back()), "not on the menu"); await c.settings({ more: true, daily: "off" }); check(!c.cfg.restart_daily, "still on"); await c.back(); await c.quit(); };
T["7 with damaged settings, then R"] = async (c) => { await stopped(c); c.write("mc-local.json", `{"ram_mb": 768, "port": ${c.port}, oops`); await c.key("z", ENTER); check(/\[R\]/.test(await c.back()), "no [R]"); await c.key("r", ENTER); same(c.cfg.port, c.port, "kept port"); await c.back(); await c.settings({ ram: "1024" }); same(c.cfg.ram_mb, 1024, "ram"); await c.back(); await c.quit(); };

// ---- [8] Java
const java = async (c, v) => { await c.key("8", /Java version \[\d+\]: $/); const o = await c.key(v, ENTER); await c.back(); return o; };
const jres = (c) => (c.has("java") ? readdirSync(join(c.dir, "java")).filter((f) => f.startsWith("jre-")) : []);
T["8 Enter gets the one the server needs"] = async (c) => { await stopped(c); await java(c, ""); same(jres(c), ["jre-21"], "java"); check(/java.*jre-21/.test(c.cfg.java), c.cfg.java); await c.quit(); };
T["8 version 25"] = async (c) => { await stopped(c); await java(c, "25"); same(jres(c), ["jre-25"], "java"); await c.quit(); };
T["8 twice does not download again"] = async (c) => { await stopped(c); await java(c, ""); check(/already installed/.test(await java(c, "")), "downloaded twice"); await c.quit(); };
const badJava = (v) => async (c) => { await stopped(c); const b = c.cfg; const o = await java(c, v); check(/Error/.test(o), "no error:\n" + o); check(/whole number/.test(o), "no plain reason:\n" + o); same(jres(c), [], "java"); same(c.cfg, b, "settings"); await c.quit(); };
T["8 letters"] = badJava("abc");
T["8 a negative number"] = badJava("-5");
T["8 a path"] = badJava("../../x");
T["8 two words"] = badJava("21 lts");
T["8 no internet"] = async (c) => { await stopped(c, { env: { MOCK_FAULT: "offline" } }); const o = await java(c, ""); check(/internet|connect|reach/i.test(o), o); same(jres(c), [], "java"); await c.quit(); };
T["8 the download is damaged"] = async (c) => { await stopped(c, { env: { MOCK_FAULT: "java-bad-archive" } }); const o = await java(c, ""); check(/Error/.test(o), o); same(c.cfg.java, JAVA, "java setting"); await c.quit(); };
T["8 then the server starts with it"] = async (c) => { await stopped(c); await java(c, ""); await c.key("1", /Done \(/); await c.key("stop", ENTER); await c.back(); await c.quit(); };

// ---- [9] open the folder
/** A PATH whose xdg-open does `script` (null: there is none, as on a server without a desktop). */
const opener = (c, script) => {
  const bin = mkdtempSync(join(ROOT, "bin-"));
  if (script !== null) { writeFileSync(join(bin, "xdg-open"), `#!/bin/sh\n${script}\n`); chmodSync(join(bin, "xdg-open"), 0o755); }
  return { PATH: `${bin}:/usr/bin:/bin`, OPENED: join(c.dir, "opened.txt") };
};
const RECORD = 'printf "%s" "$1" > "$OPENED"';
const openFolder = async (c, script, prep = c.setup()) => { await prep; await c.open(MENU, opener(c, script)); };
const wasOpened = async (c) => { await c.until(() => (c.has("opened.txt") ? c.read("opened.txt") : ""), /./, 5000); same(c.read("opened.txt"), c.dir, "opened"); };
T["9 opens the server folder"] = async (c) => { await openFolder(c, RECORD); await c.key("9", MENU); await wasOpened(c); await c.quit(); };
T["9 no desktop: the path is shown"] = async (c) => { await openFolder(c, null); const o = await c.key("9", ENTER); check(o.includes("Folder: " + c.dir), "path not shown"); if (ENTER.test(o)) await c.back(); await c.quit(); };
T["9 the opener fails: the path is shown"] = async (c) => { await openFolder(c, "exit 3"); const o = await c.key("9", /Choose 0-9: $|menu… $/); check(o.includes("Folder: " + c.dir), "nothing said, nothing opened"); if (ENTER.test(o)) await c.back(); await c.quit(); };
T["9 while running"] = async (c) => { await openFolder(c, RECORD, c.setup().then(() => c.elsewhere())); await c.key("9", MENU); await wasOpened(c); await c.quit(); };
T["9 five times"] = async (c) => { await openFolder(c, RECORD); for (let i = 0; i < 5; i++) await c.key("9", MENU); await wasOpened(c); await c.quit(); };
T["9 an opener that never ends"] = async (c) => { await openFolder(c, RECORD + "\nexec sleep 8"); await c.key("9", MENU); await wasOpened(c); await c.quit(); };
T["9 no server installed"] = async (c) => { await c.setup({ server: false }); await c.open(/\[Enter\/P\/N\] $/, opener(c, RECORD)); await c.key("n", MENU); await c.key("9", MENU); await wasOpened(c); await c.quit(); };
T["9 with damaged settings"] = async (c) => { await openFolder(c, RECORD); c.write("mc-local.json", "{"); await c.key("9", MENU); await wasOpened(c); await c.quit(); };
T["9 with a space before it"] = async (c) => { await openFolder(c, RECORD); await c.key(" 9", MENU); await wasOpened(c); await c.quit(); };
T["9 then another key works"] = async (c) => { await openFolder(c, RECORD); await c.key("9", MENU); check(/not running/i.test(await c.key("2", ENTER)), "[2] after [9]"); await c.back(); await c.quit(); };

// ---- [0] exit, and keys that are not on the menu (10, junk)
T["0 exits"] = async (c) => { await stopped(c); await c.quit(); };
T["0 leaves a running server running"] = async (c) => { await running(c); await c.quit(); check(/Running:\s+yes/.test((await c.cli("status")).all), "the server went down with the menu"); };
T["0 q and Q exit too"] = async (c) => { await stopped(c); await c.quit("q"); await c.open(); await c.quit("Q"); };
const refused = (...keys) => async (c) => { await stopped(c); for (const k of keys) { check(/Not a valid choice/.test(await c.key(k, ENTER)), `'${k}' accepted`); await c.back(); } await c.quit(); };
T["0 key 10 is not on the menu"] = refused("10", "11", "99", "00", "01");
T["0 Enter alone"] = refused("", "   ");
T["0 junk and shell characters"] = refused("-1", "1.0", "1;2", "$(id)", "%PATH%", "ñ", "🎮", "--help", "__proto__", "constructor");
T["0 letters that are not offered here"] = refused("b", "r", "m", "l", "z");
T["0 a very long line"] = refused("9".repeat(20000));
T["0 the window is closed"] = async (c) => { await stopped(c); c.menu.stdin.end(); same(await c.exited, 0, "exit"); };
T["0 all keys pasted at once"] = async (c) => { await stopped(c); c.menu.stdin.write("2\n\n4\n\nz\n\n0\n"); same(await Promise.race([c.exited, sleep(15000)]), 0, "exit"); same((c.out.match(/not running/gi) || []).length, 2, "answers"); };

// ---- the letter keys
T["P whitelist on and off"] = async (c) => { await stopped(c); const b = c.prop("white-list") === "true"; for (const want of [!b, b]) { await c.key("p", /Choose: $/); await c.key("3", ENTER); same(c.prop("white-list"), String(want), "white-list"); await c.back(); } await c.quit(); };
T["P every player action reaches the console"] = async (c) => {
  await running(c);
  for (const [k, line, arg] of [["1", "whitelist add"], ["2", "whitelist remove"], ["5", "deop"], ["6", "ban"], ["7", "pardon"], ["8", "ban-ip", "10.0.0.9"], ["9", "pardon-ip", "10.0.0.9"]]) {
    await c.key("p", /Choose: $/); await c.key(k, /(Player name|IP address).*: $/); await c.key(arg || "Steve", ENTER);
    await c.until(() => c.console.join("\n"), new RegExp(`^${line} ${arg || "Steve"}$`, "m"), 5000); await c.back();
  }
  await c.quit();
};
T["P a bad operator level"] = async (c) => {
  await running(c);
  for (const lvl of ["9", "abc", "0", "-1"]) { await c.key("p", /Choose: $/); await c.key("4", /Player name: $/); await c.key("Steve", /Operator level.*: $/); const o = await c.key(lvl, ENTER); check(!new RegExp(`ops set Steve ${lvl}`).test(o) && /1.?(-|to).?4/.test(o), `level '${lvl}' accepted:\n${o}`); await c.back(); }
  await c.quit();
};
T["P bad names"] = async (c) => { await running(c); for (const n of ["ab", "a b", "-Steve", "x; stop"]) { await c.key("p", /Choose: $/); await c.key("1", /Player name: $/); check(/is not a Minecraft player name/.test(await c.key(n, ENTER)), n); await c.back(); } await c.quit(); };
T["G every setting is saved"] = async (c) => {
  await stopped(c); await c.key("g", /Enter = back\): $/);
  for (const [k, v, prop, want] of [["1", "-My Server-", "motd"], ["2", "HARD", "difficulty", "hard"], ["3", "creative", "gamemode"], ["4", "50", "max-players"], ["5", "off", "pvp", "false"], ["6", "12", "view-distance"], ["7", "8", "simulation-distance"], ["8", "on", "hardcore", "true"], ["9", "off", "online-mode", "false"]]) {
    await c.key(k, /\[.*\]: $/); await c.key(v, /Enter = back\): $/); same(c.prop(prop), want ?? v, prop);
  }
  await c.key("", ENTER); await c.back(); await c.quit();
};
T["G bad values change nothing"] = async (c) => { await stopped(c); const b = c.read("server.properties"); await c.key("g", /Enter = back\): $/); for (const [k, v] of [["2", "brutal"], ["4", "0"], ["4", "-5"], ["6", "99"], ["5", "7"]]) { await c.key(k, /\[.*\]: $/); check(/Nothing was changed/.test(await c.key(v, /Enter = back\): $/)), v); } same(c.read("server.properties"), b, "server.properties"); await c.key("", ENTER); await c.back(); await c.quit(); };
T["G an icon path starting with a dash"] = async (c) => { await stopped(c); await c.key("g", /Enter = back\): $/); await c.key("n", /PNG .*: $/); check(/Error/.test(await c.key("-icon.png", /Enter = back\): $/)), "no error"); await c.key("", ENTER); await c.back(); await c.quit(); };
T["W a world with a negative seed"] = async (c) => {
  await stopped(c); await c.key("w", /Enter = back\): $/); await c.key("1", /New world name.*: $/); await c.key("sky", /Seed .*: $/); await c.key("-4172144997902289642", /Type .*: $/); await c.key("", /Enter = back\): $/);
  same([c.prop("level-name"), c.prop("level-seed")], ["sky", "-4172144997902289642"], "world"); await c.key("", ENTER); await c.back(); await c.quit();
};
T["W names starting with a dash"] = async (c) => {
  await stopped(c); await c.key("w", /Enter = back\): $/);
  await c.key("1", /New world name.*: $/); await c.key("-x", /Seed .*: $/); await c.key("", /Type .*: $/); check(/Error/.test(await c.key("", /Enter = back\): $/)), "new");
  await c.key("2", /World to play.*: $/); check(/Error/.test(await c.key("-x", /Enter = back\): $/)), "use");
  await c.key("3", /World to rename.*: $/); await c.key("world", /New name: $/); check(/Error/.test(await c.key("-x", /Enter = back\): $/)), "rename");
  await c.key("5", /to import.*: $/); await c.key("-x.zip", /Name for it.*: $/); check(/Error/.test(await c.key("", /Enter = back\): $/)), "import");
  await c.key("", ENTER); await c.back(); await c.quit();
};
T["W delete needs the name twice"] = async (c) => { await stopped(c); await c.key("w", /Enter = back\): $/); await c.key("4", /World to delete.*: $/); await c.key("world", /Type 'world'.*: $/); check(/Not deleted/.test(await c.key("y", /Enter = back\): $/)), "deleted"); check(c.has("world/level.dat"), "gone"); await c.key("", ENTER); await c.back(); await c.quit(); };
T["U to the newest, and answered no"] = async (c) => { await stopped(c); await c.key("u", /\[Y\/n\] $/); await c.key("n", ENTER); installed(c, "paper", "1.21.1"); await c.back(); await c.key("u", /\[Y\/n\] $/); await c.key("", ENTER); installed(c, "paper", "26.3"); same(c.backups().length, 1, "backup first"); await c.back(); await c.quit(); };
T["X plugin off, on, removed"] = async (c) => {
  await c.setup(); mkdirSync(join(c.dir, "plugins")); c.write("plugins/-Odd.jar", "PK"); await c.open();
  for (const [act, there] of [["1", false], ["1", true]]) { await c.key("x", /back\): $/); await c.key("1", /Choose: $/); await c.key(act, ENTER); same(c.has("plugins/-Odd.jar"), there, "on"); await c.back(); }
  await c.key("x", /back\): $/); await c.key("1", /Choose: $/); await c.key("2", /\[y\/N\] $/); await c.key("y", ENTER); check(!c.has("plugins/-Odd.jar"), "still there"); await c.back();
  const o = await c.key("x", /back\): $/); check(!/No mods yet/.test(o), "the plugins screen talks about mods"); await c.key("", MENU); await c.quit();
};

// ---------------------------------------------------------------- runner
const names = Object.keys(T).filter((n) => (/^\w$/.test(ONLY) ? n.startsWith(ONLY + " ") : n.includes(ONLY)));
if (!names.length) { console.error(`No case matches '${ONLY}'.`); process.exit(2); }
const failed = [];
let next = 0;
const t0 = Date.now();
async function worker() {
  while (next < names.length) {
    const name = names[next++];
    const c = new Case(name);
    let error = null;
    try {
      await T[name](c);
      const bad = NEVER.exec(c.log.replace(/«.*⏎»\n/g, ""));
      if (bad) throw new Error(`a player must never see: ${bad[0].trim()}`);
    } catch (err) { error = err; }
    await c.close().catch(() => {});
    writeFileSync(join(LOGS, name.replace(/[^\w-]+/g, "_") + ".txt"), `${name}\n${error ? "FAIL: " + error.message : "ok"}\n${"-".repeat(60)}\n${c.log}\n`);
    if (error) failed.push([name, error]);
    console.log(`${error ? "FAIL" : "ok  "} [${name[0]}]${name.slice(1)}`);
  }
}
await Promise.all(Array.from({ length: Math.max(1, Number(AT_ONCE)) }, worker));
for (const [name, err] of failed) console.log(`\nFAIL ${name}\n     ${err.message.slice(0, 900).replace(/\n/g, "\n     ")}`);
console.log(`\n${names.length - failed.length}/${names.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s. Input and output of each: ${LOGS}`);
if (!process.env.MENU100_LOGS && !failed.length) console.log("(set MENU100_LOGS=<folder> to choose where)");
process.exit(failed.length ? 1 : 0);
