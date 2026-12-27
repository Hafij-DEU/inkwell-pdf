// Inkwell PDF apps: file access and the Web AI panel through the app around the page.
// D is null in the browser extension, so every caller checks it first.

import { create as createUpdater } from "./update-android.js";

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
const handlers = { drop: null, save: null, update: null };
const ttsRanges = new Map();
if (A) {
  globalThis.__inkwellA = {
    done(id, ok, value) {
      ttsRanges.delete(id);
      const w = waiting.get(id);
      if (!w) return;
      waiting.delete(id);
      if (ok) w.res(value); else w.rej(new Error(String(value)));
    },
    ttsRange(id, start, end) { ttsRanges.get(id)?.(start, end); },
    drop(paths) { handlers.drop?.(paths || []); },
    save() { handlers.save?.(); },
    update(state, percent, error) { handlers.update?.({ state, percent, error }); },
  };
}
const b64 = (u8) => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};

const px = (r) => { const k = globalThis.devicePixelRatio || 1; return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * k)); };

const androidUpdater = A ? createUpdater({
  version: A.appVersion?.() || "",
  ask: (source) => call("updateFetch", source),
  install: (url, sha256) => A.updateInstall(url, sha256),
  storage: globalThis.localStorage,
}) : null;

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
  /** The system share sheet for a PDF. */
  async share(name, bytes) {
    const id = "s" + ++seq;
    A.writeBegin(id);
    const CH = 3 * 1024 * 1024;
    for (let i = 0; i < bytes.length; i += CH) A.writeChunk(id, b64(bytes.subarray(i, i + CH)));
    await callAs(id, "share", name);
  },
  size(path) {
    const n = A.size(path);
    return Promise.resolve(n >= 0 ? n : null);
  },
  /** Whether this device is counted; with true or false: turns it on or off first. */
  countDevice(on) {
    if (typeof on === "boolean") A.setCountDevice(on);
    return Promise.resolve(A.countDevice());
  },
  updateCheck: (asked) => androidUpdater.check(asked === true),
  async updateInstall() { androidUpdater.install(); },
  updateSkip() { androidUpdater.skip(); },
  updateDaily: (on) => Promise.resolve(androidUpdater.daily(on)),
  updateCancel() { A.updateCancel(); },
  /** fn gets { state: "idle" | "permission" | "downloading" | "confirm" | "failed", percent, error }, now and on every change. */
  updateWatch(fn) { handlers.update = fn; A.updateState(); },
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
  /** Native Android TextToSpeech (Android WebView has no window.speechSynthesis). */
  tts: typeof A.ttsSpeak === "function" ? {
    async voices() { return JSON.parse((await call("ttsVoices")) || "[]"); },
    speak(text, voiceId, rate, onRange) {
      const id = "tts" + ++seq;
      if (onRange) ttsRanges.set(id, onRange);
      return callAs(id, "ttsSpeak", String(text || ""), String(voiceId || ""), Number(rate) || 1)
        .finally(() => ttsRanges.delete(id));
    },
    stop() {
      ttsRanges.clear();
      for (const [id, w] of [...waiting.entries()]) {
        if (id.startsWith("tts")) { waiting.delete(id); w.res(""); }
      }
      try { A.ttsStop(); } catch {}
    },
  } : null,
} : null;

// ---- Linux desktop app (Electron): the same calls through the preload bridge "inkwellElectron".
const E = globalThis.inkwellElectron;
const box = (r) => ({ x: r.x, y: r.y, w: r.width, h: r.height });
/** Errors from the app without Electron's "Error invoking remote method …" prefix. */
const clean = (p) => p.catch((e) => { throw new Error(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "")); });
const electronD = E ? (() => {
  const aiHandlers = new Map();
  let aiReqSeq = 0;
  if (typeof E.onAiChatEvent === "function") {
    E.onAiChatEvent((ev) => {
      const h = aiHandlers.get(ev?.id);
      if (h) h(ev);
    });
  }
  return {
  electron: true,
  async read(path) { return new Uint8Array(await clean(E.read(path))); },
  write(path, bytes, expectSize = null) {
    return clean(E.write(path, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), expectSize));
  },
  size: (path) => E.size(path),
  /** how: "email" | "copy" | "folder" */
  shareFile: (name, bytes, how) => clean(E.shareFile(name, bytes, how)),
  startupFiles: () => E.startupFiles(),
  pickOpen: () => E.pickOpen(),
  pickSave: (name, ext, startPath = null) => E.pickSave(name, ext, startPath),
  /** Absolute path of a file dropped on the window, or "". */
  filePath: (file) => E.filePath(file),
  requestFileGrant: typeof E.requestFileGrant === "function" ? (p) => clean(E.requestFileGrant(p)) : null,
  // Dropped PDFs come through the page's own drop handler (it asks filePath).
  onDrop() {},
  onOpenPaths: (fn) => E.onOpenPaths((p) => fn(p || [])),
  setOpenMode: (mode) => E.setOpenMode(mode),
  newWindow: (paths) => E.newWindow(paths),
  look: () => E.look(),
  setLook: (values) => clean(E.setLook(values)),
  countDevice: (on) => clean(E.countDevice(on)),
  updateCheck: (asked) => clean(E.updateCheck(asked)),
  updateInstall: () => clean(E.updateInstall()),
  onUpdateProgress: (fn) => E.onUpdateProgress(fn),
  updateSkip: () => E.updateSkip(),
  updateDaily: (on) => E.updateDaily(on),
  updateRestart: () => E.updateRestart(),
  webUse: (id) => E.webUse(id),
  webClose: (id) => E.webClose(id),
  openExternal: (url) => E.openExternal(url),
  listFonts: () => E.listFonts(),
  async fontFile(family, bold = false, italic = false) {
    try { return new Uint8Array(await E.fontFile(family, bold, italic)); } catch { return null; }
  },
  webOpen: (url, r) => E.webOpen(url, box(r)),
  webPlace: (r, visible) => E.webPlace(box(r), !!visible),
  webUrl: () => E.webUrl(),
  async webEval(js) {
    try { const r = await E.webEval(js); return r ? JSON.parse(r) : null; } catch { return null; }
  },
  onWebSave: (fn) => E.onWebSave(fn),
  /** Settings and notes of the older WebKit build, once (null after that). */
  takeImport: () => E.takeImport(),
  /** Read aloud with Piper (offline voices). */
  piper: {
    status: () => E.piperStatus(),
    install: (id) => clean(E.piperInstall(id)),
    remove: (id) => clean(E.piperRemove(id)),
    installProgram: () => clean(E.piperProgram()),
    checkUpdates: () => clean(E.piperCheck()),
    importFiles: () => clean(E.piperImport()),
    removeAll: () => clean(E.piperRemoveAll()),
    async speak(id, text, rate) { const b = await clean(E.piperSpeak(id, text, rate)); return b ? new Uint8Array(b) : null; },
    stop: () => E.piperStop(),
    onProgress: (fn) => E.onPiperProgress(fn),
  },
  /** Encrypted main-process AI credentials and authenticated provider calls. */
  ai: typeof E.aiKeyStatus === "function" ? {
    keyStatus: () => clean(E.aiKeyStatus()),
    setKey: (key) => clean(E.aiKeySet(key)),
    listModels: (baseUrl, overrideKey = "") => clean(E.aiListModels(baseUrl, overrideKey)),
    streamChatRaw({ baseUrl, model, messages, temperature = 0.3, signal, onChunk }) {
      const id = `ai-${++aiReqSeq}-${Date.now()}`;
      return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (err) => {
          if (settled) return;
          settled = true;
          aiHandlers.delete(id);
          signal?.removeEventListener("abort", onAbort);
          if (err) reject(err); else resolve();
        };
        const onAbort = () => {
          E.aiChatAbort(id).catch(() => {});
          const e = new Error("Aborted");
          e.name = "AbortError";
          finish(e);
        };
        if (signal?.aborted) return onAbort();
        signal?.addEventListener("abort", onAbort, { once: true });
        aiHandlers.set(id, (ev) => {
          if (ev.type === "chunk" && ev.data) onChunk?.(ev.data);
          else if (ev.type === "done") finish(null);
          else if (ev.type === "abort") { const e = new Error("Aborted"); e.name = "AbortError"; finish(e); }
          else if (ev.type === "error") finish(new Error(ev.message || "AI request failed"));
        });
        clean(E.aiChatStart(id, { baseUrl, model, messages, temperature })).then(
          () => finish(null),
          (err) => finish(err),
        );
      });
    },
  } : null,
  importDone: () => E.importDone(),
  };
})() : null;

export const D = electronD || androidD;

/** Absolute local paths: keep the drive colon and UNC host outside encoded segments. */
export function fileUrl(path) {
  const windows = /^[A-Za-z]:[/\\]/.test(path) || path.startsWith("\\\\");
  const p = windows ? path.replace(/\\/g, "/") : path;
  const encode = (s) => s.split("/").map(encodeURIComponent).join("/");
  if (/^[A-Za-z]:\//.test(p)) return "file:///" + p.slice(0, 2) + encode(p.slice(2));
  if (p.startsWith("//")) {
    const slash = p.indexOf("/", 2);
    return new URL("file://" + p.slice(2, slash) + encode(p.slice(slash))).href;
  }
  return "file://" + encode(p);
}
/** Forward slashes work with Windows file APIs too; /C:/ is not an absolute Windows path. */
export function urlPath(url) {
  const u = new URL(url);
  const p = decodeURIComponent(u.pathname);
  if (u.protocol !== "file:") return p;
  if (u.hostname) return "//" + u.hostname + p;
  return /^\/[A-Za-z]:\//.test(p) ? p.slice(1) : p;
}
export const baseName = (path) => path.split(/[/\\]/).pop();
