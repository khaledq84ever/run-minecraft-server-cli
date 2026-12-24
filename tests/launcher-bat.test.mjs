// Runs the real launcher-template.bat in cmd.exe against the mock CraftHost API,
// feeding menu choices on stdin. Windows only (CI runs it on windows-latest).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, openSync, closeSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMock, TOKEN, EVIL_TOKEN, EVIL_ONLINE_TOKEN } from "./helpers/mock-crafthost.mjs";

const WIN = process.platform === "win32";
const TEMPLATE = fileURLToPath(new URL("../launcher-template.bat", import.meta.url));
let mock;

before(async () => { if (WIN) mock = await startMock(); });
after(() => mock?.close());

/** Copies the template with BASE/TOKEN pointed at the mock, runs it with `input` on stdin. */
function runBat(input, token = TOKEN) {
  const dir = mkdtempSync(join(tmpdir(), "bat-"));
  const bat = join(dir, "start-test.bat");
  const src = readFileSync(TEMPLATE, "utf-8")
    .replace(/set "BASE=[^"]*"/, `set "BASE=${mock.url}"`)
    .replace(/set "TOKEN=[^"]*"/, `set "TOKEN=${token}"`);
  writeFileSync(bat, src);
  const inputFile = join(dir, "input.txt");
  writeFileSync(inputFile, input.join("\r\n") + "\r\n");
  // stdin is a real file handle — the same as `start-test.bat < input.txt`, with no cmd quoting rules involved.
  const stdin = openSync(inputFile, "r");
  const child = spawn("cmd.exe", ["/d", "/c", bat], { stdio: [stdin, "pipe", "pipe"], cwd: dir });
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const timer = setTimeout(() => child.kill(), 120000);
  return new Promise((ok) => child.on("close", (code) => {
    clearTimeout(timer);
    closeSync(stdin);
    ok({ code, out, err, dir, all: `--- stdout ---\n${out}\n--- stderr ---\n${err}` });
  }));
}

test("menu shows all four status lines from the API", { skip: !WIN && "Windows only" }, async () => {
  const r = await runBat(["0"]);
  assert.match(r.out, /Status : online/, r.all);
  assert.match(r.out, /Address: amber-creeper\.joinmc\.link/, r.all);
  assert.match(r.out, /Type\s+: paper 1\.21\.1/, r.all);
  assert.match(r.out, /Players: 2\/20/, r.all);
});

test("refresh then exit consumes exactly two menu inputs", { skip: !WIN && "Windows only" }, async () => {
  const r = await runBat(["4", "0"]);
  assert.equal((r.out.match(/Select an option/g) || []).length, 2, r.all);
});

test("stop sends POST /stop and shows the reply", { skip: !WIN && "Windows only" }, async () => {
  const r = await runBat(["2", "k0"]); // "k" is the key for pause, then 0 exits
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /OK stopping/, r.all);
  assert.ok(mock.requests.some((q) => q.method === "POST" && q.path === `/api/launcher/${TOKEN}/stop`));
});

test("start on an online server says it's already online", { skip: !WIN && "Windows only" }, async () => {
  const r = await runBat(["1", "0"]);
  assert.match(r.out, /Server is already online!/, r.all); // the ! survives delayed expansion
});

test("server replies are shown as text, never run as commands", { skip: !WIN && "Windows only" }, async () => {
  const r = await runBat(["2", "k0"], EVIL_TOKEN); // status (menu) + stop reply, both hostile
  assert.equal(r.code, 0, r.all);
  assert.equal(existsSync(join(r.dir, "pwned.txt")) || existsSync(join(r.dir, "pwned2.txt")), false, r.all);
  assert.match(r.out, /Address: x & echo PWNED>pwned\.txt \| echo PWNED2>pwned2\.txt %PATH%/, r.all);
  assert.match(r.out, /OK x & echo PWNED/, r.all);
});

test("the address of a server that came online is shown and copied as text, never run", { skip: !WIN && "Windows only" }, async () => {
  const r = await runBat(["1", "k0"], EVIL_ONLINE_TOKEN); // start, wait until online, a key for pause, exit
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /SERVER IS ONLINE!/, r.all);
  assert.match(r.out, /paste in MC!/, r.all);
  assert.match(r.out, /Address: x & echo PWNED>pwned3\.txt & rem/, r.all);
  assert.equal(existsSync(join(r.dir, "pwned3.txt")), false, r.all);
});

test("typing quotes or & at the menu prompt neither crashes nor runs anything", { skip: !WIN && "Windows only" }, async () => {
  const r = await runBat(['" & echo PWNED>typed.txt & "', "0"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /Invalid option/, r.all);
  assert.equal(existsSync(join(r.dir, "typed.txt")), false, r.all);
});

test("launcher-template.bat never expands a server reply with %var%", () => {
  const text = readFileSync(TEMPLATE, "utf-8");
  for (const v of ["_S1", "_S2", "_S3", "_S4", "STATUS", "REPLY", "ST", "_A", "CHOICE"]) assert.doesNotMatch(text, new RegExp(`%${v}%`), v);
  assert.equal(text.split("\n").length, text.split("\r\n").length, "every line ends in CRLF");
});

test("launcher-template.bat carries the same fixes as the CraftHost dashboard launcher", () => {
  const text = readFileSync(TEMPLATE, "utf-8");
  const lines = text.split("\r\n");
  assert.ok(lines.some((l) => l.includes('if /i "!STATUS!"=="starting"')), "a server that is still starting is named, not started twice");
  assert.match(text, /set \/a MAXTRIES=60/);
  assert.match(text, /if \/i "!START_REPLY:~0,11!"=="OK building" set \/a MAXTRIES=180/, "a first Spigot build gets 15 min, not 5");
  assert.ok(!text.includes("GTR 60 "), "no hard-coded 60-try limit");
  assert.ok(lines.includes(":read_status"), "status is read through one helper that checks the file exists");
  assert.match(text, /if exist "%STATUS_FILE%" for \/f/);
  assert.match(text, /if \/i "!STATUS!"=="offline" \(echo  Server is already offline\./);
  assert.match(text, /if \/i "!STATUS!"=="offline" \(echo  Server is offline - start it first\./);
  assert.match(text, /if not defined STOP_REPLY set "STOP_REPLY=ERROR no reply from CraftHost"/);
  assert.match(text, /if not defined RESTART_REPLY set "RESTART_REPLY=ERROR no reply from CraftHost"/);
});

for (const f of ["Minecraft-Server.bat", "Minecraft-Server-Start.bat"]) {
  test(`${f} uses pushd (works from a UNC share) and names itself in its hints`, () => {
    const lines = readFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), "latin1").split("\r\n");
    assert.ok(lines.includes('pushd "%~dp0"'), "pushd maps a network share; cd /d fails on UNC paths");
    assert.ok(!lines.includes('cd /d "%~dp0"'));
    assert.ok(lines.some((l) => l.includes('double-click "%~nx0" in the extracted folder')), "the missing-file hint names this file, not its sibling");
    assert.ok(lines.some((l) => l.includes('double-click "%~nx0" again')), "the after-install hint names this file");
  });
}

// Minecraft-Server.bat: the double-click menu for a server on this PC.
const LOCAL_BAT = fileURLToPath(new URL("../Minecraft-Server.bat", import.meta.url));
const MC_LOCAL = fileURLToPath(new URL("../mc-local.mjs", import.meta.url));

test("Minecraft-Server.bat opens the mc-local menu and makes a server folder", { skip: !WIN && "Windows only" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcbat-"));
  writeFileSync(join(dir, "Minecraft-Server.bat"), readFileSync(LOCAL_BAT));
  writeFileSync(join(dir, "mc-local.mjs"), readFileSync(MC_LOCAL));
  const inputFile = join(dir, "input.txt");
  writeFileSync(inputFile, "n\r\n7\r\n2048\r\n\r\n\r\n\r\n\r\n0\r\n"); // no first-run setup, RAM, port, backup every, Enter, exit
  const stdin = openSync(inputFile, "r");
  const child = spawn("cmd.exe", ["/d", "/c", join(dir, "Minecraft-Server.bat")], { stdio: [stdin, "pipe", "pipe"], cwd: dir });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise((ok) => child.on("close", ok));
  closeSync(stdin);
  assert.equal(code, 0, out);
  assert.match(out, /MINECRAFT SERVER/, out);
  assert.equal(JSON.parse(readFileSync(join(dir, "server", "mc-local.json"), "utf-8")).ram_mb, 2048, out);
});

// Folder names cmd.exe scripts trip over: spaces, "(1)" from a browser download, & % ! ^ ; , =, and non-English
// (Arabic) user names. The menu must open and save settings in each.
for (const name of ["Minecraft Server (1)", "Tom & Jerry's 100% server!", "خادم ماينكرافت", "a^b;c,d=e"]) {
  test(`Minecraft-Server.bat works from a folder named ${JSON.stringify(name)}`, { skip: !WIN && "Windows only" }, async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "mcbatname-")), name);
    mkdirSync(dir);
    writeFileSync(join(dir, "Minecraft-Server.bat"), readFileSync(LOCAL_BAT));
    writeFileSync(join(dir, "mc-local.mjs"), readFileSync(MC_LOCAL));
    const inputFile = join(dir, "..", "input.txt");
    writeFileSync(inputFile, "n\r\n7\r\n1536\r\n\r\n\r\n\r\n\r\n0\r\n"); // no first-run setup; RAM 1536; exit
    const stdin = openSync(inputFile, "r");
    // Started the way a double-click starts it: cmd /c ""<path>"". Plain `cmd /c <path>` is not that — cmd
    // drops the quotes when the path holds & or ^ and then runs the pieces as separate commands.
    const child = spawn("cmd.exe", ["/d", "/s", "/c", `""${join(dir, "Minecraft-Server.bat")}""`], { stdio: [stdin, "pipe", "pipe"], cwd: dir, windowsVerbatimArguments: true });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const code = await new Promise((ok) => child.on("close", ok));
    closeSync(stdin);
    assert.equal(code, 0, out);
    assert.match(out, /MINECRAFT SERVER/, out);
    assert.equal(JSON.parse(readFileSync(join(dir, "server", "mc-local.json"), "utf-8")).ram_mb, 1536, out);
  });
}

test("Minecraft-Server.bat without mc-local.mjs next to it (opened inside a zip) says to extract first", { skip: !WIN && "Windows only" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcbatzip-"));
  writeFileSync(join(dir, "Minecraft-Server.bat"), readFileSync(LOCAL_BAT));
  const inputFile = join(dir, "input.txt");
  writeFileSync(inputFile, "k"); // the key for pause
  const stdin = openSync(inputFile, "r");
  const child = spawn("cmd.exe", ["/d", "/c", join(dir, "Minecraft-Server.bat")], { stdio: [stdin, "pipe", "pipe"], cwd: dir });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const code = await new Promise((ok) => child.on("close", ok));
  closeSync(stdin);
  assert.equal(code, 1, out);
  assert.match(out, /mc-local\.mjs is missing/);
  assert.match(out, /Extract All/);
});

test("Minecraft-Server-Start.bat has CRLF line endings too", () => {
  const text = readFileSync(fileURLToPath(new URL("../Minecraft-Server-Start.bat", import.meta.url)), "latin1");
  assert.equal(text.split("\n").length, text.split("\r\n").length, "every line ends in CRLF");
});

test("Minecraft-Server.bat has CRLF line endings (cmd.exe misreads LF-only labels)", () => {
  const text = readFileSync(LOCAL_BAT, "latin1");
  assert.equal(text.split("\n").length, text.split("\r\n").length, "every line ends in CRLF");
});
