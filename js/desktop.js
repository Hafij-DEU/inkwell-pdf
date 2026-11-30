// Inkwell PDF desktop app (Tauri): file access through the app's own Rust commands.
// D is null in the browser extension, so every caller checks it first.

const T = globalThis.__TAURI__;

const tauriD = T?.core?.invoke ? {
  /** Bytes of a .pdf/.xopp file. */
  async read(path) {
    return new Uint8Array(await T.core.invoke("read_file", { path }));
  },
  /** Replace a .pdf/.xopp file. expectSize: refuse when the file on disk has another size (changed by another program). */
  async write(path, bytes, expectSize = null) {
    const headers = { "x-path": encodeURIComponent(path) };
    if (expectSize != null) headers["x-expect"] = String(expectSize);
    await T.core.invoke("write_file", bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { headers });
  },
  size(path) {
    return T.core.invoke("file_size", { path });
  },
  /** Files given on the command line ("Open with Inkwell PDF"). */
  startupFiles() {
    return T.core.invoke("startup_files");
  },
  async pickOpen() {
    const r = await T.dialog.open({ multiple: true, filters: [{ name: "PDF or Xournal++ notes", extensions: ["pdf", "xopp"] }] });
    return r == null ? [] : [].concat(r).map((p) => (typeof p === "string" ? p : p.path));
  },
  async pickSave(name, ext, startPath = null) {
    const dir = startPath ? startPath.replace(/[^/\\]*$/, "") : "";
    const p = await T.dialog.save({ defaultPath: dir + name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (!p) return null;
    return new RegExp(`\\.${ext}$`, "i").test(p) ? p : `${p}.${ext}`;
  },
  /** Files dropped on the window. */
  onDrop(fn) {
    T.event.listen("tauri://drag-drop", (e) => fn(e.payload?.paths || []));
  },
  /** Files opened from the file manager while this window runs ("tab" mode hands them here). */
  onOpenPaths(fn) {
    T.event.listen("open-paths", (e) => fn(e.payload || []));
  },
  /** Where new PDFs open: "tab", "window" or "replace" (kept for the next launch too). */
  setOpenMode(mode) {
    return T.core.invoke("set_open_mode", { mode });
  },
  /** Opens the PDFs in a new window. */
  newWindow(paths) {
    return T.core.invoke("new_window", { paths });
  },
  /** GNOME light/dark + accent and Harbor Settings' glass, as key → value. */
  look() {
    return T.core.invoke("look");
  },
  /** Each tab has its own web view: show this one (the others stay alive, hidden). */
  webUse(id) {
    return T.core.invoke("web_use", { id });
  },
  webClose(id) {
    return T.core.invoke("web_close", { id });
  },
  openExternal(url) {
    return T.core.invoke("open_external", { url });
  },
  /** Installed font families. */
  listFonts() {
    return T.core.invoke("list_fonts");
  },
  /** TrueType/OpenType bytes of an installed family, or null. */
  async fontFile(family, bold = false, italic = false) {
    try { return new Uint8Array(await T.core.invoke("font_file", { family, bold, italic })); } catch { return null; }
  },
  // ---- Web AI panel: a second web view over the sidebar (rect = CSS pixels of this page) ----
  webOpen(url, r) {
    return T.core.invoke("web_open", { url, x: r.x, y: r.y, w: r.width, h: r.height });
  },
  webPlace(r, visible) {
    return T.core.invoke("web_place", { x: r.x, y: r.y, w: r.width, h: r.height, visible });
  },
  webUrl() {
    return T.core.invoke("web_url");
  },
  /** Run JS in the site; returns its value (null when it failed). */
  async webEval(js) {
    try { const r = await T.core.invoke("web_eval", { js }); return r ? JSON.parse(r) : null; } catch { return null; }
  },
  onWebSave(fn) {
    T.event.listen("web-save", () => fn());
  },
} : null;

// ---- Android app (com.hafij.inkwell): the same calls through the Java bridge "InkwellAndroid".
// Files are Android documents; their paths look like /saf/<encoded address>/<name>.pdf.
const A = globalThis.InkwellAndroid;
let seq = 0;
const waiting = new Map();
/** A[fn](id, ...args); Java answers later with __inkwellA.done(id, ok, value). */
const callAs = (id, fn, ...args) => new Promise((res, rej) => {
  waiting.set(id, { res, rej });
  try { A[fn](id, ...args); } catch (e) { waiting.delete(id); rej(e); }
});
const call = (fn, ...args) => callAs("c" + ++seq, fn, ...args);
const handlers = { drop: null, save: null };
if (A) {
  globalThis.__inkwellA = {
    done(id, ok, value) {
      const w = waiting.get(id);
      if (!w) return;
      waiting.delete(id);
      if (ok) w.res(value); else w.rej(new Error(String(value)));
    },
    drop(paths) { handlers.drop?.(paths || []); },
    save() { handlers.save?.(); },
  };
}
const b64 = (u8) => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};

const px = (r) => { const k = globalThis.devicePixelRatio || 1; return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * k)); };

const androidD = A ? {
  android: true,
  async read(path) {
    const r = await fetch("/__file?p=" + encodeURIComponent(path));
    if (!r.ok) throw new Error(r.status === 404 ? "not found" : "could not read the file");
    return new Uint8Array(await r.arrayBuffer());
  },
  async write(path, bytes, expectSize = null) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const id = "w" + ++seq;
    A.writeBegin(id);
    const CH = 3 * 1024 * 1024;
    for (let i = 0; i < u8.length; i += CH) A.writeChunk(id, b64(u8.subarray(i, i + CH)));
    await callAs(id, "writeCommit", path, expectSize == null ? "" : String(expectSize));
  },
  size(path) {
    const n = A.size(path);
    return Promise.resolve(n >= 0 ? n : null);
  },
  startupFiles() {
    return Promise.resolve(JSON.parse(A.startupFiles() || "[]"));
  },
  async pickOpen() { return JSON.parse((await call("pickOpen")) || "[]"); },
  async pickSave(name, ext) { return (await call("pickSave", name, ext)) || null; },
  onDrop(fn) { handlers.drop = fn; },
  openExternal(url) { A.openExternal(url); return Promise.resolve(); },
  listFonts() { return Promise.resolve(JSON.parse(A.listFonts() || "[]")); },
  async fontFile(family) {
    try {
      const r = await fetch("/__font?f=" + encodeURIComponent(family));
      return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
    } catch { return null; }
  },
  // The Java side places the site's view in device pixels.
  webOpen(url, r) { const q = px(r); A.webOpen(url, q[0], q[1], q[2], q[3]); return Promise.resolve(); },
  webPlace(r, visible) { const q = px(r); A.webPlace(q[0], q[1], q[2], q[3], !!visible); return Promise.resolve(); },
  webUrl() { return Promise.resolve(A.webUrl() || null); },
  async webEval(js) {
    try { const r = await call("webEval", js); return r ? JSON.parse(r) : null; } catch { return null; }
  },
  onWebSave(fn) { handlers.save = fn; },
} : null;

export const D = tauriD || androidD;

export const fileUrl = (path) => "file://" + path.split("/").map(encodeURIComponent).join("/");
export const urlPath = (url) => decodeURIComponent(new URL(url).pathname);
export const baseName = (path) => path.split(/[/\\]/).pop();
