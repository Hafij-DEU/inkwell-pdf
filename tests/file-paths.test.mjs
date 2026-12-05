import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

// Use the desktop bridge that fetchBytes uses, backed by real local file reads.
globalThis.inkwellElectron = { read: (p) => readFile(p) };
const { fileUrl, urlPath, baseName } = await import("../js/desktop.js");
const { fetchBytes } = await import("../js/platform.js");

const cases = [
  ["Windows drive", String.raw`C:\Users\Hafiz\Documents\lecture.pdf`, true],
  ["Windows spaces and reserved characters", String.raw`D:\my notes\ünite #1 100% ? [draft].pdf`, true],
  ["Windows forward slashes", "D:/my notes/lecture.pdf", true],
  ["Windows network share", String.raw`\\server\share\my notes\ünite #1%.pdf`, true],
  ["POSIX", "/home/hafiz/my notes/ünite #1%?.pdf", false],
  ["POSIX literal backslash", String.raw`/home/hafiz/a\b.pdf`, false],
  ["Android document", "/saf/content%3A%2F%2Fdocuments/lecture #1.pdf", false],
];
for (const [name, p, windows] of cases) {
  test(`${name}: URL matches Node and round-trips`, () => {
    const expected = pathToFileURL(p, { windows }).href;
    assert.equal(fileUrl(p), expected);
    const native = fileURLToPath(expected, { windows });
    assert.equal(urlPath(expected), windows ? native.replace(/\\/g, "/") : native);
    assert.equal(fileUrl(urlPath(expected)), expected);
  });
}

const appSource = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
const mainSource = await readFile(new URL("../desktop/electron/main.cjs", import.meta.url), "utf8");
function savingContext(url, xopp = false) {
  const context = vm.createContext({
    S: { url, file: {}, name: "lecture.pdf" }, URL, urlPath, baseName,
    isXo: () => xopp, nativeAvailable: async () => true,
  });
  const local = appSource.slice(appSource.indexOf("function localPath()"), appSource.indexOf("// ---------------------------------------------------------------- save helper"));
  const native = appSource.slice(appSource.indexOf("const nativeHandle ="), appSource.indexOf("/** The original PDF (and its folder)"));
  vm.runInContext(local + native, context);
  return context;
}

for (const [name, p, windows] of cases) {
  test(`${name}: autosave targets the original PDF and sibling Xournal file`, async () => {
    const url = fileUrl(p);
    const expected = urlPath(url);
    const pdfContext = savingContext(url);
    const pdf = await vm.runInContext("linkNative(false)", pdfContext);
    assert.equal(pdf.path, expected);
    assert.equal(pdf.name, baseName(expected));
    assert.equal(windows ? path.win32.isAbsolute(pdf.path) : path.posix.isAbsolute(pdf.path), true);
    const xoContext = savingContext(url, true);
    const xo = await vm.runInContext("linkNative(false)", xoContext);
    assert.equal(xo.path, expected.replace(/\.pdf$/i, ".xopp"));
  });
}

test("Opening a real PDF through fetchBytes reaches the native file path", async () => {
  const dir = await mkdtemp(new URL("./pdf-path-", import.meta.url));
  try {
    const p = path.join(dir, "ünite #1 100% [draft].pdf");
    const bytes = Buffer.from("%PDF-1.4\n% path regression fixture\n%%EOF\n");
    await writeFile(p, bytes);
    assert.deepEqual(Buffer.from(await fetchBytes(fileUrl(p))), bytes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Windows file URLs on the command line resolve to the real document", () => {
  const source = mainSource;
  const argFiles = source.slice(source.indexOf("function argFiles("), source.indexOf("const ownArgs ="));
  const context = vm.createContext({
    path: path.win32, fileURLToPath: (url) => fileURLToPath(url, { windows: true }),
    fs: { realpathSync: (p) => p }, process: { cwd: () => "C:\\app" },
    isDocPath: (p) => path.win32.isAbsolute(p) && /\.(pdf|xopp)$/i.test(p),
  });
  vm.runInContext(argFiles, context);
  const p = String.raw`D:\my notes\ünite #1 100%.pdf`;
  context.argv = [fileUrl(p), fileUrl(String.raw`\\server\share\notes.xopp`)];
  const files = vm.runInContext("argFiles(argv)", context);
  assert.deepEqual(Array.from(files), [p, String.raw`\\server\share\notes.xopp`]);
});

for (const p of [String.raw`D:\my notes\lecture.pdf`, String.raw`\\server\share\lecture.pdf`]) {
  test(`Save as and export pickers use the native path: ${p}`, async () => {
    const context = savingContext(fileUrl(p));
    context.S.pdf = {};
    const starts = [];
    context.D = { pickSave: async (_name, _ext, start) => { starts.push(start); return null; } };
    const saveAs = appSource.slice(appSource.indexOf("async function saveAs()"), appSource.indexOf("/** userAction:"));
    const saveBytes = appSource.slice(appSource.indexOf("async function saveBytes("), appSource.indexOf("// ---------------------------------------------------------------- opening"));
    vm.runInContext(saveAs + saveBytes, context);
    await vm.runInContext("saveAs()", context);
    await vm.runInContext('saveBytes(new Uint8Array(), "lecture.pdf", "application/pdf", "pdf")', context);
    assert.deepEqual(starts, [urlPath(fileUrl(p)), urlPath(fileUrl(p))]);
  });
}
