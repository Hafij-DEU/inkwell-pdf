// The viewer page's bridge to the app (window.inkwellElectron). js/desktop.js wraps it as D.
"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const call = (name, ...a) => ipcRenderer.invoke(name, ...a);
const on = (ch, fn) => ipcRenderer.on(ch, (_e, v) => fn(v));

contextBridge.exposeInMainWorld("inkwellElectron", {
  read: (p) => call("read_file", p),
  write: (p, bytes, expect) => call("write_file", p, bytes, expect),
  size: (p) => call("file_size", p),
  startupFiles: () => call("startup_files"),
  pickOpen: () => call("pick_open"),
  pickSave: (name, ext, startPath) => call("pick_save", name, ext, startPath),
  /** Path of a dropped file ("" for one that is not on disk). */
  filePath: (file) => { try { return webUtils.getPathForFile(file) || ""; } catch { return ""; } },
  onOpenPaths: (fn) => on("open-paths", fn),
  setOpenMode: (mode) => call("set_open_mode", mode),
  newWindow: (paths) => call("new_window", paths),
  look: () => call("look"),
  webUse: (id) => call("web_use", id),
  webClose: (id) => call("web_close", id),
  openExternal: (url) => call("open_external", url),
  listFonts: () => call("list_fonts"),
  fontFile: (family, bold, italic) => call("font_file", family, bold, italic),
  webOpen: (url, r) => call("web_open", url, r),
  webPlace: (r, visible) => call("web_place", r, visible),
  webUrl: () => call("web_url"),
  webEval: (js) => call("web_eval", js),
  onWebSave: (fn) => on("web-save", () => fn()),
  takeImport: () => call("take_import"),
  piperStatus: () => call("piper_status"),
  piperInstall: (id) => call("piper_install", id),
  piperRemove: (id) => call("piper_remove", id),
  piperProgram: () => call("piper_program"),
  piperCheck: () => call("piper_check"),
  piperImport: () => call("piper_import"),
  piperRemoveAll: () => call("piper_remove_all"),
  piperSpeak: (id, text, rate) => call("piper_speak", id, text, rate),
  piperStop: () => call("piper_stop"),
  onPiperProgress: (fn) => on("piper-progress", fn),
  importDone: () => call("import_done"),
});
