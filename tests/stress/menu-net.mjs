// [5] install (each type, latest) and [8] java through the real menu, with real downloads (~150 MB each).
//   npm run stress:net            # 3 runs: paper, vanilla, fabric — be kind to the download hosts
//   node tests/stress/menu-net.mjs 4
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const CLI = fileURLToPath(new URL("../../mc-local.mjs", import.meta.url));
const RUNS = Number(process.argv[2] || 3);
const waitFor = (get, re, ms) => new Promise((ok, fail) => { const end = Date.now() + ms; const p = () => re.test(get()) ? ok() : Date.now() > end ? fail(new Error(`timeout ${re}\n${get().slice(-600)}`)) : setTimeout(p, 100); p(); });
async function once(typeIdx, typeName) {
  const dir = join(mkdtempSync(join(tmpdir(), "menunet-")), "server");
  const m = spawn(process.execPath, [CLI, "menu", "--dir", dir], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1" } });
  let out = ""; m.stdout.on("data", (d) => (out += d)); m.stderr.on("data", (d) => (out += d));
  const exited = new Promise((ok) => m.on("exit", ok));
  const send = (s) => m.stdin.write(s + "\n");
  await waitFor(() => out, /Set up the newest/, 20000); send("n"); // [5]/[8] are driven below
  await waitFor(() => out, /Choose 0-9: $/, 20000);
  let i = out.length; send("5");
  await waitFor(() => out.slice(i), /Server type \[1\]/, 10000); send(String(typeIdx));
  await waitFor(() => out.slice(i), /Minecraft version/, 10000); send(""); // latest
  await waitFor(() => out.slice(i), /Downloaded [\d.]+ MB|already installed and up to date|Error/, 300000);
  if (/Error/.test(out.slice(i))) throw new Error(out.slice(i));
  // offerJava: when PATH's java is too old for the latest version, the menu offers a download
  await waitFor(() => out.slice(i), /Download Java \d+ into this folder now|Press Enter/, 30000);
  if (/Download Java/.test(out.slice(i))) { send("y"); await waitFor(() => out.slice(i), /Java \d+ (ready|.*already installed)|Error/, 600000); }
  await waitFor(() => out.slice(i), /Press Enter/, 30000);
  i = out.length; send(""); await waitFor(() => out.slice(i), /Choose 0-9: $/, 20000);
  const cfg = JSON.parse(readFileSync(join(dir, "mc-local.json"), "utf-8"));
  if (cfg.type !== typeName || !existsSync(join(dir, "server.jar")) || statSync(join(dir, "server.jar")).size < 100000) throw new Error("install result " + JSON.stringify(cfg));
  if (!/✓/.test(out.slice(i))) throw new Error("menu doesn't show Java ✓ after setup:\n" + out.slice(i, i + 600));
  // [8] java again through the menu: explicit version prompt, Enter = recommended
  i = out.length; send("8");
  await waitFor(() => out.slice(i), /Java version \[(\d+)\]/, 10000); send("");
  await waitFor(() => out.slice(i), /Java \d+ (ready|.*already installed)|Error/, 600000);
  if (/Error/.test(out.slice(i))) throw new Error(out.slice(i));
  await waitFor(() => out.slice(i), /Press Enter/, 10000);
  send(""); send("0");
  if ((await exited) !== 0) throw new Error("exit code");
  return `${typeName} ${cfg.version} java=${cfg.java.split("/")[1]}`;
}
const types = ["paper", "vanilla", "fabric", "purpur"];
let pass = 0, fail = 0;
for (let k = 0; k < RUNS; k++) {
  const t = k % 4;
  try { console.log(`ok   #${k + 1}`, await once(t + 1, types[t])); pass++; } catch (e) { console.log(`FAIL #${k + 1} ${types[t]}:`, e.message.slice(0, 900)); fail++; }
}
console.log(`install+java via menu: ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
