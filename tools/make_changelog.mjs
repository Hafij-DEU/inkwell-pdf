// CHANGELOG.md -> js/changelog.js (the last 4 releases, shipped inside the app).
//   node tools/make_changelog.mjs            write js/changelog.js
//   node tools/make_changelog.mjs notes 0.8.12   release notes: that version and the two before it
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (p) => fileURLToPath(new URL("../" + p, import.meta.url));

export function parse(md) {
  const out = [];
  for (const line of md.split(/\r?\n/)) {
    const h = /^## (\d+\.\d+\.\d+) - (\d{4}-\d\d-\d\d)$/.exec(line);
    if (h) { out.push({ version: h[1], date: h[2], changes: [] }); continue; }
    const c = /^- (New|Improved|Fixed|Removed): (.+)$/.exec(line);
    if (c && out.length) out.at(-1).changes.push({ type: c[1], text: c[2] });
    else if (out.length && line.trim()) throw new Error("CHANGELOG.md: cannot read line: " + line);
  }
  return out;
}
export const moduleText = (md) => "// Made from CHANGELOG.md by tools/make_changelog.mjs. Do not edit.\nexport const RELEASES = " + JSON.stringify(parse(md).slice(0, 4), null, 2) + ";\n";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const md = readFileSync(at("CHANGELOG.md"), "utf8");
  if (process.argv[2] === "notes") {
    const all = parse(md), i = all.findIndex((r) => r.version === process.argv[3]);
    if (i < 0) { console.error("CHANGELOG.md has no entry for " + process.argv[3]); process.exit(1); }
    console.log(all.slice(i, i + 3).map((r) => `## ${r.version} (${r.date})\n${r.changes.map((c) => `- **${c.type}:** ${c.text}`).join("\n")}`).join("\n\n"));
  } else writeFileSync(at("js/changelog.js"), moduleText(md));
}
