import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { create, pick, newer } from "../js/update-android.js";

const APK = "https://github.com/Hafij-DEU/inkwell-pdf/releases/download/v1.10.0/inkwell-pdf-1.10.0.apk";
const release = (url = APK, digest = "sha256:" + "A".repeat(64), more = {}) => ({ tag_name: "v1.10.0", body: "## New\n- **One** `thing`\ntext", assets: [{ browser_download_url: url, digest }], ...more });
function make(ask, time = { now: 1e12 }) {
  const map = new Map(), installed = [];
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
  const u = create({ version: "1.9.0", ask, install: (...a) => installed.push(a), storage, now: () => time.now });
  return { u, installed, time };
}

test("versions are compared as numbers", () => {
  assert.ok(newer("1.10.0", "1.9.9"));
  assert.ok(!newer("1.10.0", "1.10.0") && !newer("1.9.0", "1.10.0") && !newer("", "1.0.0") && !newer("1.0.0", ""));
});
test("only this app's APK with a checksum is taken", () => {
  assert.deepEqual([pick(release()).url, pick(release()).sha256], [APK, "a".repeat(64)]);
  for (const [url, digest] of [["https://example.com/inkwell-pdf-1.10.0.apk"], [APK.replace("Hafij-DEU", "Other")], [APK, null], [APK, "sha256:12"]]) {
    assert.equal(pick(release(url, digest === undefined ? "sha256:" + "a".repeat(64) : digest)).url, "");
  }
  for (const bad of [null, {}, { tag_name: "v1/.." }, release(APK, "", { draft: true }), release(APK, "", { prerelease: true })]) assert.throws(() => pick(bad));
});
test("asks once a day, GitHub after the server, and respects skip and off", async () => {
  const asked = [];
  const { u, installed, time } = make(async (n) => { asked.push(n); if (n === 0) throw new Error("down"); return JSON.stringify(release()); });
  assert.equal((await u.check(false)).installable, true);
  assert.deepEqual(asked, [0, 1]);
  assert.equal(await u.check(false), null);
  u.install();
  assert.deepEqual(installed, [[APK, "a".repeat(64)]]);
  u.skip();
  time.now += 25 * 3600e3;
  assert.equal(await u.check(false), null);
  assert.equal((await u.check(true)).version, "1.10.0");
  assert.equal(u.daily(), true);
  assert.equal(u.daily(false), false);
  time.now += 25 * 3600e3;
  const before = asked.length;
  assert.equal(await u.check(false), null);
  assert.equal(asked.length, before);
});
test("an offline start does not use up the day", async () => {
  let online = false;
  const { u } = make(async () => { if (!online) throw new Error("offline"); return JSON.stringify(release()); });
  await assert.rejects(u.check(false));
  online = true;
  assert.ok(await u.check(false));
});
test("every call the page makes on the Android bridge exists in Java", () => {
  const read = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
  const page = read("../js/desktop.js"), java = read("../android/app/src/main/java/com/hafij/inkwell/MainActivity.java");
  const names = new Set([...page.matchAll(/\bA\.(\w+)(?:\?\.)?\(/g), ...page.matchAll(/\b(?:call|callAs)\((?:id, )?"(\w{2,})"/g)].map((m) => m[1]));
  assert.ok(names.size > 20);
  assert.deepEqual([...names].filter((n) => !new RegExp(`@JavascriptInterface\\s+public \\w+ ${n}\\(`).test(java)), []);
});
