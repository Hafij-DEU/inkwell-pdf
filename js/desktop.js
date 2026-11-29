// Inkwell PDF desktop app (Tauri): file access through the app's own Rust commands.
// D is null in the browser extension, so every caller checks it first.

const T = globalThis.__TAURI__;

export const D = T?.core?.invoke ? {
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
  openExternal(url) {
    return T.core.invoke("open_external", { url });
  },
} : null;

export const fileUrl = (path) => "file://" + path.split("/").map(encodeURIComponent).join("/");
export const urlPath = (url) => decodeURIComponent(new URL(url).pathname);
export const baseName = (path) => path.split(/[/\\]/).pop();
