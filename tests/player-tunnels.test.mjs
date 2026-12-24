#!/usr/bin/env node
// Test for scripts/player-tunnels.mjs with a stand-in ssh (no network):
// each player join in the server log opens its own tunnel with a distinct
// address; leaving closes it; a second join gets a fresh address.
//
//   node tests/player-tunnels.test.mjs

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, rmSync, chmodSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../scripts/player-tunnels.mjs", import.meta.url));
if (process.platform === "win32") {
  // The stand-in ssh / tell programs are /bin/sh scripts and cleanup uses pgrep: a Unix test.
  console.log("# player-tunnels: skipped on Windows (the stand-ins are Unix shell scripts)");
  process.exit(0);
}
const dir = mkdtempSync(join(tmpdir(), "mc-ptun-"));
const stateDir = join(dir, "state");
const log = join(dir, "latest.log");
const tellLog = join(dir, "tell.log");
const ssh = join(dir, "fake-ssh.sh");
let pass = 0, fail = 0;
const check = (c, m) => { console.log(`  ${c ? "✓" : "✗"} ${m}`); c ? pass++ : fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(50); } return false; };

// Each ssh run gets a distinct address, counted in a file.
writeFileSync(ssh, `#!/bin/sh
echo "called $*" >> "${join(dir, "ssh-calls.log")}"
n=$(cat "${join(dir, "ssh-count")}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${join(dir, "ssh-count")}"
echo "tcp://pt$n-2a02-test.run.pinggy-free.link:$((40000+n))"
exec sleep 120
`);
chmodSync(ssh, 0o755);
writeFileSync(join(dir, "fake-tell.sh"), `#!/bin/sh\nprintf '%s|%s\\n' "$1" "$2" >> "${tellLog}"\n`);
chmodSync(join(dir, "fake-tell.sh"), 0o755);
mkdirSync(stateDir);
writeFileSync(log, "[00:00:00] [Server thread/INFO]: Old join line ignored\n[00:00:01] [Server thread/INFO]: OldPlayer joined the game\n");

const proc = spawn(process.execPath, [CLI], {
  env: {
    ...process.env,
    MC_SERVER_DIR: dir,
    MC_SERVER_LOG: log,
    MC_PLAYER_TUNNELS_DIR: stateDir,
    MC_SSH_BIN: ssh,
    MC_TELL_CMD: join(dir, "fake-tell.sh"),
    MC_PLAYER_POLL_MS: "100",
    MC_PLAYER_CONNECT_TIMEOUT_MS: "4000",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let out = "";
proc.stdout.on("data", (d) => (out += d));
proc.stderr.on("data", (d) => (out += d));

try {
  await sleep(400);
  check(readdirSync(stateDir).length === 0, "old log lines do not open tunnels on boot");

  writeFileSync(log, readFileSync(log, "utf8") + "[00:00:10] [Server thread/INFO]: Alice joined the game\n", { flag: "w" });
  check(await waitFor(() => existsSync(join(stateDir, "Alice.json"))), "Alice joining opens a tunnel");
  const a1 = JSON.parse(readFileSync(join(stateDir, "Alice.json"), "utf8"));
  check(/^pt1-/.test(a1.addr) && a1.port === 40001, `Alice got address ${a1.addr}`);
  check(await waitFor(() => existsSync(tellLog) && /Alice\|Your private join address: pt1-/.test(readFileSync(tellLog, "utf8"))), "Alice was told her address in chat");

  writeFileSync(log, readFileSync(log, "utf8") + "[00:00:20] [Server thread/INFO]: Bob joined the game\n", { flag: "w" });
  check(await waitFor(() => existsSync(join(stateDir, "Bob.json"))), "Bob joining opens a second tunnel");
  const b1 = JSON.parse(readFileSync(join(stateDir, "Bob.json"), "utf8"));
  check(b1.addr !== a1.addr && /^pt2-/.test(b1.addr), `Bob got a different address ${b1.addr}`);

  writeFileSync(log, readFileSync(log, "utf8") + "[00:00:30] [Server thread/INFO]: Alice left the game\n", { flag: "w" });
  check(await waitFor(() => !existsSync(join(stateDir, "Alice.json"))), "Alice leaving closes her tunnel");
  check(existsSync(join(stateDir, "Bob.json")), "Bob's tunnel stays open");

  writeFileSync(log, readFileSync(log, "utf8") + "[00:00:40] [Server thread/INFO]: Alice joined the game\n", { flag: "w" });
  check(await waitFor(() => existsSync(join(stateDir, "Alice.json"))), "Alice rejoining opens a new tunnel");
  const a2 = JSON.parse(readFileSync(join(stateDir, "Alice.json"), "utf8"));
  check(a2.addr !== a1.addr && /^pt3-/.test(a2.addr), `Alice's rejoin got a fresh address ${a2.addr} (not ${a1.addr})`);

  writeFileSync(log, readFileSync(log, "utf8") + "[00:01:00] [Server thread/INFO]: Bob (/1.2.3.4:5555) lost connection: Disconnected\n", { flag: "w" });
  check(await waitFor(() => !existsSync(join(stateDir, "Bob.json"))), "Bob's lost connection closes his tunnel");

  const list = spawnSync(process.execPath, [CLI, "list"], { env: { ...process.env, MC_PLAYER_TUNNELS_DIR: stateDir }, encoding: "utf8" });
  check(/Alice/.test(list.stdout) && !/Bob/.test(list.stdout), "list shows Alice only");
} finally {
  proc.kill("SIGTERM");
  await sleep(300);
  try { proc.kill("SIGKILL"); } catch {}
  // stop the stand-in sleep processes
  try {
    const pids = spawnSync("pgrep", ["-f", ssh], { encoding: "utf8" }).stdout.split(/\s+/).filter(Boolean);
    for (const p of pids) try { process.kill(Number(p)); } catch {}
  } catch {}
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\nplayer-tunnels: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
