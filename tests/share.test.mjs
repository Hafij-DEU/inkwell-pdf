import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { pdfName, shareActions, canShareFiles } from "../js/share.js";
import { startState, tagsOn, NEW_FOR, VERSION } from "../js/whatsnew.js";
import { parse, moduleText } from "../tools/make_changelog.mjs";

const share = createRequire(import.meta.url)("../desktop/electron/share.cjs");
const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const PDF = Buffer.from("%PDF-1.7\n%%EOF");
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "inkwell-share-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test("share names always end in .pdf and hold no path", () => {
  assert.equal(pdfName("a/b:c"), "a_b_c.pdf");
  assert.equal(pdfName("Notes.PDF"), "Notes.PDF");
  assert.equal(share.safeName("../../etc/passwd"), "passwd.pdf");
  assert.equal(share.safeName("..pdf"), "document.pdf");
  assert.equal(share.safeName("ünite #1%.pdf"), "ünite #1%.pdf");
  assert.ok(Buffer.byteLength(share.safeName("ü".repeat(400))) <= 204);
});

test("every platform offers at least one way to share", () => {
  assert.deepEqual(shareActions({ desktop: {} }), ["email", "copy", "folder", "save"]);
  assert.deepEqual(shareActions({ desktop: {}, windows: true }), ["copy", "folder", "save"]);
  assert.deepEqual(shareActions({ webShare: true }), ["apps", "save"]);
  assert.deepEqual(shareActions({ url: "https://x.org/a.pdf" }), ["link", "save"]);
  assert.deepEqual(shareActions({ url: "file:///a.pdf" }), ["save"]);
  assert.equal(canShareFiles({}), false);
  assert.equal(canShareFiles({ share() {}, canShare: () => true }), true);
});

test("desktop share hands over a private copy", async (t) => {
  const dir = tmp(t), calls = [];
  const s = share.create({
    dir, platform: "linux", exec: async (...a) => { calls.push(a); },
    ClipboardItem: class { constructor(d) { this.d = d; } }, clipboard: { write: async ([i]) => calls.push([i.d]) }, shell: { showItemInFolder: (f) => calls.push(["folder", f]) },
  });
  await s("my #1.pdf", PDF, "copy");
  await s("my #1.pdf", PDF, "email");
  await s("my #1.pdf", PDF, "folder");
  const file = calls[2][1];
  assert.deepEqual(fs.readFileSync(file), PDF);
  const uris = calls[0][0]["text/uri-list"], gnome = Object.values(calls[0][0])[1];
  assert.match(gnome, /^copy\nfile:/);
  assert.match(uris, /^file:\/\/.*my%20%231\.pdf\r\n$/);
  assert.equal(calls[1][0], "xdg-email");
  assert.equal(path.basename(calls[1][1][1]), "my #1.pdf");
  assert.ok(pathToFileURL(file).href.startsWith(pathToFileURL(dir).href));
  await assert.rejects(s("a.pdf", Buffer.from("hello"), "copy"), /not a PDF/);
  await assert.rejects(s("a.pdf", PDF, "run"), /unknown share action/);
});

test("Windows copy keeps the file name out of the command", async (t) => {
  let call;
  const s = share.create({ dir: tmp(t), platform: "win32", exec: async (...a) => { call = a; }, clipboard: {}, shell: {} });
  await s("$(calc).pdf", PDF, "copy");
  assert.ok(!call[1].join(" ").includes("calc"));
  assert.equal(path.basename(call[2].INKWELL_SHARE_FILE), "$(calc).pdf");
});

test("shared copies are removed after a day", (t) => {
  const dir = tmp(t), a = share.put(dir, "a.pdf", PDF), b = share.put(dir, "b.pdf", PDF);
  fs.utimesSync(path.dirname(a), new Date(0), new Date(0));
  share.clean(dir);
  assert.equal(fs.existsSync(a), false);
  assert.equal(fs.existsSync(b), true);
});

test("changelog: generated file is current and every version matches", () => {
  const md = read("CHANGELOG.md");
  assert.equal(read("js/changelog.js"), moduleText(md), "run node tools/make_changelog.mjs");
  assert.equal(parse(md)[0].version, VERSION);
  assert.equal(JSON.parse(read("manifest.json")).version, VERSION);
  assert.equal(JSON.parse(read("desktop/package.json")).version, VERSION);
  assert.ok(read("android/app/build.gradle").includes(`versionName '${VERSION}'`));
});

test("What's new opens once after an update, not on a new install", () => {
  assert.deepEqual(startState({ seen: null, introSeen: false }), { changed: true, show: false });
  assert.deepEqual(startState({ seen: null, introSeen: true }), { changed: true, show: true });
  assert.deepEqual(startState({ seen: "0.0.1", introSeen: true }), { changed: true, show: true });
  assert.deepEqual(startState({ seen: VERSION, introSeen: true }), { changed: false, show: false });
  assert.equal(tagsOn(1000, 1000 + NEW_FOR - 1), true);
  assert.equal(tagsOn(1000, 1000 + NEW_FOR), false);
});
