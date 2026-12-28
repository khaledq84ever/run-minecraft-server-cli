// Live checks against the real download services and a real server boot.
// Off by default; CI turns them on (push, PR and nightly) so upstream API
// changes — like Paper shutting down its v2 API — are caught within a day.
//   RUN_NETWORK_TESTS=1 node --test tests/network.test.mjs
//   RUN_BOOT_TEST=1 MC_BOOT_VERSION=1.21.1 node --test tests/network.test.mjs   (needs Java 21)
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, existsSync, readdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = fileURLToPath(new URL("../mc-local.mjs", import.meta.url));
const NET = process.env.RUN_NETWORK_TESTS === "1";
const BOOT = process.env.RUN_BOOT_TEST === "1";
const VERSION = process.env.MC_TEST_VERSION || "1.21.1";

const run = (args, opts = {}) => new Promise((ok) => execFile(process.execPath, [CLI, ...args], { timeout: 600000, ...opts },
  (e, out, err) => ok({ code: e ? e.code : 0, out, err })));

for (const type of ["paper", "vanilla", "fabric", "purpur", "forge", "neoforge"]) {
  test(`${type} ${VERSION}: download URL resolves and is reachable`, { skip: !NET && "set RUN_NETWORK_TESTS=1" }, async () => {
    const r = await run(["install", type, VERSION, "--print-url"]);
    assert.equal(r.code, 0, r.err);
    const url = r.out.trim();
    assert.match(url, /^https:\/\//);
    let res;
    for (let attempt = 1; ; attempt++) { // the CI network blips; one bad fetch should not fail the night
      try { res = await fetch(url, { headers: { "User-Agent": "run-minecraft-server-cli-ci" } }); break; }
      catch (err) { if (attempt === 3) throw err; await new Promise((r) => setTimeout(r, 2000 * attempt)); }
    }
    assert.equal(res.status, 200, `${url} → ${res.status}`);
    await res.body.cancel();
  });
}

for (const type of ["paper", "vanilla", "fabric", "purpur", "forge", "neoforge"]) {
  test(`${type} latest: resolves to a concrete stable version`, { skip: !NET && "set RUN_NETWORK_TESTS=1" }, async () => {
    const r = await run(["install", type, "latest", "--print-url"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out.trim(), /^https:\/\//);
    assert.doesNotMatch(r.out, /\/latest\/|-rc|-pre/i, "no unresolved or pre-release version in the URL");
  });
}

test("unknown paper version fails with an HTTP error, not a crash", { skip: !NET && "set RUN_NETWORK_TESTS=1" }, async () => {
  const r = await run(["install", "paper", "0.0.1", "--print-url"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /HTTP 404.*is 0\.0\.1 a valid paper version\?/);
});

test("install again is skipped when server.jar already matches the published checksum", { skip: !NET && "set RUN_NETWORK_TESTS=1", timeout: 600000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcskip-"));
  assert.equal((await run(["install", "paper", VERSION, "--dir", dir])).code, 0);
  const again = await run(["install", "paper", VERSION, "--dir", dir]);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /already installed and up to date \(sha256 matches\)/);
  const forced = await run(["install", "paper", VERSION, "--dir", dir, "--force"]);
  assert.match(forced.out, /Downloaded [\d.]+ MB/);
});

test("purpur install pins a build and verifies its md5", { skip: !NET && "set RUN_NETWORK_TESTS=1", timeout: 600000 }, async () => {
  const url = (await run(["install", "purpur", VERSION, "--print-url"])).out.trim();
  assert.match(url, /\/purpur\/[^/]+\/\d+\/download$/, "a numbered build, not 'latest'");
  const dir = mkdtempSync(join(tmpdir(), "mcpurpur-"));
  const r = await run(["install", "purpur", VERSION, "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(join(dir, "server.jar")));
});

test("start fetches the Java the server needs by itself when none is set up", { skip: !BOOT && "set RUN_BOOT_TEST=1", timeout: 900000 }, async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "mcautojava-")), "srv");
  assert.equal((await run(["init", dir, "--port", "25612", "--ram", "1024", "--accept-eula"])).code, 0); // java: plain "java" (PATH)
  const inst = await run(["install", "paper", "latest", "--dir", dir]); // the newest needs Java 25
  assert.equal(inst.code, 0, inst.err);
  let out = "";
  const server = spawn(process.execPath, [CLI, "start", dir], { stdio: ["pipe", "pipe", "pipe"] });
  server.stdout.on("data", (d) => (out += d));
  server.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => server.on("exit", ok));
  const end = Date.now() + 800000;
  while (!/Done \(/.test(out)) {
    if (Date.now() > end || server.exitCode !== null) assert.fail("did not boot:\n" + out.slice(-3000));
    await new Promise((r) => setTimeout(r, 1000));
  }
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  if (/getting it automatically/.test(out)) assert.match(cfg.java, /^java\/jre-25\//, "saved for next time");
  assert.equal((await run(["stop", dir])).code, 0);
  assert.equal(await exited, 0);
});

test("menu first run: Enter installs the newest official server and the Java it needs", { skip: !NET && "set RUN_NETWORK_TESTS=1", timeout: 900000 }, async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "mcfirst-")), "server");
  const menu = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1" } });
  let out = "";
  menu.stdout.on("data", (d) => (out += d));
  menu.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => menu.on("exit", ok));
  const until = async (re, ms) => { const end = Date.now() + ms; while (!re.test(out)) { if (Date.now() > end) assert.fail(`no ${re}:\n${out.slice(-2000)}`); await new Promise((r) => setTimeout(r, 300)); } };
  await until(/Set up the newest/, 30000);
  menu.stdin.write("\n"); // Enter = yes: the official server.jar
  await until(/Let friends anywhere join/, 840000);
  menu.stdin.write("n\n\n"); // no tunnel here: this test is about the install; Enter keeps the server name
  await until(/Press Enter/, 30000);
  menu.stdin.write("\n0\n");
  assert.equal(await exited, 0, out.slice(-2000));
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.equal(cfg.type, "vanilla", "Enter installs the official Minecraft server");
  assert.match(cfg.version, /^\d+\.\d+/, "resolved to a concrete version");
  assert.ok(existsSync(join(dir, "server.jar")));
  assert.match(cfg.java, /^java\//, "a private Java was installed for it (the runner's Java 21 is too old for 26.x)");
  assert.doesNotMatch(out, /Download Java \d+ into this folder now/, "Java is installed without asking");
  assert.match(out, /Installing Java 25 for this server automatically/);
});

test("real server: install paper, boot, console command, stop, backup", { skip: !BOOT && "set RUN_BOOT_TEST=1", timeout: 900000 }, async () => {
  const version = process.env.MC_BOOT_VERSION || VERSION;
  const dir = join(mkdtempSync(join(tmpdir(), "mcboot-")), "srv");
  assert.equal((await run(["init", dir, "--port", "25611", "--ram", "1024", "--accept-eula"])).code, 0);
  const inst = await run(["install", "paper", version, "--dir", dir]);
  assert.equal(inst.code, 0, inst.err);
  assert.ok(existsSync(join(dir, "server.jar")));

  let out = "";
  const server = spawn(process.execPath, [CLI, "start", dir], { stdio: ["pipe", "pipe", "pipe"] });
  server.stdout.on("data", (d) => (out += d));
  server.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => server.on("exit", ok));
  const deadline = Date.now() + 600000;
  while (!/Done \(/.test(out)) {
    if (Date.now() > deadline || server.exitCode !== null) assert.fail("server did not finish booting:\n" + out.slice(-3000));
    await new Promise((r) => setTimeout(r, 1000));
  }

  const cmd = await run(["command", "say", "ci-remote-command", "--dir", dir]); // from another terminal
  assert.equal(cmd.code, 0, cmd.err);
  const hot = await run(["backup", dir]); // while running: flushes first
  assert.equal(hot.code, 0, hot.err);
  assert.match(hot.out, /Saved the world/);

  server.stdin.write("say ci-console-check\n");
  const sayDeadline = Date.now() + 30000;
  while (!/ci-console-check/.test(out) && Date.now() < sayDeadline) await new Promise((r) => setTimeout(r, 500));
  assert.match(out, /ci-console-check/, "console input reached the server");
  assert.match(out, /ci-remote-command/, "mc-local command reached the server");

  const stop = await run(["stop", dir]);
  assert.equal(stop.code, 0, stop.err);
  assert.equal(await exited, 0, "start exits 0 after stop:\n" + out.slice(-2000));

  const backup = await run(["backup", dir]);
  assert.equal(backup.code, 0, backup.err);
  assert.ok(readdirSync(dir).some((f) => f.startsWith("backup-")));
});

test("java: downloads a private Java for this OS/CPU and it runs", { skip: process.env.RUN_JAVA_DOWNLOAD_TEST !== "1" && "set RUN_JAVA_DOWNLOAD_TEST=1", timeout: 600000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcjava-"));
  const r = await run(["java", "21", "--dir", dir]);
  assert.equal(r.code, 0, r.err);
  const { java } = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  assert.match(java, /^java\//, "saved relative to the server folder");
  const v = await new Promise((ok) => execFile(join(dir, java), ["-version"], (e, out, err) => ok(err + out)));
  assert.match(v, /version "21/);
  const again = await run(["java", "21", "--dir", dir]);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /already installed and up to date/, "the same release is not downloaded twice");
});

// Runs with the Java download on Linux, Windows and macOS: every pinned tunnel asset and checksum is
// exercised on its own OS. The server is a stand-in (no Minecraft needed to open a tunnel).
test("share: downloads the pinned tunnel program for this OS/CPU and it runs", { skip: process.env.RUN_JAVA_DOWNLOAD_TEST !== "1" && "set RUN_JAVA_DOWNLOAD_TEST=1", timeout: 300000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcshare-"));
  const js = join(dir, "fake-java.cjs");
  writeFileSync(js, `
if (process.argv.includes("-version")) { console.error('openjdk version "25.0.1" 2026-10-20'); process.exit(0); }
console.log('[Server] Done (0.1s)! For help, type "help"');
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  if (l === "save-all flush") console.log("[Server] Saved the game");
  if (l === "stop") process.exit(0);
});
`);
  const WIN = process.platform === "win32";
  const java = join(dir, WIN ? "fake-java.cmd" : "fake-java");
  writeFileSync(java, WIN ? `@"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
  if (!WIN) chmodSync(java, 0o755);
  const init = await run(["init", dir, "--java", java, "--port", "25612", "--ram", "768", "--share", "on", "--accept-eula"]);
  assert.equal(init.code, 0, init.err);
  writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8")), version: "26.3" }));
  writeFileSync(join(dir, "server.jar"), "x");

  let out = "";
  const server = spawn(process.execPath, [CLI, "start", dir], { stdio: ["pipe", "pipe", "pipe"] });
  server.stdout.on("data", (d) => (out += d));
  server.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => server.on("exit", ok));
  try {
    // An address means all of it worked. "Tunnel closed" still proves the download, checksum and unpack
    // (the program ran) on a night when bore.pub itself is unreachable; "Sharing is off" is a real failure.
    const deadline = Date.now() + 240000;
    while (!/Friends anywhere can join|Tunnel closed|Sharing is off/.test(out)) {
      if (Date.now() > deadline || server.exitCode !== null) assert.fail("no tunnel result:\n" + out.slice(-3000));
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.doesNotMatch(out, /Sharing is off/, out.slice(-3000));
    assert.ok(existsSync(join(dir, "tools", WIN ? "bore.exe" : "bore")), "the tunnel program is in tools/");
    assert.deepEqual(readdirSync(join(dir, "tools")).filter((f) => f.startsWith(".bore-") || /\.(zip|gz|part)$/.test(f)), [], "nothing left over from the download");
    if (/Friends anywhere can join/.test(out)) assert.match((await run(["status", dir])).out, /Internet:\s+(bore\.pub:\d+|[a-z0-9-]+\.[a-z0-9.-]*pinggy[a-z0-9.-]*:\d+)/); // bore.pub, or the Pinggy fallback when bore.pub is down
  } finally {
    await run(["stop", dir]);
    if (server.exitCode === null) setTimeout(() => server.kill(), 20000).unref();
  }
  assert.equal(await exited, 0, out.slice(-2000));
  assert.equal(existsSync(join(dir, ".mc-local.share")), false, "address forgotten when the server stops");
});

// v1.20.0: the official second sources mc-local falls back to must keep serving the same files as the first ones.
const live = async (url) => {
  for (let attempt = 1; ; attempt++) {
    try { return await fetch(url, { headers: { "User-Agent": "run-minecraft-server-cli-ci" } }); }
    catch (err) { if (attempt === 3) throw err; await new Promise((r) => setTimeout(r, 2000 * attempt)); }
  }
};

test("Mojang's second hosts: launchermeta serves the same manifest and version file, launcher.mojang.com the same jar", { skip: !NET && "set RUN_NETWORK_TESTS=1" }, async () => {
  const [a, b] = await Promise.all(["piston-meta", "launchermeta"].map(async (h) => (await live(`https://${h}.mojang.com/mc/game/version_manifest_v2.json`)).json()));
  assert.equal(b.latest.release, a.latest.release);
  const ver = a.versions.find((v) => v.id === a.latest.release);
  const viaOther = await live(ver.url.replace("piston-meta.mojang.com", "launchermeta.mojang.com"));
  assert.equal(viaOther.status, 200);
  const pkg = await viaOther.json();
  assert.match(pkg.downloads.server.url, /^https:\/\/piston-data\.mojang\.com\/v1\/objects\/[0-9a-f]{40}\/server\.jar$/);
  const jar = await live(`https://launcher.mojang.com/v1/objects/${pkg.downloads.server.sha1}/server.jar`);
  assert.equal(jar.status, 200);
  await jar.body.cancel();
});

test("Adoptium's GitHub releases: the newest JRE for linux x64 has the same sha256 as Adoptium's API", { skip: !NET && "set RUN_NETWORK_TESTS=1" }, async () => {
  const api = await (await live("https://api.adoptium.net/v3/assets/feature_releases/25/ga?os=linux&architecture=x64&image_type=jre&jvm_impl=hotspot&vendor=eclipse&page_size=1&sort_order=DESC")).json();
  const res = await live("https://api.github.com/repos/adoptium/temurin25-binaries/releases/latest");
  if (res.status === 403) return; // GitHub's 60-an-hour limit for shared CI addresses: not a change on Adoptium's side
  const rel = await res.json();
  const asset = rel.assets.find((x) => /^OpenJDK25U-jre_x64_linux_hotspot_.*\.tar\.gz$/.test(x.name));
  assert.ok(asset, "no linux x64 JRE .tar.gz in the newest temurin25 release");
  const sum = (await (await live(`${asset.browser_download_url}.sha256.txt`)).text()).trim().split(/\s/)[0];
  assert.equal(rel.tag_name, api[0].release_name, "GitHub's newest release is the one the API names");
  assert.equal(sum, api[0].binaries[0].package.checksum);
});
