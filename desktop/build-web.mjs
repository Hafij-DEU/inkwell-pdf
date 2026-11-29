// Copies the extension's viewer into dist/ for the desktop app (no bundler needed).
import { cpSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const out = join(here, "dist");
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const f of ["viewer.html", "css", "js", "vendor", "icons"]) {
  cpSync(join(root, f), join(out, f), { recursive: true, filter: (p) => !p.endsWith(".map") && !p.endsWith("webai-bridge.js") });
}
console.log("web files copied to", out);
