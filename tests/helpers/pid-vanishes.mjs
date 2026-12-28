// Preload (node --import): the server deletes its pid file at the worst moment — just before read number
// PID_VANISHES_AT, after any check that it exists. A closing server does this to a `stop` that is watching it.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";

const real = fs.readFileSync;
let reads = 0;
fs.readFileSync = (path, ...rest) => {
  if (basename(String(path)) === process.env.PID_FILE && ++reads === Number(process.env.PID_VANISHES_AT)) fs.rmSync(path, { force: true });
  return real(path, ...rest);
};
syncBuiltinESMExports();
