// scripts/online-test.mjs with stand-in servers and a stand-in pm2 (no network, no real PM2).
// A tunnel restart gives everyone a new address and drops who is connected, so it must not happen for one lost ping.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/online-test.mjs", import.meta.url));
const skip = process.platform === "win32" && "the stand-in pm2 is a shell script";

const varint = (v) => { const out = []; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v); return Buffer.from(out); };
/** A Minecraft status endpoint whose first `failures` connections are reset (Infinity = always). */
function endpoint(failures = 0) {
  const json = Buffer.from(JSON.stringify({ version: { name: "26.3" }, players: { online: 1, max: 20 }, description: "stub" }));
  const body = Buffer.concat([Buffer.from([0]), varint(json.length), json]);
  let hits = 0;
  const srv = createServer((sock) => {
    sock.on("error", () => {});
    if (++hits <= failures) return sock.resetAndDestroy();
    sock.once("data", () => sock.end(Buffer.concat([varint(body.length), body])));
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ port: srv.address().port, hits: () => hits, close: () => srv.close() })));
}

/** Runs one check. `fresh` = the address the restarted tunnel announces (null = it announces nothing).
 *  `watchRuns` = keep checking (--watch) at a very short interval until that many checks have ended. */
async function check({ tunnel, fresh = null, watchRuns = 0 }) {
  const dir = mkdtempSync(join(tmpdir(), "mc-online-"));
  const local = await endpoint();
  try {
    const log = join(dir, "tunnel.log"), calls = join(dir, "pm2-calls"), pm2 = join(dir, "pm2");
    writeFileSync(join(dir, "mc-local.json"), JSON.stringify({ port: local.port }));
    writeFileSync(log, `tcp://127.0.0.1:${tunnel.port}\n`);
    writeFileSync(pm2, `#!/bin/sh\necho "$@" >> "${calls}"\n${fresh ? `echo "tcp://127.0.0.1:${fresh.port}" >> "${log}"` : ""}\n`);
    chmodSync(pm2, 0o755);
    const proc = spawn(process.execPath, [SCRIPT, ...(watchRuns ? ["--watch"] : [])], { env: {
      ...process.env, MC_SERVER_DIR: dir, MC_TUNNEL_LOG: log, MC_ONLINE_LOG: "-", PM2_BIN: pm2,
      MC_ONLINE_RECHECK_MS: "50", MC_ONLINE_NEW_TUNNEL_MS: "1500", MC_ONLINE_INTERVAL_S: "0.1",
    } });
    let out = "";
    proc.stdout.on("data", (d) => {
      out += d;
      if (watchRuns && (out.match(/OFFLINE \|/g) ?? []).length >= watchRuns) proc.kill();
    });
    proc.stderr.on("data", (d) => (out += d));
    const code = await new Promise((ok) => proc.on("close", ok));
    return { code, out, restarts: existsSync(calls) ? readFileSync(calls, "utf-8").trim().split("\n").length : 0 };
  } finally { local.close(); rmSync(dir, { recursive: true, force: true }); }
}

test("online-test: one lost ping does not restart the tunnel", async () => {
  const tunnel = await endpoint(1);
  try {
    const r = await check({ tunnel });
    assert.equal(r.restarts, 0, r.out);
    assert.match(r.out, /TUNNEL BLIP/);
    assert.match(r.out, /ONLINE /);
    assert.equal(r.code, 0);
  } finally { tunnel.close(); }
});

test("online-test: a tunnel that stays dead is restarted once, and a slow new one is given time to answer", { skip }, async () => {
  const tunnel = await endpoint(Infinity), fresh = await endpoint(1);
  try {
    const r = await check({ tunnel, fresh });
    assert.equal(tunnel.hits(), 3, "asked three times before the restart");
    assert.equal(r.restarts, 1, r.out);
    assert.match(r.out, new RegExp(`TUNNEL HEALED new address 127\\.0\\.0\\.1:${fresh.port} ok`));
    assert.equal(r.code, 0, r.out);
  } finally { tunnel.close(); fresh.close(); }
});

test("online-test: never says HEALED when the tunnel still does not answer", { skip }, async () => {
  const tunnel = await endpoint(Infinity), fresh = await endpoint(Infinity);
  try {
    for (const f of [null, fresh]) {
      const r = await check({ tunnel, fresh: f });
      assert.doesNotMatch(r.out, /HEALED/, r.out);
      assert.match(r.out, f ? /TUNNEL HEAL failed: the new address .* does not answer/ : /TUNNEL HEAL failed: no new address/);
      assert.equal(r.code, 1);
    }
  } finally { tunnel.close(); fresh.close(); }
});

test("online-test --watch: a check that outlasts the interval is not joined by a second one", { skip, timeout: 60_000 }, async () => {
  const tunnel = await endpoint(Infinity);
  try {
    const { out } = await check({ tunnel, watchRuns: 2 }); // each check takes over 1.5 s, the interval is 0.1 s
    const events = [...out.matchAll(/TUNNEL FAIL|OFFLINE \|/g)].map((m) => m[0]);
    assert.deepEqual(events.slice(0, 4), ["TUNNEL FAIL", "OFFLINE |", "TUNNEL FAIL", "OFFLINE |"], out);
  } finally { tunnel.close(); }
});
