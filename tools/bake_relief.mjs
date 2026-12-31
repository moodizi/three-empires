// Bakes the shaded-relief and coastal-shelf layers into web/data/relief.png and shelf.png so phones decode an image instead of computing it.
// Uses the renderer's own code (exportRelief) in headless Chromium so the baked layer equals the computed one.
// Usage: PLAYWRIGHT_PATH=/path/to/node_modules/playwright node tools/bake_relief.mjs   (run `npm run build:web` before and again after, to restamp the service worker)
import { createRequire } from "node:module"; import { writeFileSync, createReadStream, existsSync, statSync } from "node:fs"; import { createServer } from "node:http"; import { createHash } from "node:crypto"; import { extname, join } from "node:path";
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH ?? "playwright");
const root = new URL("../web/", import.meta.url).pathname, mime = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css", ".png": "image/png", ".bin": "application/octet-stream", ".webmanifest": "application/json" };
const srv = createServer((q, r) => { const f = join(root, q.url.split("?")[0] === "/" ? "index.html" : decodeURIComponent(q.url.split("?")[0])); if (!existsSync(f) || !statSync(f).isFile()) { r.writeHead(404).end(); return; } r.writeHead(200, { "content-type": mime[extname(f)] ?? "application/octet-stream" }); createReadStream(f).pipe(r); });
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok)); const port = srv.address().port;
const b = await chromium.launch(), p = await b.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
await p.goto(`http://127.0.0.1:${port}/?nobaked`); await p.waitForSelector("#loading", { state: "detached" });
const out = await p.evaluate(() => window.__threeEmpires.renderer.exportRelief()); await b.close(); srv.close();
for (const [k, f] of [["relief", "relief.png"], ["shelf", "shelf.png"]]) { const buf = Buffer.from(out[k].split(",")[1], "base64"); writeFileSync(new URL(f, new URL("data/", new URL("../web/", import.meta.url))), buf); console.log(f, buf.length, "bytes sha256", createHash("sha256").update(buf).digest("hex").slice(0, 16)); }
