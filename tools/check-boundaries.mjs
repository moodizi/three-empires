// Enforces portability: sim/core/persist must not use platform APIs or import UI/render/platform code.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
const BANNED = [/\bwindow\b/, /\bdocument\b/, /\bnavigator\b/, /\bindexedDB\b/, /\blocalStorage\b/, /\bWorker\b/, /\bcanvas\b/i,
  /\bMath\.random\b/, /\bDate\.now\b/, /\bnew Date\b/, /\bperformance\.now\b/, /\bfetch\(/, /\bsetTimeout\b/, /\bsetInterval\b/, /\brequire\(/];
const BANNED_IMPORTS = /from\s+["'][^"']*\/(ui|render|platform|worker)\b/;
let bad = 0;
function walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { walk(p); continue; }
    if (!p.endsWith(".ts")) continue;
    readFileSync(p, "utf8").split("\n").forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, "").replace(/\/\*.*?\*\//g, "");
      for (const re of BANNED) if (re.test(code)) { console.error(`${p}:${i + 1}: banned API ${re}`); bad++; }
      if (BANNED_IMPORTS.test(code)) { console.error(`${p}:${i + 1}: banned import`); bad++; }
    });
  }
}
for (const d of ["src/core", "src/sim", "src/persist"]) walk(d);
if (bad) { console.error(`\n${bad} boundary violation(s)`); process.exit(1); }
console.log("boundaries OK: core/sim/persist are platform-free");
