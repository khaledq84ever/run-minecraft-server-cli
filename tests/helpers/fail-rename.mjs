// Preload (node --import) that makes the FIRST move of a folder onto FAIL_RENAME_TO (e.g. "world_nether") fail with
// EPERM, the way Windows refuses while Explorer or another program briefly holds that folder. Later moves (the
// rollback putting things back) work.
import fs from "node:fs";
import { sep } from "node:path";
import { syncBuiltinESMExports } from "node:module";

const target = process.env.FAIL_RENAME_TO;
const original = fs.renameSync;
let failed = false;
fs.renameSync = (from, to) => {
  if (target && !failed && String(to).endsWith(sep + target)) {
    failed = true;
    throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: "EPERM" });
  }
  return original(from, to);
};
syncBuiltinESMExports(); // so `import { renameSync } from "fs"` sees it too
