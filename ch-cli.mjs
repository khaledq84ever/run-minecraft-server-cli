#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync, chmodSync } from "fs";
import { homedir } from "os";
import { join } from "path";

// `ch-cli logs | head` closes our stdout early: exit quietly, not with an EPIPE stack trace.
process.stdout.on("error", (err) => { if (err.code === "EPIPE") process.exit(0); throw err; });

const CFG = join(homedir(), ".crafthost-cli.json");
const BASE = process.env.CRAFTHOST_API || "http://localhost:4000";
const TIMEOUT_MS = Number(process.env.CRAFTHOST_TIMEOUT_MS) || 20000;

/** fetch that gives up after TIMEOUT_MS instead of hanging on an unresponsive API. */
async function request(url, init) {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    if (err.name === "TimeoutError") throw new Error(`No response from ${BASE} within ${TIMEOUT_MS / 1000}s`);
    throw new Error(`Cannot reach ${BASE}: ${err.cause?.code || err.cause?.message || err.message}`);
  }
}

function load() {
  if (!existsSync(CFG)) return {};
  try {
    return JSON.parse(readFileSync(CFG, "utf-8"));
  } catch {
    throw new Error(`${CFG} is corrupt; delete it and run 'ch-cli login' again`);
  }
}

/** Reads a password without echoing it (TTY), or one line from piped stdin. */
function readPassword(prompt) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) {
      let data = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (c) => (data += c));
      stdin.on("end", () => resolve(data.split(/\r?\n/)[0]));
      stdin.on("error", reject);
      return;
    }
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    let pw = "";
    const done = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
    };
    // A paste arrives as one chunk ("secret\r"), so look at every character.
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") {
          done();
          stdout.write("\n");
          return resolve(pw);
        } else if (ch === "\u0003") {
          done();
          stdout.write("\n");
          return reject(new Error("Cancelled"));
        } else if (ch === "\u007f" || ch === "\b") {
          pw = pw.slice(0, -1);
        } else if (ch >= " ") {
          pw += ch;
        }
      }
    };
    stdin.on("data", onData);
  });
}
/** Reads one line (the keyboard, or piped stdin). */
function readLine(prompt) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(prompt);
    stdin.setEncoding("utf8");
    let data = "";
    const finish = () => { stdin.off("data", onData); stdin.pause(); resolve(data.split(/\r?\n/)[0]); };
    const onData = (c) => { data += c; if (/\r?\n/.test(data)) finish(); };
    stdin.on("data", onData);
    stdin.once("end", finish);
  });
}

/** True for URLs that never leave this machine. */
function isLocal(base) {
  try { return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname); } catch { return false; }
}

function save(data) {
  // The session token grants full account access: keep it private to this user.
  writeFileSync(CFG, JSON.stringify(data, null, 2), { mode: 0o600 });
  try { chmodSync(CFG, 0o600); } catch {} // tighten a file created by an older version
}

async function api(method, path, body) {
  const cfg = load();
  const headers = { "Content-Type": "application/json" };
  if (cfg.token) headers["Cookie"] = `token=${cfg.token}`;
  const res = await request(`${BASE}/api${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (res.status === 401) {
    throw new Error(cfg.token ? "Session expired or revoked — run: ch-cli login <email>" : "Not logged in (run: ch-cli login <email>)");
  }
  if (!res.ok && !data.ok) {
    if (data.error) throw new Error(data.error);
    // Not the API's own JSON: a proxy's error page or a redirect. Name the status, not a page of HTML.
    const http = `HTTP ${res.status}${res.statusText ? " " + res.statusText : ""}`;
    const plain = (data.raw || "").trim();
    const detail = plain && plain.length <= 200 && !/<\w+[^>]*>/.test(plain) ? `: ${plain}` : "";
    throw new Error(`${BASE} answered ${http}${detail}${res.status >= 300 && res.status < 400 ? " (a redirect — is CRAFTHOST_API the API's address?)" : ""}`);
  }
  return data;
}

async function login(email, password) {
  if (!email) throw new Error("Usage: ch-cli login <email>   (you'll be asked for the password)");
  if (BASE.startsWith("http://") && !isLocal(BASE)) {
    console.error(`Warning: ${BASE} is plain http — your password and session travel unencrypted. Use https:// if the server supports it.`);
  }
  // A password on the command line lands in shell history and `ps`; prefer the prompt or env var.
  password ||= process.env.CRAFTHOST_PASSWORD || (await readPassword("Password: "));
  if (!password) throw new Error("No password given");
  const res = await request(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    redirect: "manual",
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch {}
  // Decide on the status, not on "a cookie came back": a proxy in front (Cloudflare's __cf_bm…) adds
  // cookies to a wrong-password reply too.
  if (!res.ok) {
    const plain = text.trim();
    throw new Error(body?.error || (plain && plain.length <= 200 && !/<\w+[^>]*>/.test(plain) ? plain : `Login failed (HTTP ${res.status})`));
  }
  // The cookie named exactly "token" (not csrftoken=, refresh_token=…); the API also returns it in the body,
  // which survives a proxy that drops Set-Cookie.
  const token = res.headers.getSetCookie().map((c) => /^\s*token=([^;]+)/.exec(c)?.[1]).find(Boolean) ||
    (typeof body?.token === "string" && body.token ? body.token : null);
  if (!token) throw new Error(`${BASE} accepted the login but sent no session token — is CRAFTHOST_API the API's address?`);
  save({ token, email });
  console.log("Logged in as", email);
}

async function listServers() {
  const data = await api("GET", "/servers");
  if (!data.servers?.length) {
    console.log("No servers.");
    return;
  }
  for (const s of data.servers) {
    // Any field may be missing or null in the API's reply; print a dash instead of crashing.
    const str = (v) => (v === null || v === undefined || v === "" ? "-" : String(v));
    const line = [
      str(s.id).slice(0, 8) + "…",
      str(s.name).padEnd(24),
      `${str(s.type)} ${s.version ?? ""}`.trim().padEnd(18),
      str(s.status).padEnd(10),
      `plan: ${str(s.plan_name)}`,
    ];
    console.log(line.join("  "));
  }
}

/** Finds a server by full id or by the id prefix `list` prints. */
async function findServer(id) {
  if (!id) throw new Error("Missing server id (see: ch-cli list)");
  id = id.replace(/(…|\.{3})$/, ""); // copied from `list`, which prints "1111aaaa…"
  if (!id) throw new Error("Missing server id (see: ch-cli list)");
  const list = await api("GET", "/servers");
  const matches = (list.servers || []).filter((x) => x.id.startsWith(id));
  if (!matches.length) throw new Error("Server not found");
  if (matches.length > 1) throw new Error(`Id prefix '${id}' matches ${matches.length} servers; use more characters`);
  return matches[0];
}

async function serverCmd(id, action) {
  const s = await findServer(id);
  const data = await api("POST", `/servers/${s.id}/${action}`);
  console.log(data.status || data.message || "OK");
}

async function serverStatus(id) {
  const s = await findServer(id);
  console.log(`Name:     ${s.name}`);
  console.log(`ID:       ${s.id}`);
  console.log(`Type:     ${s.type} ${s.version || ""}`);
  console.log(`Status:   ${s.status}`);
  console.log(`Plan:     ${s.plan_name} (${s.ram_mb}MB)`);
  console.log(`Port:     ${s.port}`);
  // Live numbers (players online, tps, RAM) only exist while it runs; the
  // list entry alone has just the limit, which used to print as "Players".
  let live = null;
  if (["online", "running", "starting"].includes(String(s.status).toLowerCase())) {
    try {
      live = (await api("GET", `/servers/${s.id}/status`))?.stats || null;
    } catch {} // details below still print without live stats
  }
  console.log(`Players:  ${live?.players ?? "-"}/${s.max_players}`);
  if (live?.tps != null) console.log(`TPS:      ${Number(live.tps).toFixed(1)}`);
  if (live?.ram_used != null)
    console.log(`RAM:      ${Math.round(live.ram_used)}MB${live.ram_max ? ` / ${Math.round(live.ram_max)}MB` : ""}`);
  const java = s.tunnel_host && s.tunnel_port ? `${s.tunnel_host}:${s.tunnel_port}`
    : s.proxy_host && s.proxy_port ? `${s.proxy_host}:${s.proxy_port}` : null;
  if (java) console.log(`Join:     ${java}`);
  if (s.playit_host && s.playit_port) console.log(`Bedrock:  ${s.playit_host}:${s.playit_port}`);
  console.log(`Motd:     ${s.motd || "(none)"}`);
  console.log(`Public:   ${s.is_public ? "yes" : "no"}`);
}

async function tailLogs(id) {
  const s = await findServer(id);
  const wsUrl = BASE.replace(/^http/, "ws") + `/ws/servers/${s.id}/logs`;
  const cfg = load();
  if (!cfg.token) throw new Error("Not logged in (run: ch-cli login <email>)");
  // Token as a cookie, not ?token= — URLs end up in proxy and access logs.
  const ws = new WebSocket(wsUrl, { headers: { Cookie: `token=${cfg.token}` } });
  ws.addEventListener("message", (ev) => {
    let msg;
    try { msg = JSON.parse(String(ev.data)); } catch { return; }
    if (!msg || typeof msg !== "object") return; // "null" or a bare number parses too
    if (msg.type === "log") console.log(msg.line);
    else if (msg.type === "dropped") console.log(`[console] ${msg.n} lines skipped (slow connection)`);
    else if (msg.type === "stats") {
      // ram_used is in MB, as in `status` (dividing by 1024 showed a 400 MB server as "0GB"). A field that is
      // missing or not a number prints "?" instead of throwing, which would end the stream.
      const st = msg.stats || {};
      const num = (v) => (v === null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
      const players = num(st.players), tps = num(st.tps), ram = num(st.ram_used), max = num(st.ram_max);
      console.log(`[stats] ${players ?? "?"} players · ${tps?.toFixed(1) ?? "?"} tps · ` +
        `${ram != null ? `${Math.round(ram)}MB${max ? ` / ${Math.round(max)}MB` : ""}` : "?"} RAM`);
    }
  });
  // 1000 = closed normally, 1005 = no code given. Anything else is the server ending the stream with an
  // error (a revoked session, not your server…): say so and exit 1, or a script would think it worked.
  ws.addEventListener("close", (ev) => {
    if (ev.code === 1000 || ev.code === 1005) process.exit(0);
    console.error(`Error: the live console was closed by the server (code ${ev.code}${ev.reason ? `: ${ev.reason}` : ""})`);
    process.exit(1);
  });
  ws.addEventListener("error", (e) => {
    console.error(`Error: could not open the live console at ${wsUrl.replace(/\/ws\/.*/, "")} (${e.message || "connection failed"}). ` +
      "If you were logged out, run: ch-cli login <email>");
    process.exit(1);
  });
}

async function createServer(args) {
  const name = args._[1] || "cli-server";
  const data = await api("POST", "/servers", {
    name,
    type: args.type || "paper",
    version: args.version || "latest",
    plan: args.plan || "free",
    region: args.region || "eu",
  });
  console.log("Created server:", data.server?.name || data.server?.id);
  if (data.server) {
    const s = data.server;
    console.log(`ID: ${s.id} · Status: ${s.status} · Port: ${s.port}`);
  }
}

async function deleteServer(id, yes) {
  const s = await findServer(id);
  if (!yes) {
    console.log(`This permanently deletes '${s.name}' (${s.id}) and its worlds.`);
    const typed = await readLine(`Type the server name to confirm: `);
    if (typed.trim() !== s.name) throw new Error("Name didn't match; nothing was deleted. (Scripts: add --yes)");
  }
  const data = await api("DELETE", `/servers/${s.id}`);
  console.log("Deleted:", data.message || "OK");
}

const HELP = `
Usage: ch-cli <command> [options]

Commands:
  login <email>                   Log in (prompts for the password) and save session
  list  (or: servers list)        List all servers
  status <id>                     Show server details
  start <id>                      Start server
  stop <id>                       Stop server
  restart <id>                    Restart server
  logs <id>                       Tail live logs + stats
  create <name>                   Create a new server
    --type <type>                   Server type (paper, vanilla, fabric, purpur)
    --version <version>             MC version (default: latest)
    --plan <plan>                   Plan (free, basic, premium)
    --region <region>               Region (eu, us)
  delete <id> [--yes]             Delete a server (asks you to type its name unless --yes)
  help                            Show this help

Environment:
  CRAFTHOST_API         API base URL (default: http://localhost:4000)
  CRAFTHOST_PASSWORD     Password for login, instead of the prompt (e.g. in scripts)
  CRAFTHOST_TIMEOUT_MS  Give up on an unresponsive API after this many ms (default: 20000)
`;

const BOOLEAN_FLAGS = new Set(["yes"]);
const args = {};
const positional = [];
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith("--")) {
    const eq = a.indexOf("=");
    if (eq !== -1) {
      args[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (!BOOLEAN_FLAGS.has(a.slice(2)) && i + 1 < process.argv.length && !process.argv[i + 1].startsWith("--")) {
      args[a.slice(2)] = process.argv[++i];
    } else {
      args[a.slice(2)] = true;
    }
  } else {
    positional.push(a);
  }
}
args._ = positional;

const cmd = args.help === true ? "help" : positional[0] || "help";

// An option this command doesn't have is a mistake to report: `create x --tyep vanilla` used to make a
// paper server without a word.
const OPTIONS = { create: ["type", "version", "plan", "region"], delete: ["yes"] };
for (const [name, value] of Object.entries(args)) {
  if (name === "_" || name === "help") continue;
  const allowed = OPTIONS[cmd] || [];
  if (!allowed.includes(name)) {
    console.error(`Error: unknown option --${name}${allowed.length ? ` for '${cmd}' (it takes: ${allowed.map((o) => "--" + o).join(", ")})` : ` ('${cmd}' takes no options)`}`);
    process.exit(2);
  }
  if (!BOOLEAN_FLAGS.has(name) && (value === true || value === "")) {
    console.error(`Error: --${name} needs a value, e.g. --${name} ${{ type: "paper", version: "1.21.1", plan: "free", region: "eu" }[name]}`);
    process.exit(2);
  }
}

try {
  switch (cmd) {
    case "login":
      await login(positional[1], positional[2]);
      break;
    case "list":
      await listServers();
      break;
    case "servers":
      if (positional[1] === "list") await listServers();
      else console.log("Usage: ch-cli list");
      break;
    case "status":
      await serverStatus(positional[1]);
      break;
    case "start":
      await serverCmd(positional[1], "start");
      break;
    case "stop":
      await serverCmd(positional[1], "stop");
      break;
    case "restart":
      await serverCmd(positional[1], "restart");
      break;
    case "logs":
      await tailLogs(positional[1]);
      break;
    case "create":
      await createServer(args);
      break;
    case "delete":
      await deleteServer(positional[1], args.yes === true);
      break;
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      break;
    default:
      console.error(`Unknown command: ${cmd}`);
      console.log(HELP);
      process.exit(2);
  }
} catch (err) {
  console.error("Error:", err.message);
  process.exit(1);
}
