import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const { create, pick, newer } = createRequire(import.meta.url)("../desktop/electron/update.cjs");

const OWN = "https://github.com/Hafij-DEU/inkwell-pdf/releases/download/v1.10.0/inkwell-pdf_1.10.0_amd64.deb";
const release = (url = OWN, digest = "sha256:" + "A".repeat(64)) => ({ tag_name: "v1.10.0", body: "## New\n- **One** `thing`\ntext", assets: [{ browser_download_url: url, digest }] });
const answer = (data) => ({ ok: true, json: async () => data, arrayBuffer: async () => new TextEncoder().encode("not the package").buffer });
const make = (t, o) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-update-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  return create({ file: path.join(dir, "update.json"), version: "1.9.0", canInstall: () => true, ...o });
};

test("versions are compared as numbers", () => {
  assert.ok(newer("1.10.0", "1.9.9"));
  assert.ok(!newer("1.10.0", "1.10.0") && !newer("1.9.0", "1.10.0") && !newer("", "1.0.0"));
});
test("only a package of this app with a checksum is taken", () => {
  assert.equal(pick(release()).deb, OWN);
  assert.deepEqual(pick(release()).notes, ["One thing"]);
  assert.equal(pick(release("https://example.com/x_amd64.deb")).deb, "");
  assert.equal(pick(release(OWN, null)).deb, "");
});
test("asks once a day, GitHub after the server, and respects skip and off", async (t) => {
  let time = 1e12; const asked = [];
  const u = make(t, { now: () => time, fetch: async (url) => { asked.push(url); if (url.includes("workers.dev")) throw new Error("down"); return answer(release()); } });
  assert.equal((await u.check(false)).version, "1.10.0");
  assert.equal(asked.length, 2);
  assert.ok(asked[1].startsWith("https://api.github.com/"));
  assert.equal(await u.check(false), null);
  assert.equal(asked.length, 2);
  time += 25 * 3600e3;
  u.skip();
  assert.equal(await u.check(false), null);
  assert.equal((await u.check(true)).version, "1.10.0");
  time += 25 * 3600e3;
  u.setEnabled(false);
  const before = asked.length;
  assert.equal(await u.check(false), null);
  assert.equal(asked.length, before);
});
test("a download with another checksum is not installed", async (t) => {
  const u = make(t, { fetch: async () => answer(release()) });
  await u.check(true);
  await assert.rejects(u.install(), /checksum/);
});
