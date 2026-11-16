// ch-cli against a local mock of the CraftHost API (no network, no account needed).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { join } from "node:path";
import { startMock, SERVERS } from "./helpers/mock-crafthost.mjs";

const CLI = fileURLToPath(new URL("../ch-cli.mjs", import.meta.url));
let mock, home;

/** Runs ch-cli with an isolated HOME; resolves { code, out, err }. */
function run(...args) {
  const env = { ...process.env, CRAFTHOST_API: mock.url, HOME: home, USERPROFILE: home };
  return new Promise((ok) => execFile(process.execPath, [CLI, ...args], { env, timeout: 15000 },
    (e, out, err) => ok({ code: e ? e.code : 0, out, err })));
}
/** Like run, with `input` piped to stdin. */
function runWithInput(input, ...args) {
  const env = { ...process.env, CRAFTHOST_API: mock.url, HOME: home, USERPROFILE: home };
  return new Promise((ok) => {
    const child = execFile(process.execPath, [CLI, ...args], { env, timeout: 15000 }, (e, out, err) => ok({ code: e ? e.code : 0, out, err }));
    child.stdin.end(input);
  });
}
const loggedIn = () => writeFileSync(join(home, ".crafthost-cli.json"), JSON.stringify({ token: "tok123", email: "a@b.c" }));
const lastRequest = () => mock.requests[mock.requests.length - 1];

before(async () => { mock = await startMock(); });
after(() => mock.close());

test("login with good credentials saves the session token", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  const r = await run("login", "a@b.c", "secret");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Logged in as a@b\.c/);
  assert.equal(JSON.parse(readFileSync(join(home, ".crafthost-cli.json"), "utf-8")).token, "tok123");
  if (process.platform !== "win32") {
    assert.equal(statSync(join(home, ".crafthost-cli.json")).mode & 0o777, 0o600, "token file is private");
  }
});

test("login with a bad password fails with the API's message", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  const r = await run("login", "a@b.c", "wrong");
  assert.equal(r.code, 1);
  assert.match(r.err, /^Error: Invalid email or password$/m); // the message, not raw JSON
});

test("login reads the password from CRAFTHOST_PASSWORD, keeping it off the command line", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  const r = await new Promise((ok) => execFile(process.execPath, [CLI, "login", "a@b.c"], {
    env: { ...process.env, CRAFTHOST_API: mock.url, HOME: home, USERPROFILE: home, CRAFTHOST_PASSWORD: "secret" }, timeout: 15000,
  }, (e, out, err) => ok({ code: e ? e.code : 0, out, err })));
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Logged in as a@b\.c/);
});

test("login reads the password from piped stdin", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  const child = execFile(process.execPath, [CLI, "login", "a@b.c"], {
    env: { ...process.env, CRAFTHOST_API: mock.url, HOME: home, USERPROFILE: home, CRAFTHOST_PASSWORD: "" }, timeout: 15000,
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stdin.end("secret\n");
  const code = await new Promise((ok) => child.on("exit", ok));
  assert.equal(code, 0);
  assert.match(out, /Logged in as a@b\.c/);
});

test("a corrupt session file gives a clear fix", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  writeFileSync(join(home, ".crafthost-cli.json"), "{oops");
  const r = await run("list");
  assert.equal(r.code, 1);
  assert.match(r.err, /is corrupt; delete it and run 'ch-cli login' again/);
});

test("login without arguments prints usage instead of sending a request", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  const n = mock.requests.length;
  const r = await run("login");
  assert.equal(r.code, 1);
  assert.match(r.err, /Usage: ch-cli login/);
  assert.equal(mock.requests.length, n);
});

for (const args of [["list"], ["servers", "list"]]) {
  test(`'${args.join(" ")}' lists every server`, async () => {
    home = mkdtempSync(join(tmpdir(), "chcli-"));
    loggedIn();
    const r = await run(...args);
    assert.equal(r.code, 0, r.err);
    for (const s of SERVERS) assert.match(r.out, new RegExp(s.name));
    assert.match(r.out, /1111aaaa…/);
  });
}

test("commands without a session report 'Not logged in'", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  const r = await run("list");
  assert.equal(r.code, 1);
  assert.match(r.err, /Not logged in/);
});

for (const action of ["start", "stop", "restart"]) {
  test(`${action} accepts the 8-char id prefix that list prints`, async () => {
    home = mkdtempSync(join(tmpdir(), "chcli-"));
    loggedIn();
    const r = await run(action, "1111aaaa");
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, new RegExp(`${action} requested`));
    assert.deepEqual([lastRequest().method, lastRequest().path], ["POST", `/api/servers/${SERVERS[0].id}/${action}`]);
  });
}

test("an ambiguous id prefix is rejected, not guessed", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const r = await run("start", "2222");
  assert.equal(r.code, 1);
  assert.match(r.err, /matches 2 servers/);
});

test("a missing id is rejected before any request", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const r = await run("stop");
  assert.equal(r.code, 1);
  assert.match(r.err, /Missing server id/);
});

test("status shows the server's details", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const r = await run("status", "2222bbbb");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Name:\s+creative/);
  assert.match(r.out, /Plan:\s+free \(1024MB\)/);
});

test("status of an offline server shows the player limit, not a fake count", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const r = await run("status", "2222bbbb");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Players:\s+-\/10/);
  assert.ok(!mock.requests.some((q) => q.path.endsWith("/2222bbbb-0000-4000-8000-000000000002/status")), "no live query when offline");
  assert.doesNotMatch(r.out, /Join:/);
});

test("status of an online server shows live players, tps, RAM and join addresses", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const r = await run("status", "1111aaaa");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Players:\s+3\/20/);
  assert.match(r.out, /TPS:\s+20\.0/);
  assert.match(r.out, /RAM:\s+812MB \/ 2048MB/);
  assert.match(r.out, /Join:\s+bore\.pub:41234/);
  assert.match(r.out, /Bedrock:\s+amber-creeper\.joinmc\.link:19132/);
});

test("create sends name and options", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const r = await run("create", "mybox", "--type", "fabric", "--version=1.21.1", "--region", "us");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Created server: mybox/);
  assert.deepEqual(lastRequest().body, { name: "mybox", type: "fabric", version: "1.21.1", plan: "free", region: "us" });
});

test("delete resolves the prefix and deletes the full id", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const r = await run("delete", "2222cccc", "--yes");
  assert.equal(r.code, 0, r.err);
  assert.equal(lastRequest().method, "DELETE");
  assert.equal(lastRequest().path, `/api/servers/${SERVERS[2].id}`);
});

test("delete asks for the server name and deletes only on a match", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const wrong = await runWithInput("creative\n", "delete", "2222cccc");
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /nothing was deleted/);
  assert.notEqual(lastRequest().method, "DELETE");
  const right = await runWithInput("test\n", "delete", "2222cccc");
  assert.equal(right.code, 0, right.err);
  assert.match(right.out, /permanently deletes 'test'/);
  assert.equal(lastRequest().method, "DELETE");
});

test("an id copied from 'list' with its … still finds the server", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-")); loggedIn();
  for (const id of ["1111aaaa…", "1111aaaa..."]) {
    const r = await run("status", id);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Name:\s+survival/);
  }
  assert.match((await run("status", "…")).err, /Missing server id/);
});

test("a mistyped or valueless option is an error, not a server created with the defaults", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-")); loggedIn();
  const before = mock.requests.length;
  const typo = await run("create", "foo", "--tyep", "vanilla");
  assert.equal(typo.code, 2);
  assert.match(typo.err, /unknown option --tyep for 'create' \(it takes: --type, --version, --plan, --region\)/);
  const empty = await run("create", "foo", "--type");
  assert.equal(empty.code, 2);
  assert.match(empty.err, /--type needs a value/);
  assert.match((await run("list", "--yes")).err, /unknown option --yes \('list' takes no options\)/);
  assert.equal(mock.requests.length, before, "nothing was sent");
  assert.match((await run("create", "--help")).out, /Usage: ch-cli/);
});

test("a proxy's error page or a redirect is reported by its status, not as a page of HTML", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-")); loggedIn();
  const proxy = createServer((req, res) => {
    if (req.url.startsWith("/moved")) { res.writeHead(302, { location: "/login" }); return res.end(); }
    res.writeHead(502, { "content-type": "text/html" });
    res.end("<html><head><title>502 Bad Gateway</title></head><body><center>nginx</center></body></html>");
  });
  await new Promise((ok) => proxy.listen(0, "127.0.0.1", ok));
  const at = (path) => new Promise((ok) => execFile(process.execPath, [CLI, "list"], {
    env: { ...process.env, CRAFTHOST_API: `http://127.0.0.1:${proxy.address().port}${path}`, HOME: home, USERPROFILE: home }, timeout: 15000,
  }, (e, out, err) => ok({ code: e ? e.code : 0, out, err })));
  try {
    const bad = await at("");
    assert.equal(bad.code, 1);
    assert.match(bad.err, /answered HTTP 502 Bad Gateway$/m);
    assert.doesNotMatch(bad.err, /<html>/);
    assert.match((await at("/moved")).err, /answered HTTP 302 Found \(a redirect — is CRAFTHOST_API the API's address\?\)/);
  } finally { proxy.close(); }
});

test("login keeps the cookie named exactly 'token' and ignores a proxy's cookies", async () => {
  const api = createServer((req, res) => {
    const reply = (code, obj, cookies) => { res.writeHead(code, { "content-type": "application/json", ...(cookies && { "set-cookie": cookies }) }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith("/badpw")) return reply(401, { error: "Invalid credentials" }, "__cf_bm=abc; path=/; HttpOnly"); // Cloudflare adds this to every reply
    if (req.url.startsWith("/decoy")) return reply(200, { ok: true }, ["csrftoken=WRONG; path=/", "token=RIGHT; path=/; HttpOnly"]);
    if (req.url.startsWith("/bodyonly")) return reply(200, { token: "FROMBODY" }); // a proxy dropped Set-Cookie
    return reply(200, { ok: true }, "__cf_bm=abc; path=/");
  });
  await new Promise((ok) => api.listen(0, "127.0.0.1", ok));
  const login = (path) => {
    home = mkdtempSync(join(tmpdir(), "chcli-"));
    return new Promise((ok) => execFile(process.execPath, [CLI, "login", "a@b.c", "pw"], {
      env: { ...process.env, CRAFTHOST_API: `http://127.0.0.1:${api.address().port}${path}`, HOME: home, USERPROFILE: home }, timeout: 15000,
    }, (e, out, err) => ok({ code: e ? e.code : 0, out, err })));
  };
  const saved = () => JSON.parse(readFileSync(join(home, ".crafthost-cli.json"), "utf-8")).token;
  try {
    const bad = await login("/badpw");
    assert.equal(bad.code, 1);
    assert.match(bad.err, /^Error: Invalid credentials$/m);
    const decoy = await login("/decoy");
    assert.equal(decoy.code, 0, decoy.err);
    assert.equal(saved(), "RIGHT");
    const body = await login("/bodyonly");
    assert.equal(body.code, 0, body.err);
    assert.equal(saved(), "FROMBODY");
    const none = await login("/none");
    assert.equal(none.code, 1);
    assert.match(none.err, /accepted the login but sent no session token/);
  } finally { api.close(); }
});

test("unknown command is an error", async () => {
  const r = await run("detele", "x");
  assert.equal(r.code, 2);
  assert.match(r.err, /Unknown command: detele/);
});

test("login over plain http to a remote host warns about it", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  const env = { ...process.env, CRAFTHOST_API: "http://203.0.113.9:1", CRAFTHOST_TIMEOUT_MS: "300", CRAFTHOST_PASSWORD: "x", HOME: home, USERPROFILE: home };
  const r = await new Promise((ok) => execFile(process.execPath, [CLI, "login", "a@b.c"], { env, timeout: 15000 }, (e, out, err) => ok({ code: e ? e.code : 0, out, err })));
  assert.match(r.err, /plain http/);
});

test("logs streams log lines and stats over the WebSocket", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const r = await run("logs", "1111aaaa");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\[Server\] Done \(3\.2s\)!/);
  assert.match(r.out, /\[stats\] 2 players · 20\.0 tps · 412MB \/ 2048MB RAM/); // MB, as `status` shows it (not "0GB")
  assert.match(r.out, /\[stats\] \? players · \? tps · \? RAM/, "a stats message without stats does not crash the stream");
  assert.match(r.out, /\[stats\] 3 players · \? tps · \? RAM/);
  const ws = mock.requests.find((q) => q.method === "WS");
  assert.equal(ws.path, `/ws/servers/${SERVERS[0].id}/logs`);
  assert.equal(ws.token, null, "the token is not in the URL (URLs land in logs)");
  assert.equal(ws.cookie, "token=tok123");
});

test("logs ended by the server with an error says so and exits 1, not 0", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-")); loggedIn();
  const r = await run("logs", "2222bbbb");
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /live console was closed by the server \(code 4000: not your server\)/);
});

test("list prints a dash for missing or null fields instead of crashing", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const api = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ servers: [{ id: "9999ffffeeee", name: null, type: "paper", version: null, status: null }] }));
  });
  await new Promise((ok) => api.listen(0, "127.0.0.1", ok));
  const r = await new Promise((ok) => execFile(process.execPath, [CLI, "list"], {
    env: { ...process.env, HOME: home, USERPROFILE: home, CRAFTHOST_API: `http://127.0.0.1:${api.address().port}` }, timeout: 15000,
  }, (e, out, err) => ok({ code: e ? e.code : 0, out, err })));
  api.close();
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /9999ffff…\s+-\s+paper\s+-\s+plan: -/);
});

test("an API that never answers fails after the timeout instead of hanging", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const silent = createServer(() => {}); // accepts, never responds
  await new Promise((ok) => silent.listen(0, "127.0.0.1", ok));
  const started = Date.now();
  const r = await new Promise((ok) => execFile(process.execPath, [CLI, "list"], {
    env: { ...process.env, HOME: home, USERPROFILE: home, CRAFTHOST_API: `http://127.0.0.1:${silent.address().port}`, CRAFTHOST_TIMEOUT_MS: "800" },
    timeout: 15000,
  }, (e, out, err) => ok({ code: e ? e.code : 0, out, err })));
  silent.closeAllConnections();
  silent.close();
  assert.equal(r.code, 1);
  assert.match(r.err, /No response from .* within 0\.8s/);
  assert.ok(Date.now() - started < 10000, "gave up promptly");
});

test("an unreachable API gives a connection error", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const probe = createServer(); // grab a free port, then close it so nothing listens there
  await new Promise((ok) => probe.listen(0, "127.0.0.1", ok));
  const port = probe.address().port;
  await new Promise((ok) => probe.close(ok));
  const r = await new Promise((ok) => execFile(process.execPath, [CLI, "list"], {
    env: { ...process.env, HOME: home, USERPROFILE: home, CRAFTHOST_API: `http://127.0.0.1:${port}` }, timeout: 15000,
  }, (e, out, err) => ok({ code: e ? e.code : 0, out, err })));
  assert.equal(r.code, 1);
  assert.match(r.err, new RegExp(`Cannot reach http://127\\.0\\.0\\.1:${port}: ECONNREFUSED`));
});

test("a revoked session says to log in again", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  writeFileSync(join(home, ".crafthost-cli.json"), JSON.stringify({ token: "revoked", email: "a@b.c" }));
  const r = await run("list");
  assert.equal(r.code, 1);
  assert.match(r.err, /Session expired or revoked — run: ch-cli login/);
});

test("logs piped into a reader that quits early exits quietly (no EPIPE trace)", async () => {
  home = mkdtempSync(join(tmpdir(), "chcli-"));
  loggedIn();
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [CLI, "logs", "1111aaaa"], {
    env: { ...process.env, CRAFTHOST_API: mock.url, HOME: home, USERPROFILE: home }, stdio: ["ignore", "pipe", "pipe"],
  });
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  child.stdout.once("data", () => child.stdout.destroy()); // like `| head -1`
  const code = await new Promise((ok) => child.on("exit", ok));
  assert.doesNotMatch(err, /EPIPE|Unhandled/);
  assert.equal(code, 0);
});
