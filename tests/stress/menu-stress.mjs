// Drives the real `mc-local menu` through every path N times and reports pass/fail per path —
// every menu command: [1] start [2] stop [3] restart [4] command [5] install [6] backup/restore [7] settings
// [8] java [9] open folder [0] exit, plus junk input and a closed input.
//   npm run stress                       # REAL server, every path x100 (hours: each real boot takes ~20-60 s)
//   node tests/stress/menu-stress.mjs real 10 settings,backup_restore
//   node tests/stress/menu-stress.mjs fake 100   # fake Java: quick check of the menu logic only
// Real mode sets a server up the way a player would — `mc-local install paper <MC_STRESS_VERSION|1.21.1>` and
// `mc-local java` into the folder (real downloads, once) — or reuses REAL_DIR=<folder> from an earlier run.
// Windows: the menu is opened through Minecraft-Server.bat (cmd.exe), exactly like a double-click. Fake mode is
// Unix only (its stand-in Java is a shell script). CI: Actions → "real menu stress" → Run workflow.
import { spawn, execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, chmodSync, rmSync, copyFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../../mc-local.mjs", import.meta.url));
const BAT = fileURLToPath(new URL("../../Minecraft-Server.bat", import.meta.url));
const IS_WIN = process.platform === "win32";
const [MODE = "real", N = "100", ONLY] = process.argv.slice(2);
const BOOT_MS = MODE === "real" ? 180_000 : 15_000;

const run = (args) => new Promise((ok) => execFile(process.execPath, [CLI, ...args], { timeout: 180_000 }, (e, out, err) => ok({ code: e ? e.code ?? 1 : 0, out, err })));
const freePort = () => new Promise((ok) => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const waitFor = (get, re, ms) => new Promise((ok, fail) => {
  const end = Date.now() + ms;
  const poll = () => (re.test(get()) ? ok() : Date.now() > end ? fail(new Error(`timeout waiting for ${re}; tail:\n${get().slice(-800)}`)) : setTimeout(poll, 50));
  poll();
});

function fakeJava(dir) {
  const js = join(dir, "fake-java.cjs");
  writeFileSync(js, `
if (process.argv.includes("-version")) { console.error('openjdk version "25.0.1"'); process.exit(0); }
console.log("[Server] Done (0.1s)! For help, type \\"help\\"");
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  console.log("got: " + l);
  if (l === "save-all flush") console.log("[Server] Saved the game");
  if (l === "stop") { console.log("[Server] Saving worlds"); process.exit(0); }
});`);
  const sh = join(dir, "fake-java");
  writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
  chmodSync(sh, 0o755);
  return sh;
}

async function newServer() {
  if (MODE === "real") return realServer();
  const dir = join(mkdtempSync(join(tmpdir(), "menustress-")), "server");
  mkdirSync(dir, { recursive: true });
  const port = await freePort();
  const java = fakeJava(dir);
  await run(["init", dir, "--java", java, "--port", String(port), "--ram", "768", "--accept-eula"]);
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...cfg, type: "paper", version: "1.21.1" }));
  writeFileSync(join(dir, "server.jar"), "x");
  mkdirSync(join(dir, "world"), { recursive: true });
  writeFileSync(join(dir, "world", "level.dat"), "lvl");
  return { dir, port };
}

/** A real server folder, set up with the project's own commands (install + java), or REAL_DIR reused. */
async function realServer() {
  let dir = process.env.REAL_DIR;
  if (!dir || !existsSync(join(dir, "server.jar"))) {
    if (!dir) { // laid out like the download: Minecraft-Server.bat + mc-local.mjs, the server in ./server
      const base = mkdtempSync(join(tmpdir(), "menustress-real-"));
      copyFileSync(BAT, join(base, "Minecraft-Server.bat"));
      copyFileSync(CLI, join(base, "mc-local.mjs"));
      dir = join(base, "server");
    }
    const step = async (args) => {
      console.log("  setup: mc-local " + args.join(" "));
      const r = await run(args);
      if (r.code !== 0) { console.error(r.out + r.err); process.exit(1); }
    };
    await step(["init", dir, "--port", String(await freePort()), "--ram", "1024", "--accept-eula"]);
    await step(["install", "paper", process.env.MC_STRESS_VERSION || "1.21.1", "--dir", dir]);
    await step(["java", "--dir", dir]); // the Java this version needs, inside the folder
    console.log(`  (reuse it next time: REAL_DIR=${dir})`);
  }
  const { port } = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  return { dir, port };
}

/** Starts the menu; returns helpers. */
function openMenu(dir) {
  const bat = join(dirname(dir), "Minecraft-Server.bat");
  const viaBat = IS_WIN && basename(dir) === "server" && existsSync(bat); // what a double-click runs
  const p = viaBat
    ? spawn("cmd.exe", ["/d", "/c", bat], { cwd: dirname(dir), stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1" } })
    : spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1" } });
  const m = { out: "", p };
  p.stdout.on("data", (d) => (m.out += d));
  p.stderr.on("data", (d) => (m.out += d));
  m.exited = new Promise((ok) => p.on("exit", (c) => ok(c)));
  m.send = (s) => p.stdin.write(s + "\n");
  m.mark = () => m.out.length;
  m.since = (i) => () => m.out.slice(i);
  m.prompt = async (i) => waitFor(m.since(i), /Choose 0-9: $/, BOOT_MS);
  return m;
}
const menuTail = (m) => m.out.slice(-1500);

// ---------------------------------------------------------------- paths
const PATHS = {
  // [1] start in this window, console command, 'stop' back to the menu, exit
  async start_console_stop(ctx) {
    const m = openMenu(ctx.dir);
    await m.prompt(0);
    let i = m.mark(); m.send("1");
    await waitFor(m.since(i), /Done \(/, BOOT_MS);
    m.send("say stress-console");
    await waitFor(m.since(i), /stress-console/, 30_000);
    m.send("stop");
    await waitFor(m.since(i), /Server stopped\./, 120_000);
    await waitFor(m.since(i), /Press Enter/, 10_000);
    i = m.mark(); m.send("");
    await m.prompt(i);
    if (/stopped before it finished|unexpectedly/.test(m.out)) throw new Error("bad stop report:\n" + menuTail(m));
    m.send("0");
    if ((await m.exited) !== 0) throw new Error("menu exit code");
  },
  // server running elsewhere: [4] command, [6] hot backup, [2] stop — all through the menu
  async running_command_backup_stop(ctx) {
    const srv = spawn(process.execPath, [CLI, "start", ctx.dir], { stdio: ["pipe", "pipe", "pipe"] });
    let sout = ""; srv.stdout.on("data", (d) => (sout += d)); srv.stderr.on("data", (d) => (sout += d));
    const srvExit = new Promise((ok) => srv.on("exit", ok));
    await waitFor(() => sout, /Done \(/, BOOT_MS);
    await waitFor(() => (existsSync(join(ctx.dir, ".mc-local.ctl")) ? "y" : ""), /y/, 10_000);
    const before = readdirSync(ctx.dir).filter((f) => f.startsWith("backup-")).length;
    const m = openMenu(ctx.dir);
    await m.prompt(0);
    if (!/RUNNING/.test(m.out)) throw new Error("menu doesn't show RUNNING");
    let i = m.mark(); m.send("4");
    await waitFor(m.since(i), /Command \(/, 10_000);
    m.send("say stress-remote");
    await waitFor(m.since(i), /Press Enter/, 30_000);
    await waitFor(() => sout, /stress-remote/, 30_000);
    i = m.mark(); m.send(""); await m.prompt(i);
    i = m.mark(); m.send("6");
    await waitFor(m.since(i), /Choose \[1\]/, 10_000);
    m.send("1");
    await waitFor(m.since(i), /Backup saved/, 120_000);
    await waitFor(m.since(i), /Press Enter/, 10_000);
    if (!/save-off[\s\S]*save-all flush[\s\S]*save-on/.test(sout) && !/Automatic saving is now enabled/.test(sout)) {
      // real Paper prints its own messages; fake echoes the commands
      if (MODE === "fake") throw new Error("autosave not resumed:\n" + sout.slice(-800));
    }
    i = m.mark(); m.send(""); await m.prompt(i);
    i = m.mark(); m.send("2");
    await waitFor(m.since(i), /Server stopped\./, 120_000);
    await waitFor(m.since(i), /Press Enter/, 10_000);
    if ((await srvExit) !== 0) throw new Error("server exit code != 0:\n" + sout.slice(-800));
    i = m.mark(); m.send(""); await m.prompt(i);
    if (/RUNNING/.test(m.since(i)())) throw new Error("still RUNNING after stop");
    m.send("0");
    if ((await m.exited) !== 0) throw new Error("menu exit code");
    const after = readdirSync(ctx.dir).filter((f) => f.startsWith("backup-")).length;
    if (after !== before + 1) throw new Error(`backups ${before} -> ${after}`);
  },
  // [3] restart a server running elsewhere: stop it, start it in this window, stop again
  async restart(ctx) {
    const srv = spawn(process.execPath, [CLI, "start", ctx.dir], { stdio: ["pipe", "pipe", "pipe"] });
    let sout = ""; srv.stdout.on("data", (d) => (sout += d));
    const srvExit = new Promise((ok) => srv.on("exit", ok));
    await waitFor(() => sout, /Done \(/, BOOT_MS);
    await waitFor(() => (existsSync(join(ctx.dir, ".mc-local.ctl")) ? "y" : ""), /y/, 10_000);
    const m = openMenu(ctx.dir);
    await m.prompt(0);
    let i = m.mark(); m.send("3");
    await waitFor(m.since(i), /Done \(/, BOOT_MS + 120_000);
    if ((await srvExit) !== 0) throw new Error("first server exit != 0");
    m.send("stop");
    await waitFor(m.since(i), /Server stopped\./, 120_000);
    await waitFor(m.since(i), /Press Enter/, 10_000);
    i = m.mark(); m.send(""); await m.prompt(i);
    m.send("0");
    if ((await m.exited) !== 0) throw new Error("menu exit code");
  },
  // [7] settings with random valid values, then invalid ones must be rejected
  async settings(ctx) {
    const saved = ["mc-local.json", "server.properties"].map((f) => [f, readFileSync(join(ctx.dir, f))]);
    try { await settingsOnce(ctx); } finally { for (const [f, data] of saved) writeFileSync(join(ctx.dir, f), data); }
  },
  async junk_open_eof(ctx) { return junkOnce(ctx); },
};

async function settingsOnce(ctx) {
  {
    const ram = 512 + 256 * Math.floor(Math.random() * 12);
    const port = 20000 + Math.floor(Math.random() * 40000);
    const every = Math.floor(Math.random() * 5);
    const keep = 1 + Math.floor(Math.random() * 9);
    const m = openMenu(ctx.dir);
    await m.prompt(0);
    let i = m.mark(); m.send("7");
    await waitFor(m.since(i), /RAM in MB/, 10_000); m.send(String(ram));
    await waitFor(m.since(i), /Port \[/, 10_000); m.send(String(port));
    await waitFor(m.since(i), /Automatic backup every/, 10_000); m.send(String(every));
    if (every > 0) { await waitFor(m.since(i), /Keep how many/, 10_000); m.send(String(keep)); }
    await waitFor(m.since(i), /Let friends anywhere join/, 10_000); m.send("");
    await waitFor(m.since(i), /after a crash\?/, 10_000); m.send("");
    await waitFor(m.since(i), /More settings/, 10_000); m.send("");
    await waitFor(m.since(i), /Press Enter/, 30_000);
    i = m.mark(); m.send(""); await m.prompt(i);
    const cfg = JSON.parse(readFileSync(join(ctx.dir, "mc-local.json"), "utf-8"));
    if (cfg.ram_mb !== ram || cfg.port !== port || cfg.backup_every_min !== every || (every > 0 && cfg.backup_keep !== keep))
      throw new Error(`config mismatch ${JSON.stringify(cfg)} vs ${ram}/${port}/${every}/${keep}`);
    if (!new RegExp(`^server-port=${port}$`, "m").test(readFileSync(join(ctx.dir, "server.properties"), "utf-8"))) throw new Error("server.properties port");
    // invalid: RAM 100, port 99999 → error, config unchanged
    i = m.mark(); m.send("7");
    await waitFor(m.since(i), /RAM in MB/, 10_000); m.send("100");
    await waitFor(m.since(i), /Port \[/, 10_000); m.send("99999");
    await waitFor(m.since(i), /Automatic backup every/, 10_000); m.send("");
    await waitFor(m.since(i), /Let friends anywhere join/, 10_000); m.send("");
    await waitFor(m.since(i), /after a crash\?/, 10_000); m.send("");
    await waitFor(m.since(i), /More settings/, 10_000); m.send("");
    await waitFor(m.since(i), /Press Enter/, 30_000);
    if (!/must be a whole number/.test(m.since(i)())) throw new Error("invalid settings not rejected:\n" + m.since(i)());
    const cfg2 = JSON.parse(readFileSync(join(ctx.dir, "mc-local.json"), "utf-8"));
    if (cfg2.ram_mb !== ram || cfg2.port !== port) throw new Error("invalid settings changed config");
    i = m.mark(); m.send(""); await m.prompt(i);
    m.send("0");
    if ((await m.exited) !== 0) throw new Error("menu exit code");
  }
}

const MORE_PATHS = {
  // [6] backup while stopped, damage the world, [6] restore the newest, verify
  async backup_restore(ctx) {
    const m = openMenu(ctx.dir);
    const token = "lvl-" + Math.random().toString(36).slice(2);
    writeFileSync(join(ctx.dir, "world", "stress-token.txt"), token);
    await m.prompt(0);
    let i = m.mark(); m.send("6");
    await waitFor(m.since(i), /Choose \[1\]/, 10_000); m.send("1");
    await waitFor(m.since(i), /Backup saved/, 60_000);
    await waitFor(m.since(i), /Press Enter/, 10_000);
    i = m.mark(); m.send(""); await m.prompt(i);
    writeFileSync(join(ctx.dir, "world", "stress-token.txt"), "griefed");
    i = m.mark(); m.send("6");
    await waitFor(m.since(i), /Choose \[1\]/, 10_000); m.send("2"); // [2] = newest backup
    await waitFor(m.since(i), /Replace the current worlds/, 10_000); m.send("y");
    await waitFor(m.since(i), /Restored world/, 60_000);
    await waitFor(m.since(i), /Press Enter/, 10_000);
    if (readFileSync(join(ctx.dir, "world", "stress-token.txt"), "utf-8") !== token) throw new Error("restore didn't bring the backup back");
    i = m.mark(); m.send(""); await m.prompt(i);
    m.send("0");
    if ((await m.exited) !== 0) throw new Error("menu exit code");
    for (const f of readdirSync(ctx.dir)) if (f.includes(".before-restore-")) rmSync(join(ctx.dir, f), { recursive: true, force: true });
  },
};

const MORE_PATHS2 = {
  /** Every menu key, once, in one menu: each must open its own screen and come back cleanly. This is the
   *  "does every number do what the menu says" walk — real keystrokes in, real screens out. */
  async every_key_screen(ctx) {
    const m = openMenu(ctx.dir);
    await m.prompt(0);
    // key → the words its screen must print, and how to leave it WITHOUT changing anything. The leave answer is
    // explicit per screen: Enter is "no" on [U] only after a Y/n prompt, and on [U] Enter would mean YES.
    const screens = [
      ["4", /Command \(e\.g\.|Server is not running/, "send a command", [""]],
      ["7", /RAM in MB/, "settings", ["", "", "", "", "", "", "", ""]],
      ["P", /Whitelist :/, "players", [""]],
      ["G", /GAME SETTINGS/, "game settings", [""]],
      ["W", /WORLDS/, "worlds", [""]],
      ["U", /to the newest|already the newest|No server installed/, "update", ["n"]], // n = do not update
    ];
    for (const [key, re, what, leave] of screens) {
      const i = m.mark();
      m.send(key);
      await waitFor(m.since(i), re, 60_000);
      // Walk back out: while the menu prompt has not returned, answer "Press Enter" pauses with Enter and any other
      // question with the screen's own safe answer. One keystroke at a time, re-checking the output each time, so an
      // extra Enter can never leak into the main menu as an invalid choice.
      for (let k = 0; k < 20; k++) {
        if (/Choose 0-9/.test(m.since(i)())) break;
        if (/Press Enter/.test(m.since(i)())) { m.send(""); } else { m.send(leave[k % leave.length]); }
        await new Promise((r) => setTimeout(r, 400));
      }
      if (!/Choose 0-9/.test(m.since(i)())) throw new Error(`${what} (${key}) did not come back to the menu:\n` + m.since(i)().slice(-600));
      // Nothing may have been changed by looking at a screen.
      if (/Backup saved|Installed |Updated |Restored |Removed /.test(m.since(i)())) {
        throw new Error(`${what} (${key}) changed something just by being opened:\n` + m.since(i)().slice(-400));
      }
    }
    // [L] is gone (English only): pressing it must be refused as an invalid choice, and the menu must stay English.
    let i = m.mark();
    m.send("l");
    await waitFor(m.since(i), /Not a valid choice/, 10_000);
    if (/[\u0600-\u06FF]/.test(m.since(i)())) throw new Error("the menu still shows Arabic text");
    if (/Press Enter/.test(m.since(i)())) { const k = m.mark(); m.send(""); await m.prompt(k); }
    // [8] (get Java) has its own path (install_java): it can download, which is not what this walk is about.
    m.send("0");
    if ((await m.exited) !== 0) throw new Error("menu exit code");
  },
};
Object.assign(PATHS, MORE_PATHS2);

// junk input, [9] open folder (headless: must not crash), then EOF closes the menu cleanly
async function junkOnce(ctx) {
  {
    const m = openMenu(ctx.dir);
    await m.prompt(0);
    // Note: "x" is NOT junk any more — it opens [X] Plugins on a Paper server (since v1.36.0). "z" is unused.
    const junk = ["", "z", "99", "-1", "\" & echo pwned", "1; rm -rf /", "%PATH%", "ñ", " 5 "];
    for (const j of junk) {
      const i = m.mark(); m.send(j);
      await waitFor(m.since(i), /Not a valid choice|Press Enter|Choose 0-9|Server type|Already running|Folder:|Mod number/, 10_000);
      if (/Server type/.test(m.since(i)())) { m.send("9"); await waitFor(m.since(i), /Not a valid choice/, 10_000); } // " 5 " → install menu; bail out
      // " 5 " can also reach the mods/plugins screen on a modded/Paper server: Enter leaves it.
      if (/Mod number/.test(m.since(i)())) { m.send(""); await waitFor(m.since(i), /Press Enter/, 10_000); }
      if (/Press Enter/.test(m.since(i)())) { const k = m.mark(); m.send(""); await m.prompt(k); }
    }
    m.send("9");
    await new Promise((r) => setTimeout(r, 300));
    m.p.stdin.end();
    if ((await m.exited) !== 0) throw new Error("menu exit code on EOF:\n" + menuTail(m));
    if (existsSync(join(ctx.dir, "pwned"))) throw new Error("junk input ran a command");
  }
}
Object.assign(PATHS, MORE_PATHS);

// [5] install (cycling paper/vanilla/purpur/fabric) + [8] java, in a folder of its own so the server under test keeps
// its jar. Real downloads the first time per type; after that install/java verify checksums and skip what's current.
const MENU_TYPES = ["paper", "vanilla", "fabric", "purpur"]; // the order mc-local's menu lists them
let installRound = 0;
let installDir = null;
PATHS.install_java = async () => {
  if (MODE !== "real") return; // needs the network
  if (!installDir) {
    const base = mkdtempSync(join(tmpdir(), "menustress-install-"));
    if (IS_WIN) { copyFileSync(BAT, join(base, "Minecraft-Server.bat")); copyFileSync(CLI, join(base, "mc-local.mjs")); }
    installDir = join(base, "server");
  }
  const types = ["paper", "vanilla", "purpur", "fabric"];
  const type = types[installRound++ % types.length];
  const version = process.env.MC_STRESS_VERSION || "1.21.1";
  const m = openMenu(installDir);
  await waitFor(m.since(0), /Choose 0-9: $|Set up the newest/, 20_000);
  if (/Set up the newest/.test(m.out)) { const k = m.mark(); m.send("n"); await m.prompt(k); }
  let i = m.mark(); m.send("5");
  await waitFor(m.since(i), /Server type \[1\]/, 10_000); m.send(String(MENU_TYPES.indexOf(type) + 1));
  await waitFor(m.since(i), /Minecraft version/, 10_000); m.send(version);
  await waitFor(m.since(i), /Downloaded [\d.]+ MB|already installed and up to date|Error/, 300_000);
  if (/Error/.test(m.since(i)())) throw new Error(m.since(i)());
  await waitFor(m.since(i), /Download Java \d+ into this folder now|Press Enter/, 60_000);
  if (/Download Java/.test(m.since(i)())) { m.send("y"); await waitFor(m.since(i), /Java \d+ (ready|.*already installed)|Error/, 600_000); }
  await waitFor(m.since(i), /Press Enter/, 60_000);
  i = m.mark(); m.send(""); await m.prompt(i);
  const cfg = JSON.parse(readFileSync(join(installDir, "mc-local.json"), "utf-8"));
  if (cfg.type !== type || cfg.version !== version) throw new Error(`config after install: ${cfg.type} ${cfg.version}, wanted ${type} ${version}`);
  if (!/✓/.test(m.since(i)())) throw new Error("menu does not show Java ✓:\n" + m.since(i)().slice(0, 600));
  i = m.mark(); m.send("8");
  await waitFor(m.since(i), /Java version \[\d+\]/, 10_000); m.send("");
  await waitFor(m.since(i), /Java \d+ (ready|.*already installed)|Error/, 600_000);
  if (/Error/.test(m.since(i)())) throw new Error(m.since(i)());
  await waitFor(m.since(i), /Press Enter/, 30_000);
  i = m.mark(); m.send(""); await m.prompt(i);
  m.send("0");
  if ((await m.exited) !== 0) throw new Error("menu exit code");
};

// ---------------------------------------------------------------- runner
const names = ONLY ? ONLY.split(",") : Object.keys(PATHS);
const n = Number(N);
const results = {};
if (MODE === "fake" && IS_WIN) { console.error("fake mode is Unix only; use real"); process.exit(2); }
const ctx = names.every((x) => x === "install_java") ? {} : await newServer(); // install_java uses its own folder
console.log(`mode=${MODE} n=${n} os=${process.platform} dir=${ctx.dir}`);
for (const name of names) {
  results[name] = { pass: 0, fail: 0, ms: 0, errors: [] };
  for (let k = 1; k <= n; k++) {
    const t = Date.now();
    try {
      await PATHS[name](ctx);
      results[name].pass++;
    } catch (err) {
      results[name].fail++;
      if (results[name].errors.length < 3) results[name].errors.push(`#${k}: ${err.message.slice(0, 1200)}`);
      // reset state so one failure doesn't cascade
      await run(["stop", ctx.dir, "--force"]);
    }
    results[name].ms += Date.now() - t;
    if (k % 10 === 0) console.log(`  ${name}: ${k}/${n}  pass=${results[name].pass} fail=${results[name].fail}`);
  }
}
console.log("\nRESULTS");
for (const [name, r] of Object.entries(results)) {
  console.log(`${r.fail ? "FAIL" : "ok  "} ${name.padEnd(30)} ${r.pass}/${r.pass + r.fail}  avg ${(r.ms / (r.pass + r.fail) / 1000).toFixed(2)}s`);
  for (const e of r.errors) console.log("     " + e.replace(/\n/g, "\n     "));
}
process.exit(Object.values(results).some((r) => r.fail) ? 1 : 0);
