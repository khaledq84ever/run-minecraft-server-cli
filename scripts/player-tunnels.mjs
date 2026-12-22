#!/usr/bin/env node
// Per-player tunnels for the local Minecraft server.
//
// Every player who joins the server gets their OWN fresh Pinggy TCP tunnel
// address (a new one each join, different from every other player's), so one
// player's public join address is never shared with another. The manager
// tails the server's latest.log, and on "<name> joined the game" opens an
// ssh -R tunnel to the server's port, records the address in
// ~/.mc-player-tunnels/<name>.json, and tells the player in chat. When the
// player leaves the tunnel is closed.
//
// Usage:
//   node scripts/player-tunnels.mjs             # watch the log (PM2: mc-player-tunnels)
//   node scripts/player-tunnels.mjs list        # show active player tunnels
//
// Env: MC_SERVER_DIR, MC_SERVER_LOG, MC_PLAYER_TUNNELS_DIR, MC_SSH_BIN,
//      MC_MAX_PLAYER_TUNNELS (default 20), MC_TELL_CMD (a stand-in for
//      "mc-local command ... tell" used by tests).

import { spawn, spawnSync } from "node:child_process";
import {
  readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, unlinkSync, statSync,
  openSync, readSync, closeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = process.env.MC_SERVER_DIR || join(HERE, "..", "server");
const SERVER_LOG = process.env.MC_SERVER_LOG || join(SERVER_DIR, "logs", "latest.log");
const STATE_DIR = process.env.MC_PLAYER_TUNNELS_DIR || join(homedir(), ".mc-player-tunnels");
const SSH = process.env.MC_SSH_BIN || "ssh";
const PINGGY = process.env.MC_PINGGY_HOST || "tcp@a.pinggy.io";
const MAX_TUNNELS = Number(process.env.MC_MAX_PLAYER_TUNNELS) || 20;
const POLL_MS = Number(process.env.MC_PLAYER_POLL_MS) || 1000;
const CONNECT_TIMEOUT_MS = Number(process.env.MC_PLAYER_CONNECT_TIMEOUT_MS) || 30000;
const TELL = process.env.MC_TELL_CMD || null;

const PLAYER_RE = /^[A-Za-z0-9_]{1,16}$/;

function serverPort() {
  try {
    const cfg = JSON.parse(readFileSync(join(SERVER_DIR, "mc-local.json"), "utf-8"));
    if (Number.isInteger(cfg.port) && cfg.port > 0) return cfg.port;
  } catch {}
  return 25566;
}

const log = (msg) => console.log(`${new Date().toISOString()} [player-tunnels] ${msg}`);
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

// ---- chat notification ------------------------------------------------------

function tellPlayer(player, message) {
  if (TELL) {
    // Test stand-in: run "$MC_TELL_CMD <player> <message>".
    spawnSync("/bin/sh", [TELL, player, message], { stdio: "ignore", timeout: 10000 });
    return;
  }
  // The running server's console through mc-local's private control link.
  const mcLocal = join(HERE, "..", "mc-local.mjs");
  try {
    const r = spawnSync(process.execPath, [mcLocal, "command", "--dir", SERVER_DIR, "tell", player, message], {
      encoding: "utf-8", timeout: 15000,
    });
    if (r.status !== 0 || /ERR|Unable|failed/i.test(r.stderr || "")) {
      log(`tell ${player} failed: ${(r.stderr || r.stdout || "").trim().slice(0, 160)}`);
    }
  } catch (err) {
    log(`tell ${player} failed: ${err.message}`);
  }
}

// ---- state files ------------------------------------------------------------

const stateFile = (player) => join(STATE_DIR, `${player}.json`);

function saveState(player, info) {
  try {
    mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(stateFile(player), JSON.stringify({ player, ...info }, null, 2));
  } catch (err) {
    log(`state write failed for ${player}: ${err.message}`);
  }
}

function dropState(player) {
  try { unlinkSync(stateFile(player)); } catch {}
}

function readActiveStates() {
  try {
    return readdirSync(STATE_DIR)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        try { return JSON.parse(readFileSync(join(STATE_DIR, f), "utf-8")); } catch { return null; }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

// ---- tunnel lifecycle -------------------------------------------------------

/** player → { proc, host, port, addr, startedAt, pending, timer } */
const active = new Map();

function sshArgs(port) {
  return [
    "-o", "StrictHostKeyChecking=no",
    "-o", "UserKnownHostsFile=/dev/null",
    "-o", "PreferredAuthentications=none",
    "-o", "NumberOfPasswordPrompts=0",
    "-o", "ServerAliveInterval=30",
    "-o", "ServerAliveCountMax=3",
    "-o", "ExitOnForwardFailure=yes",
    "-p", "443",
    "-R", `0:localhost:${port}`,
    PINGGY,
  ];
}

function closeTunnel(player, why) {
  const t = active.get(player);
  if (!t) { dropState(player); return false; }
  active.delete(player);
  try { clearTimeout(t.timer); } catch {}
  try { t.proc.kill("SIGTERM"); } catch {}
  dropState(player);
  log(`${player}: tunnel closed (${why})`);
  return true;
}

function startTunnel(player) {
  if (!PLAYER_RE.test(player)) return;
  if (active.has(player)) closeTunnel(player, "new join");
  if (active.size >= MAX_TUNNELS) {
    log(`${player}: not opening a tunnel — ${MAX_TUNNELS} player tunnels already open`);
    return;
  }
  const port = serverPort();
  const proc = spawn(SSH, sshArgs(port), { stdio: ["ignore", "pipe", "pipe"] });
  const state = { proc, host: null, port: null, addr: null, startedAt: Date.now(), buf: "", ready: false };
  active.set(player, state);

  const onData = (chunk) => {
    state.buf = (state.buf + stripAnsi(chunk.toString())).slice(-8192);
    if (state.ready) return;
    const m = /tcp:\/\/([A-Za-z0-9._-]+):(\d+)/.exec(state.buf);
    if (!m) return;
    state.ready = true;
    state.host = m[1];
    state.port = Number(m[2]);
    state.addr = `${state.host}:${state.port}`;
    try { clearTimeout(state.timer); } catch {}
    saveState(player, { host: state.host, port: state.port, addr: state.addr, pid: proc.pid, startedAt: state.startedAt });
    log(`${player}: new tunnel ${state.addr} → 127.0.0.1:${port} (pid ${proc.pid})`);
    try {
      proc.stdout.resume();
      proc.stderr.resume();
    } catch {}
    tellPlayer(player, `Your private join address: ${state.addr}  (new each join — share it with your friends)`);
  };
  proc.stdout.on("data", onData);
  proc.stderr.on("data", onData);

  state.timer = setTimeout(() => {
    if (state.ready) return;
    log(`${player}: no tunnel address after ${Math.round(CONNECT_TIMEOUT_MS / 1000)}s — closing`);
    closeTunnel(player, "connect timeout");
  }, CONNECT_TIMEOUT_MS);
  state.timer.unref?.();

  proc.on("error", (err) => {
    log(`${player}: tunnel process error: ${err.message}`);
    if (active.get(player) === state) closeTunnel(player, "spawn error");
  });
  proc.on("exit", () => {
    if (active.get(player) !== state) return; // already replaced/closed by us
    active.delete(player);
    dropState(player);
    log(`${player}: tunnel process exited`);
  });
}

// ---- log tail ---------------------------------------------------------------

/** Position in the current log file, so each poll reads only the new bytes. */
let tailState = null;

// Synchronous, simple read of the bytes appended since the last poll.
function pollLog() {
  let st;
  try { st = statSync(SERVER_LOG); } catch { return []; }
  if (!tailState || tailState.ino !== st.ino || st.size < tailState.offset) {
    // First look, or the log was rotated/truncated: start at the end on boot,
    // or at the start of the new file after a rotation.
    const startAt = tailState ? 0 : st.size;
    tailState = { ino: st.ino, offset: startAt };
    if (startAt === st.size) return [];
  }
  const len = st.size - tailState.offset;
  if (len <= 0) return [];
  const buf = Buffer.alloc(len);
  const fd = openSync(SERVER_LOG, "r");
  let n = 0;
  try { n = readSync(fd, buf, 0, len, tailState.offset); } finally { closeSync(fd); }
  tailState.offset += n;
  return buf.subarray(0, n).toString("utf-8").split(/\r?\n/).filter(Boolean);
}

const JOIN_RE = /\]: ([A-Za-z0-9_]{1,16})(?:\s*(?:\([^)]*\)|\[[^\]]*\]))?\s+joined the game\s*$/;
const LEAVE_RE = /\]: ([A-Za-z0-9_]{1,16})(?:\s*(?:\([^)]*\)|\[[^\]]*\]))?\s+(?:left the game|lost connection: )/;

function handleLine(line) {
  const j = JOIN_RE.exec(line);
  if (j) {
    const player = j[1];
    log(`${player} joined the game — opening a new tunnel`);
    startTunnel(player);
    return;
  }
  const l = LEAVE_RE.exec(line);
  if (l) {
    const player = l[1];
    if (active.has(player)) closeTunnel(player, "left the game");
  }
}

// ---- startup / shutdown ------------------------------------------------------

function cleanupLeftovers() {
  // Tunnels left by a previous manager run: stop the ssh processes we started
  // (only if their command line is really a Pinggy ssh) and clear the files.
  for (const s of readActiveStates()) {
    const pid = Number(s.pid);
    if (Number.isInteger(pid) && pid > 1) {
      try {
        const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf-8").replace(/\0/g, " ");
        if (/ssh/.test(cmd) && /pinggy/i.test(cmd)) {
          try { process.kill(pid, "SIGTERM"); } catch {}
        }
      } catch {}
    }
  }
  try {
    for (const f of readdirSync(STATE_DIR)) {
      if (f.endsWith(".json")) { try { unlinkSync(join(STATE_DIR, f)); } catch {} }
    }
  } catch {}
}

function shutdown() {
  for (const player of [...active.keys()]) closeTunnel(player, "manager stopping");
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function cmdList() {
  const states = readActiveStates();
  if (!states.length) { console.log("No active player tunnels."); return; }
  for (const s of states) console.log(`${s.player}  ${s.addr}  (pid ${s.pid})`);
}

const sub = process.argv[2];
if (sub === "list") {
  cmdList();
  process.exit(0);
}

if (!existsSync(SERVER_LOG)) log(`log not found yet: ${SERVER_LOG} (waiting for the server to write it)`);
cleanupLeftovers();
log(`watching ${SERVER_LOG} (port ${serverPort()}) — every join gets its own new Pinggy tunnel`);
pollLog(); // position at the end of the log: only NEW joins count
setInterval(() => {
  try {
    for (const line of pollLog()) handleLine(line);
  } catch (err) {
    log(`poll failed: ${err.message}`);
  }
}, POLL_MS);
