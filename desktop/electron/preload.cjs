// The viewer page's bridge to the app (window.inkwellElectron). js/desktop.js wraps it as D.
"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const call = (name, ...a) => ipcRenderer.invoke(name, ...a);
const on = (ch, fn) => ipcRenderer.on(ch, (_e, v) => fn(v));

// Register genuine OS file drops in the capture phase before page handlers run.
// Synthetic JS DragEvents have isTrusted === false and synthetic Files have no OS path.
window.addEventListener("drop", (e) => {
  if (!e.isTrusted || !e.dataTransfer?.files?.length) return;
  const paths = [];
  for (const f of e.dataTransfer.files) {
    try {
      const p = webUtils.getPathForFile(f);
      if (p && /\.(pdf|xopp)$/i.test(p)) paths.push(p);
    } catch {}
  }
  if (paths.length) {
    try { ipcRenderer.sendSync("grant_drop", paths); } catch {}
  }
}, true);

contextBridge.exposeInMainWorld("inkwellElectron", {
  read: (p) => call("read_file", p),
  write: (p, bytes, expect) => call("write_file", p, bytes, expect),
  size: (p) => call("file_size", p),
  shareFile: (name, bytes, how) => call("share_file", name, bytes, how),
  startupFiles: () => call("startup_files"),
  pickOpen: () => call("pick_open"),
  pickSave: (name, ext, startPath) => call("pick_save", name, ext, startPath),
  /** Path of a dropped file ("" for one that is not on disk). Grants genuine OS-dropped doc files. */
  filePath: (file) => {
    try {
      const p = webUtils.getPathForFile(file) || "";
      if (p && /\.(pdf|xopp)$/i.test(p)) {
        try { ipcRenderer.sendSync("grant_drop", [p]); } catch {}
      }
      return p;
    } catch { return ""; }
  },
  requestFileGrant: (p) => call("request_file_grant", p),
  onOpenPaths: (fn) => on("open-paths", fn),
  setOpenMode: (mode) => call("set_open_mode", mode),
  newWindow: (paths) => call("new_window", paths),
  look: () => call("look"),
  setLook: (values) => call("set_look", values),
  webUse: (id) => call("web_use", id),
  webClose: (id) => call("web_close", id),
  openExternal: (url) => call("open_external", url),
  /** Whether this device is counted; with true or false: turns it on or off first. */
  countDevice: (on) => call("count_device", on),
  updateCheck: (asked) => call("update_check", asked),
  updateInstall: () => call("update_install"),
  onUpdateProgress: (fn) => on("update-progress", fn),
  updateSkip: () => call("update_skip"),
  updateDaily: (on) => call("update_daily", on),
  updateRestart: () => call("update_restart"),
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
  aiKeyStatus: () => call("ai_key_status"),
  aiKeySet: (key) => call("ai_key_set", key),
  aiListModels: (baseUrl, overrideKey) => call("ai_list_models", baseUrl, overrideKey),
  aiChatStart: (reqId, opts) => call("ai_chat_start", reqId, opts),
  aiChatAbort: (reqId) => call("ai_chat_abort", reqId),
  onAiChatEvent: (fn) => on("ai-chat-event", fn),
  importDone: () => call("import_done"),
});
