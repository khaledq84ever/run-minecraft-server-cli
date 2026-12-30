#!/usr/bin/env node
// Automatic "is the Minecraft server reachable from outside?" check.
//
// Reads the live tunnel address from the tunnel log (default
// $HOME/minecraft-pinggy-tunnel.log, written by scripts/pinggy-tunnel.sh),
// the server port from server/mc-local.json, then performs a real Minecraft
// Java Edition Server List Ping (handshake + status request) against both the
// local server and the public tunnel address. One result line per run goes to
// the result log (default $HOME/minecraft-online-test.log) and stdout.
//
// If the local server answers but the tunnel does not, the tunnel is asked again
// (3 tries, MC_ONLINE_RECHECK_MS apart): a restart gives everyone a new address
// and drops who is connected through it, so one lost ping is not enough. If it
// stays silent and healing is enabled, the PM2 process mc-tunnel is restarted
// and the new address tested.
//
// Usage:
//   node scripts/online-test.mjs                  # run once
//   node scripts/online-test.mjs --watch          # keep testing every MC_ONLINE_INTERVAL_S (300)
//   MC_SERVER_DIR=/path/to/server node scripts/online-test.mjs
//   MC_ONLINE_INTERVAL_S=60 node scripts/online-test.mjs --watch
//   node scripts/online-test.mjs --no-heal        # report only, never restart the tunnel

import { createConnection } from "node:net";
import { readFileSync, appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOST = process.env.MC_HOST || "127.0.0.1";
const SERVER_DIR = process.env.MC_SERVER_DIR || join(HERE, "..", "server");
const TUNNEL_LOG = process.env.MC_TUNNEL_LOG || join(homedir(), "minecraft-pinggy-tunnel.log");
const RESULT_LOG = process.env.MC_ONLINE_LOG || join(homedir(), "minecraft-online-test.log");
const RESULT_LOG_DISABLED = process.env.MC_ONLINE_LOG === "-";
const INTERVAL_S = Number(process.env.MC_ONLINE_INTERVAL_S) || 300;
const TRIES = 3;
const RECHECK_MS = Number(process.env.MC_ONLINE_RECHECK_MS) || 5000;
const NEW_TUNNEL_MS = Number(process.env.MC_ONLINE_NEW_TUNNEL_MS) || 45000; // PM2 waits, then ssh takes up to ~15 s
const WATCH = process.argv.includes("--watch");
const HEAL = !process.argv.includes("--no-heal");
const PROTOCOL = 777; // Minecraft 26.3; servers answer status for any protocol

function serverPort() {
  try {
    const cfg = JSON.parse(readFileSync(join(SERVER_DIR, "mc-local.json"), "utf-8"));
    if (Number.isInteger(cfg.port) && cfg.port > 0) return cfg.port;
  } catch {}
  return 25566;
}

function tunnelAddress() {
  try {
    const text = readFileSync(TUNNEL_LOG, "utf-8");
    const all = [...text.matchAll(/tcp:\/\/([A-Za-z0-9._-]+):(\d+)/g)];
    if (!all.length) return null;
    const last = all[all.length - 1];
    return { host: last[1], port: Number(last[2]), raw: last[0] };
  } catch {
    return null;
  }
}

// ---- Minecraft protocol (VarInt + packets) --------------------------------

function varInt(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function mcString(s) {
  const b = Buffer.from(s, "utf-8");
  return Buffer.concat([varInt(b.length), b]);
}

function packet(body) {
  return Buffer.concat([varInt(body.length), body]);
}

function readVarInt(buf, off) {
  let num = 0, shift = 0, i = off;
  for (;;) {
    if (i >= buf.length) return null; // need more bytes
    const b = buf[i++];
    num |= (b & 0x7f) << shift;
    shift += 7;
    if (!(b & 0x80)) return [num >>> 0, i];
    if (shift > 35) throw new Error("VarInt too big");
  }
}

function readMcString(buf, off) {
  const r = readVarInt(buf, off);
  if (!r) return null;
  const [len, start] = r;
  if (start + len > buf.length) return null;
  return [buf.subarray(start, start + len).toString("utf-8"), start + len];
}

function cleanDesc(desc) {
  if (desc == null) return "";
  if (typeof desc === "string") return desc.replace(/§./g, "");
  let out = typeof desc.text === "string" ? desc.text : "";
  for (const part of Array.isArray(desc.extra) ? desc.extra : []) out += cleanDesc(part);
  return out.replace(/§./g, "");
}

/** Real Server List Ping: handshake(next state=1) + status request, reads the JSON reply. */
function pingMc(host, port, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let buf = Buffer.alloc(0);
    const sock = createConnection({ host, port });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve({ host, port, ...result });
    };
    const timer = setTimeout(() => finish({ ok: false, error: `timeout after ${timeoutMs}ms` }), timeoutMs);
    timer.unref?.();

    sock.on("connect", () => {
      try {
        const handshake = packet(Buffer.concat([
          Buffer.from([0x00]),          // packet id: handshake
          varInt(PROTOCOL),             // protocol version
          mcString(host),               // server address
          Buffer.from([(port >> 8) & 0xff, port & 0xff]), // port, unsigned short BE
          varInt(1),                    // next state: status
        ]));
        const request = packet(Buffer.from([0x00])); // status request
        sock.write(Buffer.concat([handshake, request]));
      } catch (err) {
        clearTimeout(timer);
        finish({ ok: false, error: err.message });
      }
    });

    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      try {
        const lenR = readVarInt(buf, 0);
        if (!lenR) return;
        const [len, bodyStart] = lenR;
        if (buf.length < bodyStart + len) return; // wait for the full packet
        const body = buf.subarray(bodyStart, bodyStart + len);
        const idR = readVarInt(body, 0);
        if (!idR || idR[0] !== 0x00) return finish({ ok: false, error: "unexpected status reply packet" });
        const strR = readMcString(body, idR[1]);
        if (!strR) return finish({ ok: false, error: "truncated status reply" });
        const json = JSON.parse(strR[0]);
        clearTimeout(timer);
        finish({
          ok: true,
          ms: Date.now() - started,
          version: json.version?.name ?? "?",
          players: { online: json.players?.online ?? 0, max: json.players?.max ?? 0 },
          motd: cleanDesc(json.description),
        });
      } catch (err) {
        clearTimeout(timer);
        finish({ ok: false, error: err.message });
      }
    });

    sock.on("error", (err) => {
      clearTimeout(timer);
      finish({ ok: false, error: err.code || err.message });
    });
    sock.on("close", () => {
      if (!settled) {
        clearTimeout(timer);
        finish({ ok: false, error: "connection closed" });
      }
    });
  });
}

// ---- reporting -------------------------------------------------------------

const stamp = () => new Date().toISOString();
const describe = (r) => r.ok
  ? `ok ${r.ms}ms ${r.version} players ${r.players.online}/${r.players.max} motd "${r.motd}"`
  : `FAIL (${r.error})`;

function report(line) {
  const out = `${stamp()} ${line}`;
  console.log(out);
  if (RESULT_LOG_DISABLED) return;
  try { appendFileSync(RESULT_LOG, out + "\n"); } catch {}
}

function pm2RestartTunnel() {
  const candidates = [process.env.PM2_BIN, "pm2", join(homedir(), ".local/node/node-v22.23.2-linux-x64/bin/pm2")].filter(Boolean);
  for (const bin of candidates) {
    const r = spawnSync(bin, ["restart", "mc-tunnel"], { encoding: "utf-8", timeout: 20000 });
    if (!r.error) return { ok: r.status === 0, out: (r.stdout || "") + (r.stderr || "") };
  }
  return { ok: false, out: "pm2 not found" };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The address a restarted tunnel announces, or null when none came: the old one is not an answer. */
async function waitForNewTunnel(oldRaw, timeoutMs = NEW_TUNNEL_MS) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await sleep(1000);
    const a = tunnelAddress();
    if (a && a.raw !== oldRaw) return a;
  }
  return null;
}

/** Pings the tunnel up to `tries` times. The address is read again each time: the tunnel may have renewed itself. */
async function pingTunnel(tries) {
  let tunnel, result;
  for (let i = 1; i <= tries; i++) {
    if (i > 1) await sleep(RECHECK_MS);
    tunnel = tunnelAddress();
    result = tunnel ? await pingMc(tunnel.host, tunnel.port) : { ok: false, error: "no tunnel address in log" };
    if (result.ok) break;
  }
  return { tunnel, result };
}

// ---- one test run ----------------------------------------------------------

async function runTest() {
  const port = serverPort();
  const local = await pingMc(HOST, port);

  const name = (t) => (t ? `${t.host}:${t.port}` : "(none)");
  let { tunnel, result: tunnelResult } = await pingTunnel(1);
  if (local.ok && !tunnelResult.ok) {
    const first = `${name(tunnel)} ${describe(tunnelResult)}`;
    await sleep(RECHECK_MS);
    ({ tunnel, result: tunnelResult } = await pingTunnel(TRIES - 1));
    if (tunnelResult.ok) report(`TUNNEL BLIP ${first} — answered when asked again, left alone`);
  }

  if (local.ok && !tunnelResult.ok && HEAL) {
    report(`TUNNEL FAIL ${name(tunnel)} ${describe(tunnelResult)}, ${TRIES} tries — restarting pm2 mc-tunnel`);
    const restart = pm2RestartTunnel();
    if (!restart.ok) {
      report(`TUNNEL HEAL failed: could not restart mc-tunnel (${restart.out.trim().slice(0, 200)})`);
    } else if (!(await waitForNewTunnel(tunnel?.raw ?? ""))) {
      report("TUNNEL HEAL failed: no new address in the tunnel log after the restart");
    } else {
      ({ tunnel, result: tunnelResult } = await pingTunnel(TRIES)); // a new name can take a moment to resolve
      report(tunnelResult.ok
        ? `TUNNEL HEALED new address ${name(tunnel)} ${describe(tunnelResult)}`
        : `TUNNEL HEAL failed: the new address ${name(tunnel)} does not answer: ${describe(tunnelResult)}`);
    }
  }

  const ok = local.ok && tunnelResult.ok;
  report(
    `${ok ? "ONLINE " : "OFFLINE"} | local ${HOST}:${port} ${describe(local)}` +
    ` | tunnel ${tunnel ? `${tunnel.host}:${tunnel.port}` : "(none)"} ${describe(tunnelResult)}`
  );
  return ok;
}

if (WATCH) {
  // long-running mode for PM2: test now, then every INTERVAL_S seconds
  console.log(`[mc-online-test] starting; interval ${INTERVAL_S}s; log ${RESULT_LOG}`);
  let busy = false; // healing can outlast a short interval: two runs at once would restart the tunnel twice
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await runTest(); } catch (e) { report(`ERROR ${e.message}`); } finally { busy = false; }
  };
  setInterval(tick, INTERVAL_S * 1000);
  await tick();
} else {
  const ok = await runTest();
  process.exit(ok ? 0 : 1);
}
