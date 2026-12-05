// Thin layer over browser APIs so the same code runs as an extension page,
// as a plain web page (tests) and inside the desktop (Electron) and Android apps.

import { D, urlPath } from "./desktop.js";

const hasChrome = typeof chrome !== "undefined" && !!chrome.storage?.local;

export const isExtension = hasChrome;

// ---------- settings (small key/value) ----------
const LS_PREFIX = "inkwell:";

export async function getSetting(key, fallback) {
  if (key === "ai.key" && D?.ai) return "";
  try {
    if (hasChrome) {
      const r = await chrome.storage.local.get(key);
      return r[key] === undefined ? fallback : r[key];
    }
    const v = localStorage.getItem(LS_PREFIX + key);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

export async function setSetting(key, value) {
  // Desktop stores API keys in main-process OS-backed encrypted storage, never in localStorage.
  if (key === "ai.key" && D?.ai) return;
  try {
    if (hasChrome) return await chrome.storage.local.set({ [key]: value });
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
  } catch (e) {
    console.warn("setting not saved", key, e);
  }
}

/** Read any legacy plaintext API key from localStorage during desktop migration. */
export function readLegacyLocalKey() {
  try {
    const raw = localStorage.getItem(LS_PREFIX + "ai.key");
    if (raw === null) return "";
    const parsed = JSON.parse(raw);
    return typeof parsed === "string" ? parsed.trim() : "";
  } catch {
    return "";
  }
}

/** Remove the legacy plaintext API key from localStorage only after encrypted storage succeeds. */
export function clearLegacyLocalKey() {
  try { localStorage.removeItem(LS_PREFIX + "ai.key"); } catch {}
}

// ---------- IndexedDB: notes (ink per PDF) and recent files ----------
let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open("inkwell", 2);
      req.onupgradeneeded = () => {
        const d = req.result;
        const have = d.objectStoreNames;
        if (!have.contains("notes")) d.createObjectStore("notes");      // key: pdf fingerprint
        if (!have.contains("recent")) d.createObjectStore("recent");    // key: pdf fingerprint
        if (!have.contains("folders")) d.createObjectStore("folders");  // key: id; folders Save may write into
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    const req = fn(s);
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const idbGet = (store, key) => tx(store, "readonly", (s) => s.get(key));
export const idbPut = (store, key, val) => tx(store, "readwrite", (s) => s.put(val, key));
export const idbDel = (store, key) => tx(store, "readwrite", (s) => s.delete(key));
export const idbAll = (store) => tx(store, "readonly", (s) => s.getAll());
export const idbKeys = (store) => tx(store, "readonly", (s) => s.getAllKeys());

/** Settings (localStorage) and IndexedDB records exported from the older WebKit desktop build.
 * Binary values come tagged: {$u8: base64}, {$ab: base64}, {$blob: base64, type}, {$date: ms}. */
export async function importOld(data) {
  const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const revive = (v) => {
    if (Array.isArray(v)) return v.map(revive);
    if (!v || typeof v !== "object") return v;
    if ("$u8" in v) return bytes(v.$u8);
    if ("$ab" in v) return bytes(v.$ab).buffer;
    if ("$blob" in v) return new Blob([bytes(v.$blob)], { type: v.type || "" });
    if ("$date" in v) return new Date(v.$date);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)]));
  };
  for (const [k, v] of Object.entries(data.ls || {})) {
    if (k === LS_PREFIX + "ai.key" && D?.ai) {
      try {
        const legacy = JSON.parse(v);
        if (typeof legacy === "string" && legacy.trim()) await D.ai.setKey(legacy.trim());
      } catch {}
      continue;
    }
    if (k.startsWith(LS_PREFIX) && localStorage.getItem(k) === null) localStorage.setItem(k, v);
  }
  for (const [store, rows] of Object.entries(data.idb || {})) {
    if (!["notes", "recent", "folders"].includes(store)) continue;
    for (const [key, val] of rows) {
      if ((await idbGet(store, key)) === undefined) await idbPut(store, key, revive(val));
    }
  }
}

// ---------- permissions for remote URLs ----------
export function originPattern(url) {
  const u = new URL(url);
  if (u.protocol === "file:") return "file:///*";
  return `${u.protocol}//${u.hostname}/*`;
}

export async function hasOrigin(url) {
  if (!hasChrome || !chrome.permissions) return true;
  return chrome.permissions.contains({ origins: [originPattern(url)] });
}

/** Must be called from a click handler. */
export async function requestOrigin(url) {
  if (!hasChrome || !chrome.permissions) return true;
  return chrome.permissions.request({ origins: [originPattern(url)] });
}

/** One grant for PDFs on every web site, so opened links load without asking again. Click handler only. */
export async function requestAllSites() {
  if (!hasChrome || !chrome.permissions) return true;
  return chrome.permissions.request({ origins: ["http://*/*", "https://*/*"] });
}

export async function fileSchemeAllowed() {
  if (!hasChrome || !chrome.extension?.isAllowedFileSchemeAccess) return true;
  return chrome.extension.isAllowedFileSchemeAccess();
}

/** Fetch bytes of a URL. file:// needs XHR (fetch refuses that scheme). */
export function fetchBytes(url) {
  if (url.startsWith("file:") && D) return D.read(urlPath(url));
  if (url.startsWith("file:")) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("GET", url);
      x.responseType = "arraybuffer";
      x.onload = () => (x.response ? resolve(new Uint8Array(x.response)) : reject(new Error("Empty file")));
      x.onerror = () => reject(new Error("Could not read the file"));
      x.send();
    });
  }
  return fetch(url, { credentials: "include" }).then(async (r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status} while downloading the PDF`);
    return new Uint8Array(await r.arrayBuffer());
  });
}

export function extensionsPageUrl() {
  return hasChrome ? `chrome://extensions/?id=${chrome.runtime.id}` : "";
}
