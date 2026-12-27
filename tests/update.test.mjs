import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
const { create, pick, newer } = createRequire(import.meta.url)("../desktop/electron/update.cjs");

const OWN = "https://github.com/Hafij-DEU/inkwell-pdf/releases/download/v1.10.0/inkwell-pdf_1.10.0_amd64.deb";
const release = (url = OWN, digest = "sha256:" + "A".repeat(64)) => ({ tag_name: "v1.10.0", body: "## New\n- **One** `thing`\ntext", assets: [{ browser_download_url: url, digest }] });
const answer = (data) => ({ ok: true, json: async () => data });
const download = (text) => new Response(text, { headers: { "content-length": String(text.length) } });
const make = (t, o) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-update-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  return create({ file: path.join(dir, "update.json"), version: "1.9.0", canInstall: () => true, platform: "linux", tmp: dir, ...o });
};

test("versions are compared as numbers", () => {
  assert.ok(newer("1.10.0", "1.9.9"));
  assert.ok(!newer("1.10.0", "1.10.0") && !newer("1.9.0", "1.10.0") && !newer("", "1.0.0"));
});
test("only a package of this app with a checksum is taken", () => {
  assert.equal(pick(release()).file, OWN);
  assert.deepEqual(pick(release()).notes, ["One thing"]);
  assert.equal(pick(release("https://example.com/x_amd64.deb")).file, "");
  assert.equal(pick(release(OWN, null)).file, "");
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
test("each system gets its own package", () => {
  const exe = OWN.replace("_1.10.0_amd64.deb", "-1.10.0-setup.exe");
  assert.equal(pick(release(exe), "win32").file, exe);
  assert.equal(pick(release(exe), "linux").file, "");
  assert.equal(pick(release(OWN), "win32").file, "");
  assert.equal(pick(release(OWN), "darwin").file, "");
});
test("a download with another checksum is not installed", async (t) => {
  for (const [platform, url] of [["linux", OWN], ["win32", OWN.replace("_1.10.0_amd64.deb", "-1.10.0-setup.exe")]]) {
    const u = make(t, { platform, fetch: async (at) => at === url ? download("not the package") : answer(release(url)) });
    assert.equal((await u.check(true)).installable, true);
    await assert.rejects(u.install(), /checksum/);
    let started = 0;
    u.runSetup(() => { started++; });
    assert.equal(started, 0);
  }
});
test("Windows: the checked setup starts once, with its own name", async (t) => {
  const url = OWN.replace("_1.10.0_amd64.deb", "-1.10.0-setup.exe"), text = "the setup";
  const digest = "sha256:" + createHash("sha256").update(text).digest("hex");
  const u = make(t, { platform: "win32", fetch: async (at) => at === url ? download(text) : answer(release(url, digest)) });
  await u.check(true);
  const seen = [], started = [];
  assert.equal(await u.install((p) => seen.push(p)), "setup");
  assert.equal(seen.at(-1), 100);
  const start = (file, args) => { started.push([path.basename(file), fs.readFileSync(file, "utf8"), args]); return { unref() {} }; };
  u.runSetup(start); u.runSetup(start);
  assert.deepEqual(started, [["inkwell-pdf-1.10.0-setup.exe", text, ["--updated"]]]);
  await u.install(); // removes the folder of the one before
});
