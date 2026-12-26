// Stamps the service worker with a content hash of everything it caches, so every new build refreshes users' offline copy.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const root = new URL("../web/", import.meta.url);
let sw = readFileSync(new URL("sw.js", root), "utf8");
const list = [...sw.matchAll(/"((?:data\/|icons\/)?[\w.\-]+\.(?:html|css|js|webmanifest|png|json|bin))"/g)].map((m) => m[1]);
const h = createHash("sha256");
for (const f of [...new Set(list)].sort()) h.update(f).update(readFileSync(new URL(f, root)));
const v = h.digest("hex").slice(0, 10);
sw = sw.replace(/const VERSION = "[^"]*";/, `const VERSION = "${v}";`);
writeFileSync(new URL("sw.js", root), sw); console.log("service worker version", v);
