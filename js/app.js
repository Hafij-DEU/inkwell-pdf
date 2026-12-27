// Inkwell PDF — viewer, ink editor and AI sidebar.
import * as pdfjsLib from "../vendor/pdfjs/pdf.min.mjs";
import * as P from "./platform.js";
import { parseXopp, buildXopp, buildXoppXml } from "./xopp.js";
import { drawItem, hitItem, itemBounds, pressureWidth, simplify, rgba, fontStack, textFont, DEFAULT_FONT, translateItem, geometry, onImageLoad, NOTE_SIZE, MAX_NOTES_BYTES, sanitizeItem, sanitizeNotesPayload } from "./ink.js";
import { sanitizeHtml, htmlToText, textToHtml, noteHtml, untex, untexHtml } from "./richtext.js";
import { renderMarkdown } from "./md.js";
import * as AI from "./ai.js";
import { D, fileUrl, urlPath, baseName } from "./desktop.js";
import { initFontPicker } from "./fonts.js";
import { initReadAloud } from "./readaloud.js";
import { initShare } from "./share.js";
import { initWhatsNew } from "./whatsnew.js";
import { initUpdate } from "./update.js";

const PDFJS = new URL("../vendor/pdfjs/", import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.mjs";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const viewer = $("#viewer"), pagesEl = $("#pages"), thumbsEl = $("#thumbs");

const COLORS = ["#000000", "#3333cc", "#e02020", "#008000", "#ff8000", "#c000c0", "#ffd800", "#808080"];
const WIDTHS = {
  pen: [0.85, 1.41, 2.26],
  highlighter: [8, 12, 18],
  eraser: [3, 7, 14],      // radius
  text: [10, 14, 20],      // old font-size setting, read once to seed "text.size"
};
const TEXT_SIZES = [10, 14, 20]; // S / M / L buttons
const clampSize = (n) => Math.min(144, Math.max(4, Math.round(n * 10) / 10));
const toHex = (c) => "#" + c.slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
let hlFade = 0;           // highlight fade toward white, setting "hl.fade" (0 = full colour)
/** Highlights are drawn at full strength with multiply blending, so text under them stays sharp;
 *  "fade" only makes the colour paler. */
const hlColor = (hex) => [...hexToRgb(hex).map((c) => c + (1 - c) * hlFade), 1];
const isHl = (it) => it.type === "stroke" && it.tool === "highlighter";

const S = {
  pdf: null, bytes: null, name: "", fp: null, handle: null, url: null,
  vp1: [],            // pdf.js viewports at scale 1
  pages: [],          // per page DOM state
  items: new Map(),   // page index -> items
  scale: 1.25, fit: true,
  tool: "select",
  color: { pen: "#000000", highlighter: "#ffd800", text: "#000000", note: "#ffd800" },
  widthIdx: { pen: 1, highlighter: 1, eraser: 1 },
  textSize: 14,       // font size for new text (pt), setting "text.size"
  textFont: "Sans",   // font for new text, setting "text.font" ("Sans" = default)
  textStyle: {},      // bold/italic/underline/strike for new text, setting "text.style"
  textScale: false,   // resizing a text box scales the font (true) or re-wraps the text (false), setting "text.scale"
  editing: null,      // { page, item, ta, layout, commit } while a text box is being typed in
  undo: [], redo: [],
  cur: 0,
  texts: null,        // page texts for AI/find
  find: { q: "", hits: [], idx: -1 },
  penSeen: false,
  penActive: 0,       // number of stylus pointers currently touching the screen
  penUntil: 0,        // timestamp (performance.now()) until which palm touches are ignored
  dirty: false,
  file: { mode: "none", auto: true, target: "pdf", dirty: false, saving: false, pending: false, rewritable: undefined, fromFile: null },
  sel: null,          // { page, item } picked with the Move tool
};

// ---------------------------------------------------------------- utilities
let toastTimer = 0;
function toast(msg, ms = 3200) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
function toastAction(msg, label, fn, ms = 15000) {
  const t = $("#toast");
  t.textContent = msg;
  const b = document.createElement("button");
  b.className = "toast-btn";
  b.textContent = label;
  b.onclick = () => { t.hidden = true; fn(); };
  t.append(b);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const itemsOf = (i) => { if (!S.items.has(i)) S.items.set(i, []); return S.items.get(i); };
const dpr = () => window.devicePixelRatio || 1;
// WebKit (the Linux desktop app), not Chrome/Chromium or the Android WebView.
const WEBKIT = /AppleWebKit/.test(navigator.userAgent) && !/Chrom(e|ium)\//.test(navigator.userAgent);
/** Web links open in the browser (the desktop app has no tabs). */
const openLink = (url) => (D ? D.openExternal(url).catch(() => {}) : window.open(url, "_blank", "noopener"));

function download(bytes, name, type) {
  if (D) { saveBytes(bytes, name, type, name.split(".").pop() || "pdf"); return; }
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function saveBytes(bytes, name, type, ext) {
  if (D) {
    try {
      const path = await D.pickSave(name, ext, localFilePath());
      if (!path) return null;
      await D.write(path, bytes instanceof Uint8Array ? bytes : new Uint8Array(await new Response(bytes).arrayBuffer()));
      return baseName(path);
    } catch (e) {
      toast("Could not save: " + (e.message || e), 6000);
      return null;
    }
  }
  if (window.showSaveFilePicker) {
    try {
      const h = await showSaveFilePicker({ suggestedName: name, types: [{ description: ext.toUpperCase(), accept: { [type]: ["." + ext] } }] });
      const w = await h.createWritable();
      await w.write(bytes);
      await w.close();
      return h.name;
    } catch (e) {
      if (e.name === "AbortError") return null;
      console.warn("save picker failed, downloading instead", e);
    }
  }
  download(bytes, name, type);
  return name;
}

// ---------------------------------------------------------------- opening
/** Desktop: entries for paths (PDFs are read later through their file:// address). */
async function pathEntries(paths) {
  const out = [];
  for (const p of paths) {
    if (/\.xopp$/i.test(p)) out.push({ file: new File([await D.read(p)], baseName(p)), handle: null, path: p });
    else if (/\.pdf$/i.test(p)) out.push({ file: { name: baseName(p), type: "application/pdf" }, handle: null, path: p });
  }
  return out;
}

async function pickFiles() {
  if (D) {
    try { return await pathEntries(await D.pickOpen()); }
    catch (e) { toast("Could not open: " + (e.message || e), 6000); return []; }
  }
  if (window.showOpenFilePicker) {
    try {
      const hs = await showOpenFilePicker({
        multiple: true,
        types: [{ description: "PDF or Xournal++ notes", accept: { "application/pdf": [".pdf"], "application/octet-stream": [".xopp"] } }],
      });
      return Promise.all(hs.map(async (h) => ({ file: await h.getFile(), handle: h })));
    } catch (e) {
      if (e.name === "AbortError") return [];
    }
  }
  return new Promise((resolve) => {
    const inp = $("#file-input");
    inp.value = "";
    inp.onchange = () => resolve([...inp.files].map((f) => ({ file: f, handle: null })));
    inp.click();
  });
}

let pendingXopp = null;

async function openEntries(entries) {
  if (!entries.length) return;
  const pdfs = entries.filter((e) => /\.pdf$/i.test(e.file.name) || e.file.type === "application/pdf");
  const pdfE = pdfs[0];
  const xoppE = entries.find((e) => /\.xopp$/i.test(e.file.name));
  // Desktop app: several PDFs at once open as tabs or windows (not in "this view" mode).
  if (DESK && pdfs.length > 1 && !xoppE && openMode !== "replace") {
    for (const e of pdfs) if (e.path) await openLocal(fileUrl(e.path));
    return;
  }
  try {
    let xopp = null;
    if (xoppE) xopp = await parseXopp(new Uint8Array(await xoppE.file.arrayBuffer()));
    if (pdfE) {
      if (pdfE.path) { if (!(await openLocal(fileUrl(pdfE.path), { keepHere: !!xoppE }))) return; }
      else await loadPdf(new Uint8Array(await pdfE.file.arrayBuffer()), pdfE.file.name, { handle: pdfE.handle });
      if (xopp || pendingXopp) {
        applyXopp(xopp || pendingXopp);
        if (xoppE?.handle) setXoppHandle(xoppE.handle);
      }
      pendingXopp = null;
    } else if (xopp) {
      if (!xopp.pages.some((p) => p.pdfPage != null)) {
        toast("This .xopp has no PDF background. Only notes on PDFs are supported for now.", 6000);
        return;
      }
      pendingXopp = xopp;
      showPrompt(`These notes belong to “${xopp.pdfName || "a PDF"}”. Choose that PDF to open them.`, "Choose PDF", async () => {
        openEntries(await pickFiles());
      });
    } else {
      toast("Pick a .pdf or .xopp file.");
    }
  } catch (e) {
    console.error(e);
    toast("Could not open: " + (e.message || e), 6000);
  }
}

function applyXopp(x) {
  const add = new Map();
  let blank = 0;
  for (const pg of x.pages) {
    if (pg.pdfPage == null) { blank++; continue; }
    if (pg.pdfPage >= S.vp1.length) continue;
    if (!add.has(pg.pdfPage)) add.set(pg.pdfPage, []);
    add.get(pg.pdfPage).push(...pg.items);
  }
  for (const [i, items] of add) S.items.set(i, items);
  S.undo = []; S.redo = [];
  updateUndoButtons();
  S.pages.forEach((_, i) => drawInk(i));
  refreshThumbInk();
  markDirty();
  const n = [...add.values()].reduce((a, l) => a + l.length, 0);
  toast(`Loaded ${n} ink item${n === 1 ? "" : "s"} from the .xopp` + (blank ? ` — ${blank} blank page${blank > 1 ? "s" : ""} skipped (not supported yet)` : ""), 5000);
}

function showPrompt(msg, label, onClick) {
  $("#welcome").hidden = false;
  $("#url-prompt").hidden = false;
  $("#url-msg").textContent = msg;
  const b = $("#url-allow");
  b.textContent = label;
  b.onclick = onClick;
}

async function openUrl(url) {
  try {
    if (url.startsWith("file:") && !(await P.fileSchemeAllowed())) {
      showPrompt("To open local files from the address bar, turn on “Allow access to file URLs” for Reefora PDF on the extensions page. Or use Open.", "Open extensions page", () => {
        chrome.tabs.create({ url: P.extensionsPageUrl() });
      });
      return;
    }
    if (!(await P.hasOrigin(url))) {
      showPrompt(`Reefora PDF needs your permission once to read PDFs from web sites (now: ${new URL(url).host}).`, "Allow and open", async () => {
        if ((await P.requestAllSites()) || (await P.requestOrigin(url))) openUrl(url);
        else toast("Permission not given.");
      });
      return;
    }
    toast(url.startsWith("file:") ? "Opening…" : "Downloading PDF…", 60000);
    let bytes;
    try {
      bytes = await P.fetchBytes(url);
    } catch (err) {
      if (url.startsWith("file:") && D?.requestFileGrant && /file access not granted/i.test(String(err?.message || err))) {
        $("#toast").hidden = true;
        const ok = await D.requestFileGrant(urlPath(url));
        if (!ok) return false;
        toast("Opening…", 60000);
        bytes = await P.fetchBytes(url);
      } else {
        throw err;
      }
    }
    $("#toast").hidden = true;
    const name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "document.pdf");
    await loadPdf(bytes, name, { url });
    detectSiblingXopp(url);
    return true;
  } catch (e) {
    console.error(e);
    toast("Could not open the PDF: " + (e.message || e), 7000);
    return false;
  }
}

/** Like Xournal++: look for "name.xopp" or "name.pdf.xopp" in the PDF's folder. */
async function detectSiblingXopp(url) {
  const u = new URL(url);
  u.hash = ""; u.search = "";
  const base = u.href.replace(/\.pdf$/i, "");
  const doc = S.pdf;
  for (const cand of [base + ".xopp", u.href + ".xopp"]) {
    let x;
    try {
      const bytes = await P.fetchBytes(cand);
      if (!bytes?.length) continue;
      x = await parseXopp(bytes);
    } catch { continue; }
    if (S.pdf !== doc) return;
    if (offerXopp(x, decodeURIComponent(cand.split("/").pop()), { url: cand })) return;
  }
}

/** The .xopp this PDF was opened or saved with before: read it again if the browser still allows it. */
async function checkRememberedXopp() {
  const h = S.xoppHandle;
  const doc = S.pdf;
  if (!h || S.xoppIgnore) return;
  try {
    if ((await h.queryPermission?.({ mode: "read" })) !== "granted") return;
    const f = await h.getFile();
    const x = await parseXopp(new Uint8Array(await f.arrayBuffer()));
    if (S.pdf === doc) offerXopp(x, f.name, { handle: h });
  } catch (e) {
    console.info("remembered .xopp not readable", e);
  }
}

// Compare ink only (not page sizes): one entry per PDF page that has ink, in page order.
const inkSignature = (pages) => buildXoppXml("", pages
  .filter((p) => p.pdfPage != null && p.items.length)
  .sort((a, b) => a.pdfPage - b.pdfPage)
  .map((p) => ({ width: 0, height: 0, pdfPage: p.pdfPage, items: p.items })));

/** Found a .xopp for this PDF: load it, or ask when it differs from the ink already here. Returns true if it had ink. */
function offerXopp(x, fname, where) {
  const n = x.pages.reduce((a, p) => a + (p.pdfPage != null ? p.items.length : 0), 0);
  if (!n || S.xoppIgnore) return false;
  const doc = S.pdf;
  S.xoppFound = { name: fname, ...where };
  const load = () => { if (S.pdf === doc) { applyXopp(x); S.xoppLoaded = true; } };
  const have = [...S.items.values()].reduce((a, l) => a + l.length, 0);
  if (!have) { load(); return true; }
  if (inkSignature(x.pages) === inkSignature(xoppPages())) { S.xoppLoaded = true; return true; }
  toastAction(`${fname} next to this PDF has different ink (${n} item${n === 1 ? "" : "s"}).`, "Load its ink", load);
  return true;
}

async function removeXopp() {
  const f = S.xoppFound || (S.xoppHandle && { name: S.xoppHandle.name, handle: S.xoppHandle });
  if (!f) return;
  const keep = isXo() ? "Your ink stays in Reefora PDF (in this browser)." : "Your ink stays in Reefora PDF and in the PDF if you saved it there.";
  if (f.handle?.remove) {
    if (!confirm(`Delete ${f.name} from disk?\n\n${keep} This cannot be undone.`)) return;
    try {
      if (!(await writePermission(f.handle, true))) { toast("Permission to delete was not given."); return; }
      await f.handle.remove();
      toast(`Deleted ${f.name}.`);
      forgetXopp(false);
    } catch (e) {
      toast("Could not delete: " + (e.message || e), 6000);
    }
  } else {
    if (!confirm(`Stop using ${f.name} for this PDF?\n\nThe browser can't delete a file it found by address, so delete it in your file manager if you want it gone. Reefora PDF will not load or offer it again for this PDF.`)) return;
    forgetXopp(true);
    toast(`Reefora PDF will ignore ${f.name} for this PDF.`);
  }
}

function forgetXopp(ignore) {
  S.xoppHandle = null;
  S.xoppFound = null;
  S.xoppLoaded = false;
  S.xoppIgnore = ignore;
  P.idbGet("recent", S.fp).then((r) => r && P.idbPut("recent", S.fp, { ...r, xoppHandle: null, ignoreXopp: ignore })).catch(() => {});
  if (isXo()) refreshFileMode();
}

async function openRecent(r) {
  try {
    if (r.handle) {
      let perm = await r.handle.queryPermission?.({ mode: "read" });
      if (perm !== "granted") perm = await r.handle.requestPermission?.({ mode: "read" });
      if (perm === "granted") {
        const f = await r.handle.getFile();
        return loadPdf(new Uint8Array(await f.arrayBuffer()), f.name, { handle: r.handle });
      }
    }
    if (r.url) return r.url.startsWith("file:") ? openLocal(r.url) : openUrl(r.url);
    toast("Open the file again with Open — your notes come back automatically.", 5000);
  } catch (e) {
    toast("Could not reopen: " + (e.message || e), 5000);
  }
}

async function showRecent() {
  const list = await recentList(8);
  $("#recent-wrap").hidden = !list.length;
  const ul = $("#recent");
  ul.replaceChildren(...list.map((r) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.className = "open";
    b.textContent = r.name;
    b.title = r.url || r.name;
    b.onclick = () => openRecent(r);
    const s = document.createElement("small");
    s.textContent = new Date(r.opened).toLocaleDateString();
    li.append(b, s);
    return li;
  }));
}

// ---------------------------------------------------------------- tabs and windows (desktop app)
// Each tab is a local PDF. Switching tabs reopens that file: ink is saved before leaving
// (and kept in Inkwell's storage), the page you were on comes back; undo history starts fresh.
const DESK = !!D && !D.android;
const WINDOWS = DESK && /Windows/.test(navigator.userAgent);
const COMPACT_TB = WINDOWS || !!D?.android;
const isPenPointer = (e) => e.pointerType === "pen" || e.pointerType === "eraser";
const isPenEraser = (e) => e.pointerType === "eraser" || (e.pointerType === "pen" && (e.button === 5 || e.button === 2 || !!(e.buttons & 32) || !!(e.buttons & 2)));
const palmBlocked = () => S.penActive > 0 || performance.now() < S.penUntil;
// Extension side panel (viewer.html?panel=1): only the AI sidebar, working on the browser's current tab.
const PANEL = !D && typeof chrome !== "undefined" && !!chrome.scripting && new URLSearchParams(location.search).has("panel");
const tabs = []; // { url, name, webId, webShown }
let tabIdx = -1;
let openMode = "tab"; // "tab" | "window" | "replace"

/** Opens a local PDF (file:// URL) the way the user chose: new tab, new window, or in place of this one. */
async function openLocal(url, { keepHere = false } = {}) {
  if (!DESK) return openUrl(url);
  const have = tabs.findIndex((t) => t.url === url);
  if (have >= 0) return switchTab(have);
  if (S.pdf && !keepHere && openMode === "window") {
    try { await D.newWindow([urlPath(url)]); } catch (e) { toast("Could not open a new window: " + (e.message || e), 6000); }
    return false;
  }
  if (S.pdf && !keepHere && openMode === "tab") {
    tabs.splice(tabIdx + 1, 0, { url, name: baseName(urlPath(url)), webId: "web-" + ++webIds });
    return switchTab(tabIdx + 1, true);
  }
  const ok = await openUrl(url);
  if (ok) {
    // This view: the tab keeps its web view, which then moves to the new PDF's chat.
    const t = { url, name: baseName(urlPath(url)), webId: tabs[tabIdx]?.webId || curWeb };
    if (tabIdx < 0) { tabs.push(t); tabIdx = tabs.length - 1; } else tabs[tabIdx] = t;
    renderTabs();
  }
  return ok;
}

async function switchTab(i, isNew = false) {
  if (i === tabIdx && S.pdf) return true;
  const prev = tabIdx;
  tabIdx = i;
  renderTabs();
  webSwitching = true;
  let ok;
  try {
    await useWeb(tabs[i].webId);
    ok = await openUrl(tabs[i].url);
    if (!ok) {
      const gone = isNew ? tabs.splice(i, 1)[0] : null;
      tabIdx = Math.min(prev, tabs.length - 1);
      renderTabs();
      if (tabIdx >= 0) await useWeb(tabs[tabIdx].webId);
      if (gone) dropWeb(gone.webId);
      if (!S.pdf && tabIdx >= 0) await openUrl(tabs[tabIdx].url);
    }
  } finally { webSwitching = false; }
  return ok;
}

async function closeTab(i, { remember = true } = {}) {
  if (i < 0 || i >= tabs.length) return;
  if (remember) rememberClosed(tabs[i].url);
  if (i !== tabIdx) {
    dropWeb(tabs.splice(i, 1)[0].webId);
    if (i < tabIdx) tabIdx--;
    renderTabs();
    return;
  }
  await flushSave();
  const [gone] = tabs.splice(i, 1);
  tabIdx = -1;
  if (tabs.length) { await switchTab(Math.min(i, tabs.length - 1)); dropWeb(gone.webId); }
  else { closeDoc(); showWelcome(); renderTabs(); } // the last tab's chat stays open
}

function renderTabs() {
  const bar = $("#tabs");
  bar.hidden = tabs.length < 2;
  bar.replaceChildren(...tabs.map((t, i) => {
    const tab = document.createElement("div");
    tab.className = "tab" + (i === tabIdx ? " active" : "") + (t.asleep ? " asleep" : "");
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(i === tabIdx));
    tab.title = urlPath(t.url) + (t.asleep ? "\nChat asleep to save memory: it reopens when you open this tab" : "");
    const name = document.createElement("button");
    name.className = "tab-name";
    name.textContent = t.name;
    name.onclick = () => switchTab(i);
    const x = document.createElement("button");
    x.className = "tab-close";
    x.title = "Close tab (Ctrl+W)";
    x.setAttribute("aria-label", "Close " + t.name);
    x.innerHTML = '<svg><use href="#i-close"/></svg>';
    x.onclick = () => closeTab(i);
    tab.onauxclick = (e) => { if (e.button === 1) { e.preventDefault(); closeTab(i); } };
    tab.oncontextmenu = (e) => { e.preventDefault(); showTabMenu(i, e.clientX, e.clientY); };
    tab.append(name, x);
    return tab;
  }));
  bar.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  saveSession();
}

/** No document open: the start screen again. */
function showWelcome() {
  document.title = "Reefora PDF";
  $("#welcome").hidden = false;
  for (const id of ["#btn-save", "#btn-more", "#btn-autosave", "#btn-share", "#btn-image", "#btn-addpage", "#page-num", "#find-input"]) $(id).disabled = true;
  $("#page-num").value = "–";
  $("#page-count").textContent = "/ –";
  showRecent();
}

// ---- look: light/dark (setting "ui.theme": system | light | dark) and, in the desktop app,
// the glass look, one choice shared with Reefora Settings. Never applied to the PDF pages.
let uiTheme = "system", sysLook = {};
const GNOME_ACCENT = { blue: "#3584e4", teal: "#2190a4", green: "#3a944a", yellow: "#c88800", orange: "#ed5b00",
  red: "#e62d42", pink: "#d56199", purple: "#9141ac", slate: "#6f8396" };
const LUMINA_HUE = { AURORA: "#8b5cf6", SUNSET: "#ec4899", OCEAN: "#3b82f6", CANDY: "#a78bfa", FOREST: "#14b8a6", BLUSH: "#d6336c" };
async function refreshLook() {
  if (DESK) { sysLook = (await D.look().catch(() => null)) || {}; showGlass(); }
  applyLook();
}
function applyLook() {
  const h = document.documentElement;
  const sysDark = DESK ? sysLook._dark === "1" : matchMedia("(prefers-color-scheme: dark)").matches;
  h.classList.toggle("theme-dark", uiTheme === "dark" || (uiTheme === "system" && sysDark));
  const style = String(sysLook.style || "").toUpperCase();
  const effect = String(sysLook.effect || "").toUpperCase();
  const glass = DESK && !!style && effect !== "OFF" && !["NONE", "OFF"].includes(style);
  h.classList.toggle("glass", glass);
  h.classList.toggle("soft", glass && effect === "SOFT");
  // One hue: Lumina Colourful's middle colour, else the calm indigo.
  let hue = "#6366f1";
  if (sysLook.lumina === "COLOURFUL") {
    const set = sysLook["lumina-colours"];
    hue = set === "ACCENT" ? GNOME_ACCENT[sysLook._accent] || "#3584e4"
      : set === "CUSTOM" && /^#[0-9a-f]{6}$/i.test(sysLook["lumina-colour"] || "") ? sysLook["lumina-colour"]
      : LUMINA_HUE[set] || "#8b5cf6";
  }
  h.style.setProperty("--g-hue", hue);
}
function setTheme(v) {
  uiTheme = ["system", "light", "dark"].includes(v) ? v : "system";
  setSetting("ui.theme", uiTheme);
  if ($("#set-theme")) $("#set-theme").value = uiTheme;
  applyLook();
}
// Settings > Glass shows and changes the app's own values.
function showGlass() {
  const own = sysLook._own === "1", off = String(sysLook.effect || "").toUpperCase() === "OFF";
  const colourful = sysLook.lumina === "COLOURFUL";
  $("#set-glass").value = !own ? "global" : off ? "off" : "lumina";
  $("#set-glass-own").hidden = !own || off;
  $("#set-glass-effect").value = String(sysLook.effect || "STRONG").toUpperCase();
  $("#set-glass-style").value = colourful ? "COLOURFUL" : "CALM";
  $("#set-glass-colours-row").hidden = !colourful;
  $("#set-glass-colours").value = sysLook["lumina-colours"] || "AURORA";
  $("#set-glass-colour-row").hidden = !colourful || sysLook["lumina-colours"] !== "CUSTOM";
  if (/^#[0-9a-f]{6}$/i.test(sysLook["lumina-colour"] || "")) $("#set-glass-colour").value = sysLook["lumina-colour"];
}
async function setGlass(values) {
  try { await D.setLook(values); } catch (e) { console.error("Cannot save the glass look:", e); }
  await refreshLook();
}
async function initLook() {
  $("#set-theme").onchange = (e) => setTheme(e.target.value);
  $("#set-glass").onchange = (e) => setGlass({ global: null, off: { effect: "OFF" }, lumina: { effect: "STRONG", style: "PLANNER" } }[e.target.value]);
  $("#set-glass-effect").onchange = (e) => setGlass({ effect: e.target.value });
  $("#set-glass-style").onchange = (e) => setGlass({ lumina: e.target.value });
  $("#set-glass-colours").onchange = (e) => setGlass({ "lumina-colours": e.target.value });
  $("#set-glass-colour").onchange = (e) => setGlass({ "lumina-colour": e.target.value });
  $("#set-glass-row").hidden = !DESK;
  setTheme(await P.getSetting("ui.theme", "system"));
  // 0.10.0 and older kept "Off" to itself: move it to the shared choice, once.
  if (DESK && (await P.getSetting("ui.glass", "harbor")) === "off") {
    await setGlass({ effect: "OFF" });
    setSetting("ui.glass", "harbor");
  }
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyLook);
  await refreshLook();
  if (DESK) { window.addEventListener("focus", refreshLook); setInterval(refreshLook, 15000); }
}

// ---- reopen closed PDFs (Ctrl+Shift+T), PDFs from last time, tab -> own window (desktop app)
// Setting "closed.list": newest last, up to 15 paths. "session.tabs": { paths, active } of the
// window used last. "open.restore": reopen those at start (default on).
let closedList = [], sessionReady = false, restoreOn = true;
function rememberClosed(url) {
  if (!DESK || !url) return;
  const p = urlPath(url);
  closedList = closedList.filter((x) => x !== p).concat(p).slice(-15);
  setSetting("closed.list", closedList);
}
async function reopenClosed() {
  while (closedList.length) {
    const p = closedList.pop();
    setSetting("closed.list", closedList);
    if ((await D.size(p).catch(() => null)) == null) continue; // moved or deleted
    return openLocal(fileUrl(p));
  }
  toast("No closed PDF to reopen.");
}
function saveSession() {
  if (!DESK || !sessionReady) return;
  setSetting("session.tabs", { paths: tabs.map((t) => urlPath(t.url)), active: Math.max(0, tabIdx) });
}
/** At start (no files given): the PDFs from last time come back as tabs. Only the active one loads now. */
async function restoreSession() {
  try {
    const ss = await P.getSetting("session.tabs", null);
    if (!restoreOn || !ss?.paths?.length) return;
    const ok = [];
    for (const p of ss.paths) if ((await D.size(p).catch(() => null)) != null) ok.push(p);
    if (!ok.length) return;
    for (const p of ok) tabs.push({ url: fileUrl(p), name: baseName(p), webId: tabs.length ? "web-" + ++webIds : curWeb });
    await switchTab(Math.min(Math.max(0, ok.indexOf(ss.paths[ss.active]) ), tabs.length - 1));
  } finally { sessionReady = true; saveSession(); }
}
function setRestore(on) {
  restoreOn = !!on;
  setSetting("open.restore", restoreOn);
  if ($("#set-restore")) $("#set-restore").checked = restoreOn;
}
/** A tab leaves this window and opens in a new one. */
async function moveTabToWindow(i) {
  const t = tabs[i];
  if (!t) return;
  if (i === tabIdx) await flushSave();
  try { await D.newWindow([urlPath(t.url)]); } catch (e) { toast("Could not open a new window: " + (e.message || e), 6000); return; }
  await closeTab(i, { remember: false });
}
function showTabMenu(i, x, y) {
  const m = $("#tab-menu");
  m.dataset.i = i;
  $("#tab-menu-window").hidden = tabs.length < 2;
  $("#tab-menu-reopen").disabled = !closedList.length;
  m.hidden = false;
  m.style.left = Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, x)) + "px";
  m.style.top = Math.max(8, Math.min(innerHeight - m.offsetHeight - 8, y)) + "px";
}
function initTabMenu() {
  const m = $("#tab-menu");
  m.addEventListener("click", (e) => {
    const a = e.target.closest("[data-t]")?.dataset.t;
    if (!a) return;
    m.hidden = true;
    const i = +m.dataset.i;
    if (a === "window") moveTabToWindow(i);
    else if (a === "reopen") reopenClosed();
    else if (a === "close") closeTab(i);
  });
  document.addEventListener("pointerdown", (e) => { if (!m.hidden && !m.contains(e.target)) m.hidden = true; }, true);
  window.addEventListener("focus", saveSession); // the window used last is the one that comes back
}

function setOpenMode(mode) {
  openMode = ["tab", "window", "replace"].includes(mode) ? mode : "tab";
  setSetting("open.mode", openMode);
  D?.setOpenMode?.(openMode).catch(() => {});
  $$('input[name="open-mode"]').forEach((x) => (x.checked = x.value === openMode));
  if ($("#set-open-mode")) $("#set-open-mode").value = openMode;
}

// ---- Open menu: recent files, and where new PDFs open
async function recentList(n = 12) {
  let list = [];
  try { list = await P.idbAll("recent"); } catch { /* no IDB */ }
  const cleared = +(await P.getSetting("recent.clearedAt", 0)) || 0;
  return list.filter((r) => r && (r.opened || 0) > cleared && (r.url || r.handle)).sort((a, b) => b.opened - a.opened).slice(0, n);
}

async function showOpenMenu(anchor) {
  const menu = $("#open-menu");
  const list = await recentList();
  const box = $("#recent-menu");
  box.replaceChildren(...list.map((r) => {
    const b = document.createElement("button");
    b.setAttribute("role", "menuitem");
    b.className = "recent-item";
    const where = r.url?.startsWith("file:") ? urlPath(r.url).replace(/\/[^/]*$/, "") : r.url ? new URL(r.url).host : "";
    const name = document.createElement("span");
    name.className = "recent-name";
    name.textContent = r.name;
    const sub = document.createElement("small");
    sub.textContent = [where, new Date(r.opened).toLocaleDateString()].filter(Boolean).join(" · ");
    b.append(name, sub);
    b.title = r.url?.startsWith("file:") ? urlPath(r.url) : r.url || r.name;
    b.onclick = () => { menu.hidden = true; openRecent(r); };
    if (DESK && !D?.requestFileGrant && r.url?.startsWith("file:")) {
      D.size(urlPath(r.url)).then((n) => { if (n == null) { b.disabled = true; sub.textContent = "Not found · " + sub.textContent; } }).catch(() => {});
    }
    return b;
  }));
  $("#recent-label").hidden = !list.length;
  $("#recent-empty").hidden = !!list.length;
  $("#menu-clear-recent").hidden = !list.length;
  $("#menu-reopen").hidden = !DESK || !closedList.length;
  $$('input[name="open-mode"]').forEach((x) => (x.checked = x.value === openMode));
  const r = anchor.getBoundingClientRect();
  menu.hidden = false;
  menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, r.left)) + "px";
  menu.style.top = r.bottom + 4 + "px";
}

function initOpenMenu() {
  const menu = $("#open-menu");
  $("#btn-open-more").onclick = (e) => {
    e.stopPropagation();
    if (!menu.hidden) { menu.hidden = true; return; }
    showOpenMenu(e.currentTarget);
  };
  menu.addEventListener("click", (e) => {
    const m = e.target.closest("[data-m]")?.dataset.m;
    if (!m) return;
    menu.hidden = true;
    if (m === "open") $("#btn-open").click();
    else if (m === "reopen") reopenClosed();
    else if (m === "clear-recent") { setSetting("recent.clearedAt", Date.now()); showRecent(); toast("Recent list cleared."); }
  });
  $$('input[name="open-mode"]').forEach((x) => (x.onchange = () => x.checked && setOpenMode(x.value)));
  $("#open-mode-wrap").hidden = !DESK;
  $("#set-open-row").hidden = !DESK;
  $("#set-open-mode").onchange = (e) => setOpenMode(e.target.value);
  $("#set-restore").onchange = (e) => setRestore(e.target.checked);
  if (D?.countDevice) {
    $("#set-count-row").hidden = false;
    D.countDevice().then((on) => ($("#set-count").checked = on), () => {});
    $("#set-count").onchange = (e) => D.countDevice(e.target.checked);
  }
  if (DESK) initTabMenu();
  $("#set-web-sleep").onchange = (e) => setWebSleep(e.target.value);
  document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !e.target.closest?.("#open-menu, #btn-open-more")) menu.hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") menu.hidden = true; });
}

// ---------------------------------------------------------------- document
function closeDoc() {
  S.editing?.commit();
  notePop?.close();
  hideNotePeek(true);
  io?.disconnect();
  tio?.disconnect();
  S.task?.destroy();
  Object.assign(S, { task: null, pdf: null, bytes: null, fp: null, vp1: [], pages: [], items: new Map(), undo: [], redo: [], texts: null, handle: null, url: null, xoppHandle: null, xoppLoaded: false, xoppFound: null, xoppIgnore: false, sel: null, editing: null });
  syncTextUi();
  S.find = { q: "", hits: [], idx: -1 };
  S.sel = null;
  pagesEl.replaceChildren();
  thumbsEl.replaceChildren();
  aiResetChat();
}

const NOTES_FILE = "inkwell-notes.json";

/** Inkwell's own notes attached to the PDF by an Edge-style save, or null. */
async function readFileNotes(pdf) {
  const att = await pdf.getAttachments().catch(() => null);
  if (!att) return null;
  // pdf.js 6 returns a Map id -> {filename} and loads content on demand; older versions an object with content.
  const list = att instanceof Map ? [...att.entries()] : Object.entries(att);
  for (const [id, a] of list) {
    if ((a?.filename || a?.rawFilename) !== NOTES_FILE) continue;
    try {
      const content = a.content || (await pdf.getAttachmentContent?.(id));
      if (!content || content.byteLength > MAX_NOTES_BYTES) continue;
      const j = JSON.parse(new TextDecoder().decode(content));
      const clean = sanitizeNotesPayload(j, pdf.numPages);
      if (clean) return clean;
    } catch { /* broken attachment: ignore */ }
  }
  return null;
}

function openDoc(bytes) {
  const task = pdfjsLib.getDocument({
    data: bytes.slice(),
    cMapUrl: PDFJS + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: PDFJS + "standard_fonts/",
    wasmUrl: PDFJS + "wasm/",
    iccUrl: PDFJS + "iccs/",
    isEvalSupported: false,
    enableXfa: false,
    // WebKit sometimes paints whole lines of loaded-font text at the wrong place (seen on the desktop app);
    // drawing the glyphs as paths avoids it.
    disableFontFace: WEBKIT,
  });
  task.onPassword = (update, reason) => {
    const p = prompt(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD ? "Wrong password. Try again:" : "This PDF is protected. Password:");
    if (p === null) task.destroy(); else update(p);
  };
  return task;
}

async function loadPdf(bytes, name, { handle = null, url = null } = {}) {
  const diskSize = bytes.length;
  await flushSave();
  closeDoc();
  let task = openDoc(bytes);
  let pdf = await task.promise;
  // Ink saved into the file earlier: take the editable copy, show the PDF without our annotations.
  const fileNotes = await readFileNotes(pdf);
  if (fileNotes) {
    try {
      const W = await import("./export.js");
      const r = await W.stripInkwell(bytes);
      if (r.removed) { task.destroy(); bytes = r.bytes; task = openDoc(bytes); pdf = await task.promise; }
    } catch (e) {
      console.warn("could not separate saved ink", e);
    }
  }
  S.task = task; S.pdf = pdf; S.bytes = bytes; S.name = name; S.handle = handle; S.url = url;
  // Saving rewrites the PDF and changes its fingerprint, so a file saved by Inkwell carries the original id.
  S.fp = fileNotes?.id || pdf.fingerprints[0] || name;
  S.file = { mode: "none", auto: S.file.auto, target: S.file.target, dirty: false, saving: false, pending: false, rewritable: undefined, fromFile: !!fileNotes, tried: false };
  S.diskSize = diskSize;
  const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)));
  S.vp1 = pages.map((p) => p.getViewport({ scale: 1 }));

  try {
    let note = await P.idbGet("notes", S.fp);
    if (fileNotes && !fileNotes.id && !note) {
      // Saved by an older version: the browser copy is under the pre-save fingerprint. Same name + newer = the same document.
      const all = await P.idbAll("notes").catch(() => []);
      note = all.filter((n) => n?.name === name && (n.updated || 0) > (fileNotes.updated || 0)).sort((a, b) => b.updated - a.updated)[0] || null;
    }
    // The browser copy is newer than the ink in the file (closed before the file was written): keep it, and save it into the file.
    if (note && fileNotes && (note.updated || 0) > (fileNotes.updated || 0) && JSON.stringify(note.pages || {}) !== JSON.stringify(fileNotes.pages || {})) {
      S.file.dirty = true;
      S.dirty = true;
      saveSoon();
    } else if (note && !fileNotes && Object.values(note.pages || {}).some((v) => v?.length) && url?.startsWith("file://")) {
      S.file.dirty = true; // ink only in the browser so far
    }
    if (fileNotes && !S.file.dirty) note = fileNotes;
    if (note?.pages) {
      for (const [k, v] of Object.entries(note.pages)) {
        const idx = +k;
        if (!Number.isInteger(idx) || idx < 0 || idx >= pdf.numPages || !Array.isArray(v)) continue;
        const clean = [];
        for (const raw of v) {
          const it = sanitizeItem(raw);
          if (!it) continue;
          if (it.type === "note" && it.html) it.html = sanitizeHtml(it.html);
          clean.push(it);
        }
        if (clean.length) S.items.set(idx, clean);
      }
    }
    const prev = await P.idbGet("recent", S.fp).catch(() => null);
    S.xoppHandle = prev?.xoppHandle || null;
    S.xoppIgnore = !!prev?.ignoreXopp;
    S.recent = { fp: S.fp, name, opened: Date.now(), pages: pdf.numPages, handle, url, xoppHandle: S.xoppHandle, ignoreXopp: S.xoppIgnore, pos: prev?.pos || null };
    await P.idbPut("recent", S.fp, S.recent);
  } catch (e) { console.warn("storage", e); }

  document.title = `${name} – Reefora PDF`;
  $("#welcome").hidden = true;
  $("#url-prompt").hidden = true;
  for (const id of ["#btn-save", "#btn-more", "#btn-autosave", "#btn-share", "#btn-image", "#btn-addpage", "#page-num", "#find-input"]) $(id).disabled = false;
  $("#page-count").textContent = `/ ${pdf.numPages}`;
  buildPages();
  buildThumbs();
  if (S.fit) S.scale = fitScale();
  applyScale(S.scale, false);
  updateUndoButtons();
  viewer.scrollTop = 0;
  restorePos();
  ensureFit(); // the scroll bar and panels settle after the first layout
  onScroll();
  restoreWebChat();
  aiResetChat();
  await initFileSave();
  if (!url) checkRememberedXopp();
}

function fitScale() {
  const maxW = Math.max(...S.vp1.map((v) => v.width), 1);
  // offsetWidth does not change when the scroll bar appears, so the fit stays the same before and after
  // (32 = page padding, 24 = room for the scroll bar).
  const avail = viewer.offsetWidth - 32 - 24;
  return Math.max(0.25, Math.min(4, avail / maxW));
}

/** Pages narrower than the view never scroll sideways (a popup or a text drag can push the view;
 *  the page then looked cut off on one side until the next zoom). */
let keepT = 0;
function keepPagesInView() {
  clearTimeout(keepT);
  keepT = setTimeout(() => {
    if (!viewer.scrollLeft || !S.pdf) return;
    const widest = Math.max(...S.pages.map((st) => st.el.offsetWidth), 0);
    if (widest + 32 <= viewer.clientWidth) viewer.scrollLeft = 0;
  }, 150);
}

/** Fit width: make the page match the view again. Safe to call often (it waits for things to settle). */
let fitT = 0;
function ensureFit() {
  clearTimeout(fitT);
  fitT = setTimeout(() => {
    if (!S.fit || !S.pdf) return;
    const s = fitScale();
    if (Math.abs(s - S.scale) > 0.001) applyScale(s);
    else if (viewer.scrollLeft) viewer.scrollLeft = 0;
  }, 120);
}

let io = null, tio = null;

function buildPages() {
  io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const i = +e.target.dataset.index;
      S.pages[i].visible = e.isIntersecting;
      if (e.isIntersecting) renderPage(i);
    }
    releaseFarPages();
  }, { root: viewer, rootMargin: "800px 0px" });
  S.pages = S.vp1.map((vp, i) => {
    const el = document.createElement("div");
    el.className = "page loading";
    el.dataset.index = i;
    const hl = document.createElement("canvas");
    hl.className = "hl";
    const ink = document.createElement("canvas");
    ink.className = "ink";
    el.append(hl, ink);
    pagesEl.append(el);
    io.observe(el);
    attachInk(ink, i);
    return { el, hl, ink, pdfCanvas: null, textDiv: null, rendered: 0, rendering: 0, task: null, visible: false };
  });
}

// Memory: each rendered page holds three page-sized canvases (PDF, highlights, ink),
// tens of MB at high zoom. Keep only a few off-screen ones.
const KEEP_PAGES = 6;
function releaseFarPages() {
  const live = S.pages.filter((p) => p.rendered && !p.visible);
  if (S.pages.filter((p) => p.rendered).length <= KEEP_PAGES) return;
  for (const p of live) {
    p.task?.cancel();
    if (p.pdfCanvas) p.pdfCanvas.width = p.pdfCanvas.height = 0; // frees the pixels now, not at GC
    p.pdfCanvas?.remove(); p.pdfCanvas = null;
    const n = S.pages.indexOf(p) + 1;
    S.pdf?.getPage(n).then((pg) => pg.cleanup()).catch(() => {}); // pdf.js's cached data for the page
    p.textDiv?.remove(); p.textDiv = null;
    p.ink.width = p.ink.height = 0;
    p.hl.width = p.hl.height = 0;
    p.rendered = 0; p.rendering = 0;
    p.el.classList.add("loading");
  }
}

async function renderPage(i) {
  const st = S.pages[i];
  const scale = S.scale;
  if (!st || st.rendered === scale || st.rendering === scale) return;
  st.rendering = scale;
  st.task?.cancel();
  try {
    const page = await S.pdf.getPage(i + 1);
    const vp = page.getViewport({ scale });
    const r = dpr();
    const canvas = document.createElement("canvas");
    canvas.className = "pdf";
    canvas.width = Math.floor(vp.width * r);
    canvas.height = Math.floor(vp.height * r);
    const task = page.render({ canvasContext: canvas.getContext("2d"), viewport: vp, transform: r !== 1 ? [r, 0, 0, r, 0, 0] : null });
    st.task = task;
    await task.promise;
    if (S.scale !== scale || S.pages[i] !== st) return;
    if (st.pdfCanvas) st.pdfCanvas.width = st.pdfCanvas.height = 0;
    st.pdfCanvas?.remove();
    st.el.prepend(canvas);
    st.pdfCanvas = canvas;
    const div = document.createElement("div");
    div.className = "textLayer";
    const tl = new pdfjsLib.TextLayer({ textContentSource: page.streamTextContent(), container: div, viewport: vp });
    await tl.render();
    if (S.scale !== scale || S.pages[i] !== st) return;
    const end = document.createElement("div");
    end.className = "endOfContent";
    div.append(end);
    st.textDiv?.remove();
    st.pdfCanvas.after(div);
    st.textDiv = div;
    st.rendered = scale;
    st.el.classList.remove("loading");
    sizeInk(i);
    drawInk(i);
    markFindHits(i);
    st.onRendered?.();
    st.onRendered = null;
  } catch (e) {
    if (e?.name !== "RenderingCancelledException") console.error("render", i, e);
  } finally {
    if (st.rendering === scale) st.rendering = 0;
  }
}

function applyScale(scale, keepPosition = true) {
  const before = keepPosition ? anchorPoint() : null;
  S.scale = scale;
  S.pages.forEach((st, i) => {
    const vp = S.vp1[i];
    st.el.style.width = `${Math.floor(vp.width * scale)}px`;
    st.el.style.height = `${Math.floor(vp.height * scale)}px`;
    st.el.style.setProperty("--scale-factor", scale);
    if (st.rendered) { sizeInk(i); drawInk(i); }
  });
  notePop?.place();
  hideNotePeek(true);
  const zs = $("#zoom");
  const match = [...zs.options].find((o) => +o.value && Math.abs(+o.value - scale) < 0.001);
  if (S.fit) zs.value = "fit";
  else if (match) zs.value = match.value;
  else { const c = zs.querySelector('[value="custom"]'); c.textContent = Math.round(scale * 100) + "%"; zs.value = "custom"; }
  if (before) restoreAnchor(before);
  S.pages.forEach((st, i) => { if (st.visible) renderPage(i); });
  placeWeb(); // the AI web view sits over the side panel: keep it exactly there
  setSetting("zoom", S.fit ? "fit" : scale);
}

function anchorPoint() {
  const st = S.pages[S.cur];
  if (!st) return null;
  const top = st.el.offsetTop;
  return { i: S.cur, frac: (viewer.scrollTop - top) / st.el.offsetHeight, x: viewer.scrollLeft / Math.max(1, pagesEl.scrollWidth) };
}
function restoreAnchor(a) {
  const st = S.pages[a.i];
  viewer.scrollTop = st.el.offsetTop + a.frac * st.el.offsetHeight;
  viewer.scrollLeft = a.x * pagesEl.scrollWidth;
}

// Touch screens: two fingers pinch to zoom (around the fingers) and drag to scroll.
function watchPinch() {
  const touches = new Map();
  let pinch = null, hold = false;
  const two = () => {
    const [a, b] = [...touches.values()];
    return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 };
  };
  const zoomAt = (scale, g) => {
    if (Math.abs(scale - S.scale) < 0.005) return;
    const r = viewer.getBoundingClientRect();
    const fx = g.x - r.left, fy = g.y - r.top;
    const cx = viewer.scrollLeft + fx, cy = viewer.scrollTop + fy, k = scale / S.scale;
    S.fit = false;
    applyScale(Math.round(scale * 100) / 100, false);
    viewer.scrollLeft = cx * k - fx;
    viewer.scrollTop = cy * k - fy;
  };
  const stop = (e) => { e.stopPropagation(); if (e.cancelable) e.preventDefault(); };
  // Detect stylus hover/approach early so a palm landing right before the nib is rejected.
  const notePenProximity = (e) => {
    if (!isPenPointer(e)) return;
    S.penSeen = true;
    S.penUntil = Math.max(S.penUntil, performance.now() + 450);
    // Cancel any palm touch pan/pinch that started just before the stylus approached.
    if (touches.size || hold || pinch) {
      touches.clear(); pinch = null; hold = false;
      document.querySelectorAll(".page > canvas.ink").forEach((c) => c._abortTouch?.());
    }
  };
  viewer.addEventListener("pointerenter", notePenProximity, true);
  viewer.addEventListener("pointermove", notePenProximity, true);
  viewer.addEventListener("pointerdown", (e) => {
    if (isPenPointer(e)) { notePenProximity(e); return; }
    if (e.pointerType !== "touch") return;
    if (palmBlocked()) return stop(e);
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (hold) return stop(e);
    if (touches.size !== 2 || !S.pdf) return;
    document.querySelectorAll(".page > canvas.ink").forEach((c) => c._abortTouch?.());
    pinch = { ...two(), scale: S.scale, want: S.scale, t: 0 };
    hold = true;
    stop(e);
  }, true);
  viewer.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "touch" || !touches.has(e.pointerId)) return;
    if (palmBlocked()) { touches.delete(e.pointerId); pinch = null; hold = false; return stop(e); }
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (!hold) return;
    stop(e);
    if (!pinch || touches.size < 2) return;
    const g = two();
    viewer.scrollLeft -= g.x - pinch.x;
    viewer.scrollTop -= g.y - pinch.y;
    pinch.x = g.x; pinch.y = g.y;
    pinch.want = Math.max(0.25, Math.min(5, pinch.scale * g.d / pinch.d));
    const now = performance.now();
    if (now - pinch.t > 180 && Math.abs(pinch.want - S.scale) / S.scale > 0.02) { pinch.t = now; zoomAt(pinch.want, g); }
  }, true);
  const up = (e) => {
    if (e.pointerType !== "touch" || !touches.has(e.pointerId)) return;
    if (pinch && touches.size === 2 && !palmBlocked()) { zoomAt(pinch.want, two()); pinch = null; }
    touches.delete(e.pointerId);
    if (hold) stop(e);
    if (!touches.size) hold = false; // the other finger stays a scroll/zoom gesture until it lifts
  };
  viewer.addEventListener("pointerup", up, true);
  viewer.addEventListener("pointercancel", up, true);
}

function zoomBy(f) {
  S.fit = false;
  applyScale(Math.max(0.25, Math.min(5, Math.round(S.scale * f * 100) / 100)));
}

function goToPage(n, { quote = "", flash = true } = {}) {
  const i = Math.max(0, Math.min(S.pages.length - 1, n - 1));
  const st = S.pages[i];
  if (!st) return;
  viewer.scrollTo({ top: st.el.offsetTop - 12, behavior: "auto" });
  if (flash) { st.el.classList.remove("flash"); void st.el.offsetWidth; st.el.classList.add("flash"); }
  if (quote) {
    const doFlash = () => flashQuote(i, quote);
    if (st.rendered === S.scale && st.textDiv) doFlash();
    else st.onRendered = doFlash;
  }
}

function norm(s) { return s.toLowerCase().replace(/\s+/g, " ").trim(); }

function flashQuote(i, quote) {
  const st = S.pages[i];
  if (!st.textDiv) return;
  const spans = $$("span", st.textDiv).filter((s) => !s.children.length);
  const q = norm(quote);
  const words = q.split(" ");
  // Try the longest prefix of the quote that a span contains (spans hold lines or parts of lines).
  let found = [];
  for (let k = Math.min(words.length, 6); k >= 2 && !found.length; k--) {
    const needle = words.slice(0, k).join(" ");
    found = spans.filter((s) => norm(s.textContent).includes(needle));
  }
  if (!found.length) found = spans.filter((s) => { const t = norm(s.textContent); return t.length > 8 && q.includes(t); });
  if (!found.length) return;
  found.slice(0, 6).forEach((s) => s.classList.add("flash"));
  found[0].scrollIntoView({ block: "center" });
  setTimeout(() => found.forEach((s) => s.classList.remove("flash")), 2600);
}

// ---- where you left off: page + scroll position per PDF (stored in its "recent" entry)
function restorePos() {
  const pos = S.recent?.pos;
  if (!pos || !S.pages.length) return;
  const st = S.pages[Math.min(S.pages.length - 1, Math.max(0, pos.page | 0))];
  viewer.scrollTop = st.el.offsetTop + Math.min(1, Math.max(0, +pos.frac || 0)) * st.el.offsetHeight;
}
const savePos = debounce(() => {
  if (!S.recent || S.recent.fp !== S.fp || !S.pages.length) return;
  const st = S.pages[S.cur];
  if (!st) return;
  const frac = Math.round(Math.min(1, Math.max(0, (viewer.scrollTop - st.el.offsetTop) / Math.max(1, st.el.offsetHeight))) * 1000) / 1000;
  if (S.recent.pos?.page === S.cur && S.recent.pos?.frac === frac) return;
  const pos = (S.recent.pos = { page: S.cur, frac }), fp = S.fp;
  // read-modify-write: other code updates the same entry (e.g. the .xopp handle)
  P.idbGet("recent", fp).then((r) => P.idbPut("recent", fp, { ...(r || S.recent), pos })).catch(() => {});
}, 500);

// current page tracking
let scrollRaf = 0;
function onScroll() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    if (!S.pages.length) return;
    savePos();
    const mid = viewer.scrollTop + viewer.clientHeight * 0.35;
    let cur = 0;
    for (let i = 0; i < S.pages.length; i++) {
      if (S.pages[i].el.offsetTop <= mid) cur = i; else break;
    }
    if (cur !== S.cur || $("#page-num").value !== String(cur + 1)) {
      S.cur = cur;
      $("#page-num").value = cur + 1;
      $$(".thumb.current").forEach((t) => t.classList.remove("current"));
      const t = thumbsEl.children[cur];
      if (t) {
        t.classList.add("current");
        const r = t.getBoundingClientRect(), pr = thumbsEl.getBoundingClientRect();
        if (r.top < pr.top || r.bottom > pr.bottom) t.scrollIntoView({ block: "nearest" });
      }
    }
  });
}

// ---------------------------------------------------------------- thumbnails
const THUMB_W = 120;
function buildThumbs() {
  tio = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) renderThumb(+e.target.dataset.index);
  }, { root: thumbsEl, rootMargin: "300px 0px" });
  S.vp1.forEach((vp, i) => {
    const b = document.createElement("button");
    b.className = "thumb";
    b.dataset.index = i;
    b.title = `Page ${i + 1}`;
    const c = document.createElement("canvas");
    const h = Math.round((THUMB_W * vp.height) / vp.width);
    c.style.width = THUMB_W + "px";
    c.style.height = h + "px";
    b.append(c, document.createTextNode(String(i + 1)));
    b.onclick = () => goToPage(i + 1, { flash: false });
    thumbsEl.append(b);
    tio.observe(b);
  });
}

async function renderThumb(i) {
  const b = thumbsEl.children[i];
  if (!b || b.dataset.done) return;
  b.dataset.done = "1";
  const c = b.querySelector("canvas");
  const page = await S.pdf.getPage(i + 1);
  const scale = (THUMB_W / S.vp1[i].width) * dpr();
  const vp = page.getViewport({ scale });
  c.width = Math.floor(vp.width);
  c.height = Math.floor(vp.height);
  await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise.catch(() => {});
  b._base = await createImageBitmap(c).catch(() => null);
  drawThumbInk(i);
}

function drawThumbInk(i) {
  const b = thumbsEl.children[i];
  if (!b?._base) return;
  const c = b.querySelector("canvas");
  const ctx = c.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(b._base, 0, 0);
  const s = c.width / S.vp1[i].width;
  ctx.setTransform(s, 0, 0, s, 0, 0);
  for (const it of S.items.get(i) || []) drawItem(ctx, it);
}
const thumbDirty = new Set();
const flushThumbs = debounce(() => { thumbDirty.forEach(drawThumbInk); thumbDirty.clear(); }, 400);
function refreshThumbInk(i) {
  if (i === undefined) S.pages.forEach((_, k) => thumbDirty.add(k)); else thumbDirty.add(i);
  flushThumbs();
}

// ---------------------------------------------------------------- ink
function sizeInk(i) {
  const st = S.pages[i];
  const vp = S.vp1[i];
  const w = Math.floor(vp.width * S.scale * dpr()), h = Math.floor(vp.height * S.scale * dpr());
  if (st.ink.width !== w || st.ink.height !== h) { st.ink.width = w; st.ink.height = h; }
  if (st.hl.width !== w || st.hl.height !== h) { st.hl.width = w; st.hl.height = h; }
}

function inkCtx(i) {
  const c = S.pages[i].ink.getContext("2d");
  const k = S.scale * dpr();
  c.setTransform(k, 0, 0, k, 0, 0);
  return c;
}

function drawInk(i, extra = null) {
  const st = S.pages[i];
  if (!st || !st.ink.width) return;
  const ctx = st.ink.getContext("2d");
  const hctx = st.hl.getContext("2d");
  const k = S.scale * dpr();
  for (const c of [ctx, hctx]) {
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    c.setTransform(k, 0, 0, k, 0, 0);
  }
  const hls = [];
  for (const it of S.items.get(i) || []) if (!it._editing) { if (isHl(it)) hls.push(it); drawItem(isHl(it) ? hctx : ctx, it); }
  if (extra) { if (isHl(extra)) hls.push(extra); drawItem(isHl(extra) ? hctx : ctx, extra); }
  if (BAKE_HL && hls.length) bakeHl(st, hls, k);
  if (S.sel?.page === i) drawSelection(ctx, S.sel.item);
  syncNoteHits(i);
}

// WebKit (the Linux desktop app) ignores CSS mix-blend-mode on canvases, so full-strength highlights
// would hide the text under them. There the page is multiplied into the highlight layer instead.
const BAKE_HL = WEBKIT;
if (BAKE_HL) document.documentElement.classList.add("hl-baked");
let bakeMask = null;
function bakeHl(st, items, k) {
  const src = st.pdfCanvas, hl = st.hl;
  if (!src?.width || !hl.width) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) {
    const r = it.width / 2 + 2;
    for (let j = 0; j < it.pts.length; j += 2) {
      x0 = Math.min(x0, it.pts[j] - r); x1 = Math.max(x1, it.pts[j] + r);
      y0 = Math.min(y0, it.pts[j + 1] - r); y1 = Math.max(y1, it.pts[j + 1] + r);
    }
  }
  const x = Math.max(0, Math.floor(x0 * k)), y = Math.max(0, Math.floor(y0 * k));
  const w = Math.min(hl.width, Math.ceil(x1 * k)) - x, h = Math.min(hl.height, Math.ceil(y1 * k)) - y;
  if (!(w > 0 && h > 0)) return;
  bakeMask ||= document.createElement("canvas");
  if (bakeMask.width < w || bakeMask.height < h) { bakeMask.width = Math.max(bakeMask.width, w); bakeMask.height = Math.max(bakeMask.height, h); }
  const m = bakeMask.getContext("2d");
  m.clearRect(0, 0, w, h);
  m.drawImage(hl, x, y, w, h, 0, 0, w, h); // the highlight shapes, kept as a mask
  const c = hl.getContext("2d");
  const sx = src.width / hl.width, sy = src.height / hl.height;
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.beginPath(); c.rect(x, y, w, h); c.clip();
  c.globalCompositeOperation = "multiply";
  c.drawImage(src, x * sx, y * sy, w * sx, h * sy, x, y, w, h);
  c.globalCompositeOperation = "destination-in";
  c.drawImage(bakeMask, 0, 0, w, h, x, y, w, h);
  c.restore();
}

// ---------------------------------------------------------------- comments (sticky notes)
let notePop = null, noteClosed = null;

/** Clickable spots over the comment icons: hover shows the comment, click opens it for editing. */
function syncNoteHits(i) {
  const st = S.pages[i];
  if (!st) return;
  st.el.querySelectorAll(".note-hit").forEach((n) => n.remove());
  for (const it of S.items.get(i) || []) {
    if (it.type !== "note") continue;
    const b = document.createElement("button");
    b.className = "note-hit";
    b.setAttribute("aria-label", "Comment: " + (it.text || ""));
    Object.assign(b.style, { left: it.x * S.scale + "px", top: it.y * S.scale + "px", width: NOTE_SIZE * S.scale + "px", height: NOTE_SIZE * S.scale + "px" });
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault(); e.stopPropagation();
      hideNotePeek(true);
      if (noteClosed?.item === it && Date.now() - noteClosed.t < 400) return; // this click closed it
      openNote(i, it);
    });
    b.addEventListener("pointerenter", () => showNotePeek(i, it));
    b.addEventListener("pointerleave", () => hideNotePeek());
    st.el.append(b);
  }
}

/** Put a comment box next to its icon, inside the page when it can be. */
function placeNoteBox(box, i, item) {
  const k = S.scale, pw = S.vp1[i].width * k, ph = S.vp1[i].height * k, w = box.offsetWidth, h = box.offsetHeight;
  let left = (item.x + NOTE_SIZE + 4) * k;
  if (left + w > pw) left = Math.max(0, item.x * k - w - 4);
  box.style.left = left + "px";
  box.style.top = Math.max(0, Math.min(item.y * k, ph - h - 4)) + "px";
}

// Read-only preview while the mouse is over a comment icon (the mouse can move into it to scroll).
let notePeek = null, peekTimer = 0;
function showNotePeek(i, it) {
  clearTimeout(peekTimer);
  if (notePop?.item === it) return;
  if (notePeek?.item === it) return;
  hideNotePeek(true);
  const box = document.createElement("div");
  box.className = "note-pop note-peek";
  const body = document.createElement("div");
  body.className = "note-body";
  body.innerHTML = sanitizeHtml(noteHtml(it));
  box.append(body);
  box.addEventListener("pointerenter", () => clearTimeout(peekTimer));
  box.addEventListener("pointerleave", () => hideNotePeek());
  S.pages[i].el.append(box);
  placeNoteBox(box, i, it);
  notePeek = { item: it, box };
}
function hideNotePeek(now = false) {
  clearTimeout(peekTimer);
  const go = () => { notePeek?.box.remove(); notePeek = null; };
  if (now) go(); else peekTimer = setTimeout(go, 250);
}

// Formatting bar of the comment editor: bold, italic, underline, strikethrough, text colour.
const NOTE_COLORS = ["#202020", "#d32f2f", "#1565c0", "#2e7d32", "#ef6c00", "#7b1fa2"];
const NOTE_FMT = '<div class="note-fmt" role="toolbar" aria-label="Formatting">' +
  '<button type="button" data-f="bold" title="Bold (Ctrl+B)"><b>B</b></button>' +
  '<button type="button" data-f="italic" title="Italic (Ctrl+I)"><i>I</i></button>' +
  '<button type="button" data-f="underline" title="Underline (Ctrl+U)"><u>U</u></button>' +
  '<button type="button" data-f="strikeThrough" title="Strikethrough"><s>S</s></button>' +
  '<span class="note-fmt-sep"></span>' +
  NOTE_COLORS.map((c) => `<button type="button" class="note-fc" data-fc="${c}" style="--c:${c}" title="Text colour"></button>`).join("") +
  '<label class="note-fc note-fc-custom" title="Other colour"><input type="color" value="#d32f2f"></label></div>';
function initNoteFormat(box, ed) {
  const bar = box.querySelector(".note-fmt");
  let saved = null;
  const inEd = (r) => r && ed.contains(r.commonAncestorContainer);
  const keep = () => { const s = getSelection(); if (s.rangeCount && inEd(s.getRangeAt(0))) saved = s.getRangeAt(0).cloneRange(); };
  const restore = () => {
    ed.focus();
    if (saved) { const s = getSelection(); s.removeAllRanges(); s.addRange(saved); }
  };
  const sync = () => bar.querySelectorAll("[data-f]").forEach((b) => b.classList.toggle("on", document.queryCommandState(b.dataset.f)));
  const color = (c) => {
    restore();
    document.execCommand("styleWithCSS", false, true);
    document.execCommand("foreColor", false, c);
    document.execCommand("styleWithCSS", false, false);
    keep();
  };
  // Buttons never take the focus, so the selected words stay selected.
  bar.addEventListener("mousedown", (e) => { if (!e.target.closest("input, label")) e.preventDefault(); });
  bar.addEventListener("click", (e) => {
    const f = e.target.closest("[data-f]")?.dataset.f;
    const c = e.target.closest("[data-fc]")?.dataset.fc;
    if (f) { restore(); document.execCommand("styleWithCSS", false, false); document.execCommand(f); keep(); sync(); }
    else if (c) color(c);
  });
  const pick = bar.querySelector("input[type=color]");
  pick.addEventListener("pointerdown", keep);
  pick.addEventListener("input", () => color(pick.value));
  pick.addEventListener("change", () => color(pick.value));
  for (const ev of ["keyup", "mouseup", "input", "focus"]) ed.addEventListener(ev, () => { keep(); sync(); });
}

/** Open the comment box for a note; isNew: the note was just placed (dropped again if left empty). */
function openNote(i, item, isNew = false) {
  S.editing?.commit();
  notePop?.close();
  hideNotePeek(true);
  if (S.sel) select(null, null);
  const st = S.pages[i];
  const list = itemsOf(i);
  if (isNew) { list.push(item); drawInk(i); }
  const box = document.createElement("div");
  box.className = "note-pop";
  box.innerHTML = '<div class="note-head"><span>Comment</span><button type="button" data-n="del" title="Delete this comment">Delete</button><button type="button" data-n="ok" title="Close (Esc)">Done</button></div>' + NOTE_FMT + '<div class="note-body" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Comment" data-ph="Write or paste a comment…"></div>';
  const ed = box.querySelector(".note-body");
  const before = { text: item.text || "", html: item.html };
  ed.innerHTML = sanitizeHtml(noteHtml(item));
  const place = () => placeNoteBox(box, i, item);
  // Paste keeps the formatting (cleaned); plain text keeps its line breaks.
  ed.addEventListener("paste", (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    e.preventDefault();
    const html = dt.getData("text/html");
    // AI chats copy formulas as LaTeX ($5\text{ kcal}$): pasted as readable text instead.
    const clean = html ? sanitizeHtml(untexHtml(html)) : textToHtml(untex(dt.getData("text/plain")));
    if (clean) document.execCommand("insertHTML", false, clean);
  });
  ed.addEventListener("input", () => place());
  initNoteFormat(box, ed);
  // Links in a comment open in a new tab with Ctrl/Cmd+click (a plain click edits).
  ed.addEventListener("click", (e) => {
    const a = e.target.closest("a[href]");
    if (a && (e.ctrlKey || e.metaKey)) { e.preventDefault(); openLink(a.href); }
  });
  let done = false;
  const close = (del = false) => {
    if (done) return;
    done = true;
    box.remove();
    if (notePop?.item === item) notePop = null;
    noteClosed = { item, t: Date.now() };
    setTimeout(() => { syncTextUi(); syncColorUi(); }, 0);
    let html = sanitizeHtml(ed.innerHTML);
    const text = htmlToText(html);
    if (!text) html = "";
    const k = list.indexOf(item);
    if (isNew) {
      if (text && !del) { Object.assign(item, { text, html }); pushOp({ t: "add", page: i, item }); }
      else { if (k >= 0) list.splice(k, 1); drawInk(i); }
    } else if (del || !text) {
      Object.assign(item, before);
      if (k >= 0) { list.splice(k, 1); pushOp({ t: "remove", page: i, list: [[k, item]] }); }
    } else if (html !== sanitizeHtml(noteHtml(before))) {
      Object.assign(item, { text, html });
      pushOp({ t: "edit", page: i, item, before, after: { text, html } });
    } else drawInk(i);
  };
  box.addEventListener("click", (e) => {
    const n = e.target.closest("[data-n]")?.dataset.n;
    if (n) close(n === "del");
  });
  ed.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") { ev.preventDefault(); close(); saveToFile(true); return; }
    if (ev.key === "Escape" || (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey))) { ev.preventDefault(); close(); }
  });
  st.el.append(box);
  place();
  notePop = { page: i, item, close, place };
  syncTextUi();
  syncColorUi();
  const focus = () => {
    ed.focus();
    const r = document.createRange();
    r.selectNodeContents(ed);
    r.collapse(false);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  };
  focus();
  setTimeout(() => { if (!done && document.activeElement !== ed) focus(); }, 0);
}

/** The comment the colour buttons act on: the open one, else the one picked with Move. */
function activeNote() {
  if (notePop) return notePop;
  if (S.sel?.item?.type === "note") return { page: S.sel.page, item: S.sel.item };
  return null;
}

function noteColor(c) {
  const it = notePop?.item;
  if (!it) return false;
  const before = { color: it.color.slice() }, after = { color: [...hexToRgb(c), 1] };
  it.color = after.color.slice();
  if (itemsOf(notePop.page).includes(it)) pushOp({ t: "edit", page: notePop.page, item: it, before, after });
  S.color.note = c;
  P.setSetting("colors", S.color);
  syncColorUi();
  return true;
}

const HANDLE = 9; // CSS px
function drawSelection(ctx, it) {
  const [x0, y0, x1, y1] = itemBounds(it);
  const px = 1 / S.scale;
  ctx.save();
  ctx.lineWidth = 1.2 * px;
  ctx.strokeStyle = "#2f5fd0";
  ctx.setLineDash([5 * px, 3 * px]);
  ctx.strokeRect(x0 - 2 * px, y0 - 2 * px, x1 - x0 + 4 * px, y1 - y0 + 4 * px);
  if (it.type === "image" || it.type === "text") {
    ctx.setLineDash([]);
    ctx.fillStyle = "#fff";
    const h = HANDLE * px;
    ctx.fillRect(x1 - h / 2, y1 - h / 2, h, h);
    ctx.strokeRect(x1 - h / 2, y1 - h / 2, h, h);
  }
  ctx.restore();
}

function onHandle(it, x, y) {
  if (it.type !== "image" && it.type !== "text") return false;
  const [, , x1, y1] = itemBounds(it);
  const r = HANDLE / S.scale;
  return Math.abs(x - x1) <= r && Math.abs(y - y1) <= r;
}

/** Resize a text box to width nw (points). Wrap mode sets the box width (text re-wraps);
 *  scale mode grows/shrinks the font with the box. Shift flips the mode for this drag. */
function resizeText(item, start, nw, flip) {
  if (S.textScale !== !!flip) {
    item.size = clampSize(start.size0 * Math.max(0.05, nw) / start.w0);
    if (start.w > 0) item.w = start.w * item.size / start.size0;
  } else {
    item.w = Math.max(item.size * 1.2, nw);
  }
}
const textStart = (it) => { const b = itemBounds(it); return { w0: Math.max(1, b[2] - b[0]), size0: it.size, w: it.w }; };

function topItemAt(i, x, y) {
  const list = S.items.get(i) || [];
  for (let k = list.length - 1; k >= 0; k--) if (hitItem(list[k], x, y, 6 / S.scale)) return list[k];
  return null;
}

function select(page, item) {
  const old = S.sel;
  S.sel = item ? { page, item } : null;
  if (old && old.page !== page) drawInk(old.page);
  if (page != null) drawInk(page);
  syncTextUi();
  syncColorUi();
}

function pdfPoint(canvas, e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) / S.scale, (e.clientY - r.top) / S.scale];
}

function capture(el, e) {
  try { el.setPointerCapture(e.pointerId); } catch { /* synthetic or finished pointer */ }
}

function attachInk(canvas, i) {
  let stroke = null, erasing = null, raf = 0, base = null, panning = null, moving = null, boxing = null, hlText = null;
  let activeId = null, activeType = null, lastPr = 0.45;
  // Highlighter started on text: it marks whole characters, like a text selection (as in Edge).
  const hlTextMove = () => {
    raf = 0;
    if (!hlText) return;
    const c = snapCaret(hlText.x, hlText.y);
    if (c) try { getSelection().setBaseAndExtent(hlText.a.node, hlText.a.offset, c.node, c.offset); } catch {}
  };

  const frame = () => {
    raf = 0;
    if (!stroke) return;
    const st = S.pages[i];
    if (BAKE_HL && isHl(stroke)) { drawInk(i, stroke); return; }
    const layer = isHl(stroke) ? st.hl : st.ink;
    const ctx = layer.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, layer.width, layer.height);
    if (base) ctx.drawImage(base, 0, 0);
    const k = S.scale * dpr();
    ctx.setTransform(k, 0, 0, k, 0, 0);
    drawItem(ctx, stroke);
  };

  const addPoint = (e, first = false) => {
    const [x, y] = pdfPoint(canvas, e);
    stroke.pts.push(x, y);
    if (stroke.pr) {
      const raw = typeof e.pressure === "number" && Number.isFinite(e.pressure) ? e.pressure : 0;
      if (first) lastPr = raw > 0 ? raw : 0.35;
      else if (raw > 0) lastPr = lastPr * 0.35 + raw * 0.65;
      stroke.pr.push(pressureWidth(stroke.width, lastPr));
    }
  };

  const releasePen = () => {
    if (activeType !== "pen") return;
    S.penActive = Math.max(0, S.penActive - 1);
    S.penUntil = Math.max(S.penUntil, performance.now() + 350);
    document.body.classList.toggle("pen-drawing", S.penActive > 0);
  };

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const pen = isPenPointer(e);
    if (pen) {
      S.penSeen = true;
      S.penUntil = Math.max(S.penUntil, performance.now() + 450);
      // If a palm touch started panning just before the stylus landed, cancel the palm pan so the stylus wins.
      if (activeType === "touch") end();
      if (activeId !== null) return;
    } else if (e.pointerType === "touch") {
      // Reject palm/finger touches while a stylus is active or hovering nearby.
      if (activeType === "pen" || palmBlocked()) { if (e.cancelable) e.preventDefault(); return; }
      if (activeId !== null) return;
      // With a stylus around, fingers scroll instead of drawing.
      if (S.penSeen) {
        activeId = e.pointerId;
        activeType = "touch";
        panning = { x: e.clientX, y: e.clientY, sl: viewer.scrollLeft, st: viewer.scrollTop };
        capture(canvas, e);
        return;
      }
    } else if (activeId !== null) {
      return;
    }
    hideSelbar();
    S.editing?.commit();
    // Drawing never keeps focus in a text box, so tool shortcut keys keep working.
    if (document.activeElement?.matches?.("input, textarea")) document.activeElement.blur();
    // Stylus eraser end, or the barrel button held down: erase, whatever the tool is.
    const tool = isPenEraser(e) ? "eraser" : S.tool;
    if (tool === "note") {
      e.preventDefault();
      const [x, y] = pdfPoint(canvas, e);
      const hit = [...itemsOf(i)].reverse().find((it) => it.type === "note" && hitItem(it, x, y, 2));
      if (hit) { openNote(i, hit); return; }
      const vp = S.vp1[i], half = NOTE_SIZE / 2;
      openNote(i, {
        type: "note", text: "", color: [...hexToRgb(S.color.note), 1],
        x: Math.max(0, Math.min(vp.width - NOTE_SIZE, x - half)), y: Math.max(0, Math.min(vp.height - NOTE_SIZE, y - half)),
      }, true);
      return;
    }
    if (tool === "text") {
      e.preventDefault();
      const [x, y] = pdfPoint(canvas, e);
      const hit = [...itemsOf(i)].reverse().find((it) => it.type === "text" && hitItem(it, x, y, 2));
      if (hit) { editText(i, hit); return; }
      // Click = a text box that grows with the text; drag = a box of that width (the text wraps).
      activeId = e.pointerId; activeType = pen ? "pen" : e.pointerType;
      if (pen) { S.penActive++; document.body.classList.add("pen-drawing"); }
      capture(canvas, e);
      boxing = { x0: x, y0: y, x, y, el: null };
      return;
    }
    if (tool === "move") {
      e.preventDefault();
      const [x, y] = pdfPoint(canvas, e);
      const cur = S.sel?.page === i ? S.sel.item : null;
      const resize = cur && onHandle(cur, x, y);
      const it = resize ? cur : topItemAt(i, x, y);
      select(i, it);
      if (it) {
        activeId = e.pointerId; activeType = pen ? "pen" : e.pointerType;
        if (pen) { S.penActive++; document.body.classList.add("pen-drawing"); }
        capture(canvas, e);
        moving = { it, x0: x, y0: y, lx: x, ly: y, resize, before: geometry(it), ratio: it.type === "image" ? it.h / it.w : 1,
          text: it.type === "text" ? textStart(it) : null };
      }
      return;
    }
    activeId = e.pointerId;
    activeType = pen ? "pen" : e.pointerType;
    if (pen) { S.penActive++; document.body.classList.add("pen-drawing"); }
    capture(canvas, e);
    e.preventDefault();
    // On desktop/browser, highlighter over text snaps to characters; on Android tablet stylus, freehand marker avoids OS selection handles.
    if (tool === "highlighter" && e.pointerType !== "touch" && !(D?.android && pen) && !e.ctrlKey) {
      snapReset();
      const a = snapOnText(e.clientX, e.clientY) && snapCaret(e.clientX, e.clientY);
      if (a) {
        hlText = { a, x: e.clientX, y: e.clientY };
        const [r, g, b] = hlColor(S.color.highlighter).map((v) => Math.round(v * 255));
        document.body.style.setProperty("--hl-drag", `rgba(${r}, ${g}, ${b}, .5)`);
        document.body.classList.add("hl-drag");
        snapDragging = true;
        getSelection().collapse(a.node, a.offset);
        return;
      }
    }
    if (tool === "pen" || tool === "highlighter") {
      const w = WIDTHS[tool][S.widthIdx[tool]];
      const c = hexToRgb(S.color[tool]);
      stroke = {
        type: "stroke", tool, color: tool === "highlighter" ? hlColor(S.color.highlighter) : [...c, 1], width: w,
        pts: [], pr: tool === "pen" && pen ? [] : null,
      };
      base = document.createElement("canvas");
      base.width = canvas.width; base.height = canvas.height;
      base.getContext("2d").drawImage(tool === "highlighter" ? S.pages[i].hl : canvas, 0, 0);
      addPoint(e, true);
      frame();
    } else if (tool === "eraser") {
      erasing = { t: "remove", page: i, list: [] };
      eraseAt(i, e, erasing);
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    // Highlighter hover: over text it selects text (Edge-style), so show the text cursor there.
    if (S.tool === "highlighter" && !e.buttons && e.pointerType === "mouse") {
      canvas.classList.toggle("over-text", snapOnText(e.clientX, e.clientY, 4));
    }
    if (activeId !== null && e.pointerId !== activeId) return;
    if (activeType === "pen") {
      S.penUntil = Math.max(S.penUntil, performance.now() + 450);
      // Some Android WebViews emit hover moves (buttons === 0) if pointerup was missed: finish cleanly.
      if (e.buttons === 0 && (stroke || erasing || hlText)) { end(e); return; }
    }
    if (panning) {
      viewer.scrollLeft = panning.sl - (e.clientX - panning.x);
      viewer.scrollTop = panning.st - (e.clientY - panning.y);
      return;
    }
    if (S.tool === "move" && !erasing) {
      const [x, y] = pdfPoint(canvas, e);
      if (moving) {
        const it = moving.it;
        if (moving.resize && moving.text) {
          resizeText(it, moving.text, x - it.x, e.shiftKey);
          syncTextUi();
        } else if (moving.resize) {
          const w = Math.max(8, x - it.x);
          it.w = w;
          it.h = e.shiftKey ? Math.max(8, y - it.y) : w * moving.ratio;
        } else {
          translateItem(it, x - moving.lx, y - moving.ly);
          moving.lx = x; moving.ly = y;
        }
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; drawInk(i); });
      } else {
        const cur = S.sel?.page === i ? S.sel.item : null;
        canvas.classList.toggle("over-handle", !!(cur && onHandle(cur, x, y)));
        canvas.classList.toggle("over-item", !canvas.classList.contains("over-handle") && !!topItemAt(i, x, y));
      }
      return;
    }
    if (boxing) {
      [boxing.x, boxing.y] = pdfPoint(canvas, e);
      if (!boxing.el && Math.abs(boxing.x - boxing.x0) * S.scale < 6) return;
      if (!boxing.el) { boxing.el = document.createElement("div"); boxing.el.className = "text-box-preview"; S.pages[i].el.append(boxing.el); }
      const b = boxing.el.style;
      b.left = Math.min(boxing.x, boxing.x0) * S.scale + "px";
      b.top = Math.min(boxing.y, boxing.y0) * S.scale + "px";
      b.width = Math.abs(boxing.x - boxing.x0) * S.scale + "px";
      b.height = Math.max(Math.abs(boxing.y - boxing.y0), S.textSize * 1.25) * S.scale + "px";
      return;
    }
    if (hlText) {
      hlText.x = e.clientX; hlText.y = e.clientY;
      if (!raf) raf = requestAnimationFrame(hlTextMove);
    } else if (stroke) {
      if (e.ctrlKey && isHl(stroke)) {
        // Ctrl held: a straight line from where the stroke started.
        const [x, y] = pdfPoint(canvas, e);
        stroke.pts = [stroke.pts[0], stroke.pts[1], x, y];
      } else {
        const co = e.getCoalescedEvents?.();
        for (const ev of co?.length ? co : [e]) addPoint(ev);
      }
      if (!raf) raf = requestAnimationFrame(frame);
    } else if (erasing) {
      const co = e.getCoalescedEvents?.();
      for (const ev of co?.length ? co : [e]) eraseAt(i, ev, erasing);
    }
  });

  const end = (e) => {
    // Ignore pointerup/pointercancel from another finger or resting palm while stylus is active!
    if (e && activeId !== null && e.pointerId !== activeId) return;
    releasePen();
    activeId = null;
    activeType = null;
    panning = null;
    if (hlText) {
      cancelAnimationFrame(raf); raf = 0;
      hlTextMove();
      hlText = null;
      const sel = getSelection();
      if (sel.rangeCount && !sel.isCollapsed) highlightRange(sel.getRangeAt(0));
      sel.removeAllRanges();
      document.body.classList.remove("hl-drag");
      snapDragging = false;
    }
    if (boxing) {
      const b = boxing;
      boxing = null;
      b.el?.remove();
      const dx = Math.abs(b.x - b.x0), dy = Math.abs(b.y - b.y0);
      const color = [...hexToRgb(S.color.text), 1];
      let size = S.textSize;
      if (!b.el) {
        editText(i, { type: "text", text: "", x: b.x0, y: b.y0 - size * 0.6, size, font: S.textFont, color, ...newTextStyle() }, true);
      } else {
        if (S.textScale && dy * S.scale >= 12) size = clampSize(dy / 1.25);
        editText(i, { type: "text", text: "", x: Math.min(b.x, b.x0), y: Math.min(b.y, b.y0), size, font: S.textFont, color, w: Math.max(dx, size * 1.2), ...newTextStyle() }, true);
      }
    }
    if (moving) {
      const after = geometry(moving.it);
      if (JSON.stringify(after) !== JSON.stringify(moving.before)) pushOp({ t: "edit", page: i, item: moving.it, before: moving.before, after });
      moving = null;
      drawInk(i);
    }
    if (stroke) {
      cancelAnimationFrame(raf); raf = 0;
      const s = simplify(stroke.pts, stroke.pr, 0.25 / Math.max(0.5, S.scale));
      stroke.pts = s.pts; stroke.pr = s.pr;
      itemsOf(i).push(stroke);
      pushOp({ t: "add", page: i, item: stroke });
      stroke = null; base = null;
      drawInk(i);
    }
    if (erasing) {
      if (erasing.list.length) pushOp(erasing);
      erasing = null;
    }
  };
  canvas.addEventListener("dblclick", (e) => {
    if (S.tool !== "move") return;
    const [x, y] = pdfPoint(canvas, e);
    const it = topItemAt(i, x, y);
    if (it?.type === "note") openNote(i, it);
    else if (it?.type === "text") editText(i, it);
  });
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("lostpointercapture", end);
  // A second finger turns a touch gesture into pinch zoom — NEVER abort an active stylus stroke.
  canvas._abortTouch = () => {
    if (activeType !== "touch") return;
    if (stroke) { cancelAnimationFrame(raf); raf = 0; stroke = null; base = null; drawInk(i); }
    if (boxing) { boxing.el?.remove(); boxing = null; }
    if (hlText) { hlText = null; getSelection().removeAllRanges(); document.body.classList.remove("hl-drag"); snapDragging = false; }
    end();
  };
}

function eraseAt(i, e, op) {
  const [x, y] = pdfPoint(S.pages[i].ink, e);
  const r = WIDTHS.eraser[S.widthIdx.eraser];
  const list = itemsOf(i);
  let changed = false;
  for (let k = list.length - 1; k >= 0; k--) {
    if (hitItem(list[k], x, y, r)) {
      op.list.push([k, list[k]]);
      list.splice(k, 1);
      changed = true;
    }
  }
  if (changed) drawInk(i);
}

// text tool
const keepsTextOpen = (el) => !!el?.closest?.("#text-opts, #colors, .color-pick, .text-grip");

function editText(i, item, isNew = false) {
  S.editing?.commit();
  if (S.sel) select(null, null);
  const st = S.pages[i];
  const ta = document.createElement("textarea");
  ta.className = "text-edit";
  ta.value = item.text;
  const grip = document.createElement("div");
  grip.className = "text-grip";
  grip.title = S.textScale ? "Drag to resize the box and its text (Shift: re-wrap instead)" : "Drag to resize the box; the text wraps (Shift: scale the text instead)";
  const snap = () => ({ text: item.text, size: item.size, font: item.font, w: item.w, color: item.color.slice(), x: item.x, y: item.y,
    bold: !!item.bold, italic: !!item.italic, underline: !!item.underline, strike: !!item.strike });
  const before = snap();
  item._editing = true;
  drawInk(i);
  const layout = () => {
    const k = S.scale;
    ta.style.left = item.x * k + "px";
    ta.style.top = item.y * k + "px";
    ta.style.font = textFont(item, k);
    ta.style.textDecoration = [item.underline && "underline", item.strike && "line-through"].filter(Boolean).join(" ") || "none";
    ta.style.color = rgba(item.color);
    const wrap = item.w > 0;
    ta.style.whiteSpace = wrap ? "pre-wrap" : "pre";
    ta.style.width = (wrap ? item.w * k : (itemBounds({ ...item, text: ta.value || " " })[2] - item.x) * k + Math.max(4, item.size * k * 0.5)) + "px";
    ta.style.height = "0px";
    ta.style.height = Math.max(ta.scrollHeight, item.size * 1.25 * k) + "px";
    grip.style.left = ta.offsetLeft + ta.offsetWidth - 7 + "px";
    grip.style.top = ta.offsetTop + ta.offsetHeight - 7 + "px";
  };
  // Formulas copied from AI chats ($x^{2}$) are pasted as readable text (x²).
  ta.addEventListener("paste", (ev) => {
    const t = ev.clipboardData?.getData("text/plain");
    const u = t && untex(t);
    if (u && u !== t) { ev.preventDefault(); document.execCommand("insertText", false, u); }
  });
  ta.addEventListener("input", (ev) => {
    item.text = ta.value;
    if (ev.inputType === "insertFromPaste" && !(item.w > 0)) {
      const w = squareBoxWidth(item, Math.max(item.size * 8, (S.vp1[i]?.width ?? 600) - item.x - 8));
      if (w) item.w = w;
    }
    layout();
  });
  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    if (S.editing?.item === item) S.editing = null;
    delete item._editing;
    const text = ta.value.replace(/\s+$/, "");
    ta.remove();
    grip.remove();
    const list = itemsOf(i);
    if (isNew) {
      if (text) { item.text = text; list.push(item); pushOp({ t: "add", page: i, item }); }
    } else if (!text) {
      Object.assign(item, before);
      const k = list.indexOf(item);
      if (k >= 0) { list.splice(k, 1); pushOp({ t: "remove", page: i, list: [[k, item]] }); }
    } else {
      item.text = text;
      const after = snap();
      if (JSON.stringify(after) !== JSON.stringify(before)) pushOp({ t: "edit", page: i, item, before, after });
    }
    drawInk(i);
    syncTextUi();
    syncColorUi();
  };
  // Clicking the size/colour controls keeps the box open; anything else finishes it.
  ta.addEventListener("blur", (ev) => {
    if (keepsTextOpen(ev.relatedTarget)) return;
    setTimeout(() => { if (document.activeElement !== ta && !keepsTextOpen(document.activeElement)) commit(); }, 0);
  });
  ta.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") { ev.preventDefault(); commit(); saveToFile(true); return; }
    const st = (ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && { b: "bold", i: "italic", u: "underline" }[ev.key.toLowerCase()];
    if (st) { ev.preventDefault(); toggleTextStyle(st); return; }
    if (ev.key === "Escape" || (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey))) { ev.preventDefault(); commit(); }
  });
  let rs = null;
  grip.addEventListener("mousedown", (e) => e.preventDefault());
  grip.addEventListener("pointerdown", (e) => {
    e.preventDefault(); e.stopPropagation();
    try { grip.setPointerCapture(e.pointerId); } catch {}
    rs = { cx: e.clientX, ...textStart(item) };
  });
  grip.addEventListener("pointermove", (e) => {
    if (!rs) return;
    resizeText(item, rs, rs.w0 + (e.clientX - rs.cx) / S.scale, e.shiftKey);
    layout();
    syncTextUi();
  });
  const gripEnd = () => { if (rs) { rs = null; ta.focus(); } };
  grip.addEventListener("pointerup", gripEnd);
  grip.addEventListener("pointercancel", gripEnd);
  st.el.append(ta, grip);
  S.editing = { page: i, item, ta, layout, commit };
  layout();
  syncTextUi();
  syncColorUi();
  ta.focus();
  setTimeout(() => { if (!done && document.activeElement !== ta && !keepsTextOpen(document.activeElement)) ta.focus(); }, 0);
}

/** Box width that makes the text roughly square (wrapped), or 0 when it already fits on one short line. */
function squareBoxWidth(item, maxW) {
  const [x0, , x1] = itemBounds({ ...item, w: undefined });
  const lineW = x1 - x0;
  const minW = item.size * 8;
  if (lineW <= minW * 1.5 && !item.text.includes("\n")) return 0;
  const total = String(item.text).split("\n").reduce((a, l) => a + Math.max(item.size, itemBounds({ ...item, text: l, w: undefined })[2] - x0), 0);
  const w = Math.sqrt(total * item.size * 1.25) * 1.15;
  return Math.round(Math.min(maxW, Math.max(minW, Math.min(w, lineW + 1))));
}

/** The text box the size/colour controls act on: the one being typed in, else the one picked with Move. */
function activeText() {
  if (S.editing) return S.editing;
  if (S.sel?.item?.type === "text") return { page: S.sel.page, item: S.sel.item };
  return null;
}

/** Change fields of the active text box (undoable). While typing, the change is recorded when the box closes. */
function changeText(fields) {
  const a = activeText();
  if (!a) return false;
  if (S.editing) { Object.assign(a.item, fields); S.editing.layout(); return true; }
  const before = {};
  for (const k of Object.keys(fields)) before[k] = Array.isArray(a.item[k]) ? a.item[k].slice() : a.item[k];
  Object.assign(a.item, fields);
  pushOp({ t: "edit", page: a.page, item: a.item, before, after: fields });
  return true;
}

function setTextSize(n) {
  n = clampSize(+n || 0);
  if (!(n > 0)) return syncTextUi();
  const a = activeText();
  if (a) changeText({ size: n });
  if (!a || S.tool === "text") { S.textSize = n; P.setSetting("text.size", n); }
  syncTextUi();
}

function setTextFont(name) {
  name ||= DEFAULT_FONT;
  const a = activeText();
  if (a) { changeText({ font: name }); drawInk(a.page); }
  if (!a || S.tool === "text") { S.textFont = name; P.setSetting("text.font", name); }
  syncTextUi();
}
let syncFontButton = () => {};

/** Bold / italic / underline / strikethrough: the whole text box (Xournal++ text has one style per box). */
const TEXT_STYLES = ["bold", "italic", "underline", "strike"];
const newTextStyle = () => Object.fromEntries(TEXT_STYLES.filter((k) => S.textStyle[k]).map((k) => [k, true]));
function toggleTextStyle(k) {
  const a = activeText();
  const on = !(a ? a.item[k] : S.textStyle[k]);
  if (a) { changeText({ [k]: on }); drawInk(a.page); }
  if (!a || S.tool === "text") { S.textStyle = { ...S.textStyle, [k]: on }; P.setSetting("text.style", S.textStyle); }
  syncTextUi();
}

function setTextScale(on) {
  S.textScale = on;
  P.setSetting("text.scale", on);
  syncTextUi();
  toast(on ? "Resizing a text box now scales its text." : "Resizing a text box now re-wraps its text (font size stays).", 3000);
}

function syncTextUi() {
  const a = activeText();
  const show = S.tool === "text" || !!a;
  $("#text-opts").hidden = !show;
  $("#widths").hidden = (COMPACT_TB || show) && !(S.tool in S.widthIdx);
  const size = a ? a.item.size : S.textSize;
  if (document.activeElement !== $("#text-size")) $("#text-size").value = +(+size).toFixed(1);
  $$(".tsize").forEach((b) => b.classList.toggle("active", Math.abs(+b.dataset.size - size) < 0.05));
  syncFontButton(a ? a.item.font : S.textFont);
  $$(".tstyle").forEach((b) => b.classList.toggle("active", !!(a ? a.item[b.dataset.st] : S.textStyle[b.dataset.st])));
  $("#text-scale").classList.toggle("active", S.textScale);
  $("#text-scale").setAttribute("aria-pressed", S.textScale);
  const hasColor = S.tool in S.color || !!a || !!activeNote();
  $("#colors").style.visibility = hasColor ? "" : "hidden";
  $(".color-pick").style.visibility = hasColor ? "" : "hidden";
  if (COMPACT_TB) {
    $("#colors").hidden = !hasColor;
    $(".color-pick").hidden = !hasColor;
  }
  syncAndroidDockOpts();
}

function syncAndroidDockOpts() {
  if (!D?.android) return;
  const opts = $("#m-dock-opts");
  if (!opts) return;
  const any = !$("#colors").hidden || !$(".color-pick").hidden || !$("#widths").hidden || !$("#text-opts").hidden;
  opts.hidden = !any;
  document.body.classList.toggle("m-dock-has-opts", any && !document.body.classList.contains("m-dock-min"));
  placeWeb();
}

// images
const MAX_IMG = 1600; // px; bigger pastes are scaled down before storing

function blobToPngDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, MAX_IMG / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve({ src: c.toDataURL("image/png"), w: c.width, h: c.height });
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Not a readable image")); };
    img.src = url;
  });
}

/** Put an image on the page in view (or at a point), selected, with the Move tool on. */
async function insertImage(blob, at = null) {
  if (!S.pdf) { toast("Open a PDF first."); return; }
  try {
    const { src, w, h } = await blobToPngDataUrl(blob);
    const i = at ? at.page : S.cur;
    const vp = S.vp1[i];
    // Natural size at 96 dpi, capped to 60% of the page width.
    let iw = w * 0.75, ih = h * 0.75;
    const k = Math.min(1, (vp.width * 0.6) / iw, (vp.height * 0.6) / ih);
    iw *= k; ih *= k;
    let x, y;
    if (at) { x = at.x - iw / 2; y = at.y - ih / 2; }
    else {
      const st = S.pages[i];
      const top = Math.max(0, (viewer.scrollTop - st.el.offsetTop) / S.scale);
      const visH = viewer.clientHeight / S.scale;
      x = (vp.width - iw) / 2;
      y = top + Math.max(0, (Math.min(visH, vp.height - top) - ih) / 2);
    }
    x = Math.max(0, Math.min(vp.width - iw, x));
    y = Math.max(0, Math.min(vp.height - ih, y));
    const item = { type: "image", src, x, y, w: iw, h: ih };
    itemsOf(i).push(item);
    pushOp({ t: "add", page: i, item });
    setTool("move");
    select(i, item);
    toast("Image added — drag to move, drag the corner to resize, Delete removes it.");
  } catch (e) {
    toast("Could not add the image: " + (e.message || e), 5000);
  }
}

function deleteSelection() {
  if (!S.sel) return;
  const { page, item } = S.sel;
  const list = itemsOf(page);
  const k = list.indexOf(item);
  S.sel = null;
  if (k >= 0) { list.splice(k, 1); pushOp({ t: "remove", page, list: [[k, item]] }); }
  drawInk(page);
}

// ---------------------------------------------------------------- Edge-style save into the PDF file
// The PDF on disk gets standard annotations (seen by Edge, Acrobat, Okular…) plus
// an attached editable copy; the browser copy in IndexedDB stays as a backup.

async function writePermission(h, ask) {
  try {
    const opts = { mode: "readwrite" };
    if ((await h.queryPermission?.(opts)) === "granted") return true;
    return ask ? (await h.requestPermission?.(opts)) === "granted" : false;
  } catch { return false; }
}

const isXo = () => S.file.target === "xopp";

/** Path parts of the PDF opened from disk (file://), or null. */
function localPath() {
  if (!S.url?.startsWith("file://")) return null;
  try { return decodeURIComponent(new URL(S.url).pathname).split("/").filter(Boolean); } catch { return null; }
}

/** Native file APIs need the drive or network host as well as the URL pathname. */
function localFilePath() {
  return S.url?.startsWith("file://") ? urlPath(S.url) : null;
}

// ---------------------------------------------------------------- save helper
// The optional save helper (native messaging host com.hafij.inkwell, native-host/install.sh) writes the
// PDF back to the path it was opened from, anywhere on disk: no folder list, no browser flag, no prompts.
const NATIVE = "com.hafij.inkwell";
let nPort = null, nRid = 0, nAvail = null, nIdle = 0;
const nWait = new Map();
function nativeCall(msg, ms = 20000) {
  return new Promise((res, rej) => {
    try {
      if (!nPort) {
        const port = chrome.runtime.connectNative(NATIVE);
        nPort = port;
        port.onMessage.addListener((m) => {
          const w = nWait.get(m.rid);
          if (w) { nWait.delete(m.rid); clearTimeout(w.t); w.res(m); }
        });
        port.onDisconnect.addListener(() => {
          const err = new Error(chrome.runtime.lastError?.message || "save helper closed");
          if (nPort === port) nPort = null;
          for (const w of nWait.values()) { clearTimeout(w.t); w.rej(err); }
          nWait.clear();
        });
      }
      const rid = ++nRid;
      const t = setTimeout(() => { nWait.delete(rid); rej(new Error("save helper did not answer")); }, ms);
      nWait.set(rid, { res, rej, t });
      nPort.postMessage({ ...msg, rid });
      // close the helper when idle; the next save starts it again
      clearTimeout(nIdle);
      nIdle = setTimeout(() => { if (!nWait.size && nPort) { nPort.disconnect(); nPort = null; } }, 120000);
    } catch (e) { rej(e); }
  });
}
/** Is the save helper installed? fresh: ask again (after an install) instead of the remembered answer. */
async function nativeAvailable(fresh) {
  if (D) return true;
  if (!globalThis.chrome?.runtime?.connectNative) return false;
  if (nAvail !== null && !fresh) return nAvail;
  nAvail = await nativeCall({ op: "ping" }, 3000).then((r) => !!r.ok, () => false);
  return nAvail;
}
function b64(u8) {
  if (u8.toBase64) return u8.toBase64();
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
/** Write bytes to path through the helper. expectSize: refuse if the file on disk is no longer that size. */
async function nativeWrite(path, bytes, expectSize) {
  if (D) {
    try { await D.write(path, bytes, expectSize ?? null); return { ok: true }; }
    catch (e) {
      if (String(e).includes("changed on disk")) throw new Error(`${baseName(path)} was changed by another program since Reefora PDF opened it. Reopen it, then save (your ink is kept).`);
      throw new Error(String(e?.message || e));
    }
  }
  const id = "w" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const ok = (r) => {
    if (r.ok) return r;
    if (r.error === "changed on disk") throw new Error(`${path.split("/").pop()} was changed by another program since Reefora PDF opened it. Reopen it, then save (your ink is kept in the browser).`);
    throw new Error("Save helper: " + r.error);
  };
  ok(await nativeCall({ op: "begin", id, path, size: bytes.length, expectSize: expectSize ?? null }));
  const C = 3 << 20;
  for (let i = 0; i < bytes.length; i += C) ok(await nativeCall({ op: "chunk", id, data: b64(bytes.subarray(i, i + C)) }));
  return ok(await nativeCall({ op: "commit", id }, 60000));
}
/** A save target written through the helper (never stored in IndexedDB). */
const nativeHandle = (path) => ({ native: true, path, name: baseName(path) });

/** Point saving at the opened file (or the .xopp next to it) through the save helper, if it is installed. */
async function linkNative(fresh) {
  const parts = localPath();
  if (!parts || !(await nativeAvailable(fresh))) return null;
  const pdfPath = localFilePath();
  if (isXo()) {
    if (S.xoppHandle && !S.xoppHandle.native) return null; // a .xopp the user picked: keep it
    const name = S.xoppFound?.url ? decodeURIComponent(S.xoppFound.url.split("/").pop()) : parts[parts.length - 1].replace(/\.pdf$/i, "") + ".xopp";
    S.xoppHandle = nativeHandle(pdfPath.replace(/[^/]*$/, name));
    S.xoppIgnore = false;
    S.xoppFound = { ...(S.xoppFound || {}), name };
    return S.xoppHandle;
  }
  S.handle = nativeHandle(pdfPath);
  return S.handle;
}

/** The original PDF (and its folder) through a folder the user allowed. ask: may show the browser's permission prompt. */
async function originalFile(ask) {
  const parts = localPath();
  if (!parts || !window.showDirectoryPicker) return null;
  let folders = [];
  try { folders = await P.idbAll("folders"); } catch { return null; }
  for (const { handle: dir } of folders) {
    for (let j = 0; j < parts.length - 1; j++) {
      if (parts[j] !== dir.name) continue;
      try {
        if (!(await writePermission(dir, ask))) { S.file.denied = true; break; }
        let d = dir;
        for (let k = j + 1; k < parts.length - 1; k++) d = await d.getDirectoryHandle(parts[k]);
        const fh = await d.getFileHandle(parts[parts.length - 1]);
        if ((await fh.getFile()).size !== S.diskSize) continue; // a different file with the same name
        return { file: fh, dir: d };
      } catch { /* not in this folder */ }
    }
  }
  return null;
}

/** Save means replace: point saving at the original file (or the .xopp next to it). */
async function linkOriginal(ask, create = true) {
  const m = await originalFile(ask);
  if (!m) return null;
  if (isXo()) {
    const name = S.xoppFound?.url ? decodeURIComponent(S.xoppFound.url.split("/").pop()) : S.name.replace(/\.pdf$/i, "") + ".xopp";
    const xh = await m.dir.getFileHandle(name, { create }).catch(() => null);
    if (!xh) return null;
    S.xoppHandle = xh; S.xoppLoaded = true; S.xoppIgnore = false; S.xoppFound = { name: xh.name, handle: xh };
    P.idbGet("recent", S.fp).then((r) => r && P.idbPut("recent", S.fp, { ...r, xoppHandle: xh, ignoreXopp: false })).catch(() => {});
    return xh;
  }
  S.handle = m.file;
  return m.file;
}

const startDir = () => {
  const p = "/" + (localPath() || []).join("/");
  return /\/Downloads\//.test(p) ? "downloads" : /\/Desktop\//.test(p) ? "desktop" : "documents";
};

/** Let Inkwell write into a folder (and everything inside it). Must run from a click. */
async function allowFolder() {
  if (!window.showDirectoryPicker) { toast("This browser can't give folder access."); return false; }
  let dir;
  try {
    dir = await showDirectoryPicker({ id: "inkwell-folder", mode: "readwrite", startIn: startDir() });
  } catch (e) {
    if (e.name !== "AbortError") toast("Could not use that folder: " + (e.message || e), 6000);
    return false;
  }
  const all = await P.idbAll("folders").catch(() => []);
  for (const f of all) if (await f.handle.isSameEntry?.(dir)) { renderFolders(); return finishAllow(dir); }
  await P.idbPut("folders", "f" + Date.now(), { handle: dir, name: dir.name, added: Date.now() });
  renderFolders();
  return finishAllow(dir);
}
async function finishAllow(dir) {
  if (!S.pdf || !localPath()) { toast(`Reefora PDF can now save PDFs inside “${dir.name}”.`); return true; }
  if (!(await linkOriginal(true))) {
    toast(`${S.name} is not inside “${dir.name}”. Pick the folder that holds it (or a folder above it). The browser does not allow your whole Home folder: pick Documents, Downloads, Desktop or a drive.`, 9000);
    return false;
  }
  S.file.mode = "on";
  toast(`Saving into ${S.name} itself` + (S.file.auto ? " — autosave is on." : ". Press Ctrl+S to save."), 4500);
  saveToFile(true);
  return true;
}

const FSA_FLAG = "brave://flags/#file-system-access-api";
const fsaMissing = () => !window.showDirectoryPicker && !window.showSaveFilePicker;
/** Without the File System Access API the browser can't replace the PDF on disk. */
function noFileAccess() {
  setFileState("ask");
  const brave = !!navigator.brave;
  const msg = brave
    ? `Brave has file saving turned off, so Reefora PDF can't replace ${S.name}. Install the Reefora PDF save helper (native-host/install.sh) — or open ${FSA_FLAG}, set it to Enabled and relaunch Brave. Your ink is kept in the browser meanwhile.`
    : `This browser can't write files, so Reefora PDF can't replace ${S.name}. Your ink is kept in the browser; use Export or Save as for a copy.`;
  if (brave) toastAction(msg, "Open setting", openFsaFlag, 25000);
  else toast(msg, 9000);
}
async function openFsaFlag() {
  try { if (chrome?.tabs?.create) { await chrome.tabs.create({ url: FSA_FLAG }); return; } } catch { /* not allowed: copy instead */ }
  try { await navigator.clipboard.writeText(FSA_FLAG); toast(`Copied ${FSA_FLAG} — paste it into the address bar.`, 6000); }
  catch { toast(`Type ${FSA_FLAG} into the address bar.`, 8000); }
}

function offerFolder() {
  setFileState("ask");
  toastAction(`To save into ${S.name} itself (replace it), allow Reefora PDF to write in its folder once. Ctrl+Shift+S saves a copy instead.`, "Allow folder…", allowFolder, 20000);
}

async function renderFolders() {
  const ul = $("#folder-list");
  if (!ul) return;
  let all = [];
  try {
    const keys = await P.idbKeys("folders");
    const vals = await P.idbAll("folders");
    all = vals.map((v, i) => ({ ...v, key: keys[i] }));
  } catch { /* no IDB */ }
  ul.replaceChildren(...all.map((f) => {
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = f.name;
    const x = document.createElement("button");
    x.type = "button";
    x.textContent = "Remove";
    x.onclick = async () => { await P.idbDel("folders", f.key); renderFolders(); };
    li.append(span, x);
    return li;
  }));
  $("#folder-none").hidden = all.length > 0;
  const helper = await nativeAvailable(true);
  $("#native-on").hidden = !helper;
  $("#native-off").hidden = helper;
  $("#fsa-off").hidden = helper || !fsaMissing();
  $("#folder-add").disabled = fsaMissing();
}
const targetHandle = () => (isXo() ? S.xoppHandle : S.handle);

async function initFileSave() {
  S.file.auto = await P.getSetting("file.autosave", true);
  S.file.target = await P.getSetting("file.target", "pdf");
  await refreshFileMode();
}

async function refreshFileMode() {
  let h = targetHandle();
  if (!h || (!h.native && !(await writePermission(h, false)))) h = (await linkNative(false).catch(() => null)) || h;
  if (!h) { await linkOriginal(false, false).catch(() => null); h = targetHandle(); }
  S.file.mode = h && (h.native || (await writePermission(h, false))) ? "on" : "ask";
  const fromTarget = isXo() ? S.xoppLoaded : S.file.fromFile;
  if (S.file.dirty) fileChanged();
  else setFileState(fromTarget ? (S.file.mode === "on" ? "saved" : "infile") : "idle");
}

function setXoppHandle(h) {
  S.xoppHandle = h;
  S.xoppLoaded = true;
  S.xoppIgnore = false;
  S.xoppFound = { name: h.name, handle: h };
  P.idbGet("recent", S.fp).then((r) => r && P.idbPut("recent", S.fp, { ...r, xoppHandle: h, ignoreXopp: false })).catch(() => {});
  if (isXo() && S.file.mode !== "on") refreshFileMode();
}

async function setTarget(t) {
  S.file.target = t;
  P.setSetting("file.target", t);
  if (S.pdf) await refreshFileMode();
  toast(t === "xopp" ? "Ink will be saved into a .xopp file next to the PDF (like Xournal++). The PDF is not changed." : "Ink will be saved into the PDF itself (like Edge).", 4500);
}

/** The autosave button: on/off, plus what autosave is doing right now. */
function syncAutosaveBtn() {
  const b = $("#btn-autosave");
  const st = S.file.state || "idle";
  const on = !!S.file.auto;
  const where = targetHandle()?.name || (isXo() ? "a .xopp file" : S.name || "the PDF");
  b.classList.remove("off", "on", "spin", "ok", "wait", "bad");
  b.setAttribute("aria-pressed", String(on));
  if (!on) {
    b.classList.add("off");
    b.title = "Autosave is off: press Ctrl+S to save. Click to turn autosave on.";
    return;
  }
  b.classList.add("on");
  if (st === "saving") { b.classList.add("spin"); b.title = `Autosaving into ${where}…`; }
  else if (st === "saved") { b.classList.add("ok"); b.title = `Autosave is on: everything is saved in ${where}. Click to turn it off.`; }
  else if (st === "error") { b.classList.add("bad"); b.title = "Autosave failed: click the red badge to retry. Click here to turn autosave off."; }
  else if (st === "blocked") { b.classList.add("bad"); b.title = "Autosave can't write into this PDF (encrypted). Switch the save target to .xopp, or export a copy."; }
  else if (st === "ask") { b.classList.add("wait"); b.title = `Autosave is on and starts after the first save: press Ctrl+S once to ${targetHandle() ? "allow writing " + where : localPath() ? "allow this PDF's folder (then it saves into the PDF itself)" : "pick where to save"}. Click to turn autosave off.`; }
  else b.title = "Autosave is on. Click to turn it off.";
}

function setFileState(state, msg = "") {
  S.file.state = state;
  queueMicrotask(syncAutosaveBtn);
  const b = $("#file-state");
  b.className = "file-state";
  b.hidden = false;
  b.onclick = null;
  b.title = "";
  // Saved is the normal state: show nothing (errors and unsaved states still show a button).
  if (state === "idle" || state === "saved" || (state === "saving" && S.file.auto)) { b.hidden = true; return; }
  if (state === "ask") {
    b.classList.add("ask");
    const then = S.file.auto ? ", then keep saving it automatically" : "";
    if (isXo()) {
      b.textContent = S.xoppHandle ? "Save to .xopp" : "Save .xopp…";
      b.title = `Write your ink into ${S.xoppHandle ? S.xoppHandle.name : "a .xopp file"}${then} (Ctrl+S)`;
    } else {
      b.textContent = S.handle ? "Save to PDF" : "Save PDF…";
      b.title = S.handle ? `Write your ink into ${S.name}${then} (Ctrl+S)` : `Save a copy of this PDF with your ink${then} (Ctrl+S)`;
    }
    b.onclick = () => saveToFile(true);
  } else if (state === "dirty") {
    b.classList.add("ask");
    b.textContent = "Save";
    b.title = `Unsaved changes. Save them into ${targetHandle()?.name || S.name} (Ctrl+S). Autosave is off.`;
    b.onclick = () => saveToFile(true);
  } else if (state === "infile") {
    b.textContent = isXo() ? "Ink from .xopp" : "Ink from file";
    b.title = isXo() ? "Ink was loaded from a .xopp file. Changes are kept in the browser until you save (Ctrl+S)." : "This PDF has ink saved by Reefora PDF. Changes are kept in the browser until you click Save to PDF.";
    b.onclick = () => saveToFile(true);
  } else if (state === "saving") {
    b.textContent = "Saving…";
  } else if (state === "blocked") {
    b.textContent = "Ink kept in browser";
    b.title = "This PDF is encrypted, so Reefora PDF can't write into it. Your ink is kept in the browser; use Export for a copy.";
  } else if (state === "error") {
    b.classList.add("error");
    b.textContent = "Save failed — retry";
    b.title = msg;
    b.onclick = () => saveToFile(true);
  }
}

const fileSaveSoon = debounce(() => saveToFile(false), 900);

function fileChanged() {
  S.file.dirty = true;
  if (S.file.mode === "on" && S.file.auto) { setFileState("saving"); fileSaveSoon(); }
  else if (S.file.mode === "on") setFileState("dirty");
  else if (S.file.mode === "ask") {
    setFileState("ask");
    if (S.file.auto && !S.file.tried && (navigator.userActivation?.isActive ?? true)) { S.file.tried = true; saveToFile(true, true); }
  }
}

function setAutosave(on) {
  S.file.auto = on;
  P.setSetting("file.autosave", on);
  toast(on ? `Autosave on: changes are written into ${isXo() ? "the .xopp" : "the PDF"} as you work.` : `Autosave off: press Ctrl+S to save into ${isXo() ? "the .xopp" : "the PDF"}.`);
  syncAutosaveBtn();
  if (!S.pdf) return;
  if (S.file.mode === "on" && S.file.dirty) {
    if (on) saveToFile(false);
    else setFileState("dirty");
  } else if (S.file.mode === "ask" && S.file.dirty) setFileState("ask");
}

/** Ask where to save; returns false if the user cancelled. */
async function pickSaveHandle() {
  try {
    if (isXo()) {
      const h = await showSaveFilePicker({
        suggestedName: S.name.replace(/\.pdf$/i, "") + ".xopp",
        startIn: [S.xoppHandle, S.handle].find((x) => x && !x.native) || "documents",
        types: [{ description: "Xournal++ notes", accept: { "application/octet-stream": [".xopp"] } }],
      });
      setXoppHandle(h);
      S.file.mode = "on";
      return true;
    }
    const h = await showSaveFilePicker({ suggestedName: S.name, startIn: (!S.handle?.native && S.handle) || "documents", types: [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }] });
    S.handle = h;
    S.name = h.name;
    document.title = `${S.name} – Reefora PDF`;
    S.file.mode = "on";
    P.idbPut("recent", S.fp, { fp: S.fp, name: S.name, opened: Date.now(), pages: S.pdf.numPages, handle: h, url: null, pos: S.recent?.pos || null }).catch(() => {});
    return true;
  } catch (e) {
    if (e.name !== "AbortError") setFileState("error", e.message);
    return false;
  }
}

async function saveAs() {
  if (!S.pdf) return;
  if (D) {
    if (S.file.saving) { toast("Still saving, try again in a moment."); return; }
    const cur = localFilePath();
    const xo = isXo();
    const path = await D.pickSave(xo ? S.name.replace(/\.pdf$/i, "") + ".xopp" : S.name, xo ? "xopp" : "pdf", cur).catch(() => null);
    if (!path) return;
    if (xo) { S.xoppHandle = nativeHandle(path); S.xoppFound = { name: baseName(path) }; }
    else {
      S.handle = nativeHandle(path);
      S.name = baseName(path);
      S.url = fileUrl(path);
      S.diskSize = null; // a new file (or one the user chose to replace)
      document.title = `${S.name} – Reefora PDF`;
      P.idbPut("recent", S.fp, { ...(S.recent || {}), fp: S.fp, name: S.name, opened: Date.now(), pages: S.pdf.numPages, handle: null, url: S.url }).catch(() => {});
    }
    S.file.mode = "on";
    return saveToFile(true);
  }
  if (!window.showSaveFilePicker) {
    if (isXo()) return saveXopp();
    const W = await import("./export.js");
    download(await W.writeAnnotated(S.bytes, S.items, S.vp1.map((v) => v.transform), { id: S.fp }), S.name, "application/pdf");
    return;
  }
  if (S.file.saving) { toast("Still saving, try again in a moment."); return; }
  if (await pickSaveHandle()) saveToFile(true);
}

/** userAction: called from a click/shortcut, so we may show pickers and permission prompts. */
async function saveToFile(userAction, quiet = false) {
  if (!S.pdf) return;
  if (S.file.mode === "blocked" && !isXo()) return;
  if (!userAction && !S.file.auto) return;
  if (S.file.saving) { S.file.pending = true; return; }
  const doc = S.pdf;
  if (S.file.mode !== "on") {
    if (!userAction) return;
    let h = targetHandle();
    S.file.denied = false;
    if (!h?.native) h = (await linkNative(true).catch(() => null)) || h;
    if (!h) h = await linkOriginal(true);
    if (h && (h.native || (await writePermission(h, true)))) {
      S.file.mode = "on";
    } else if (!h && S.file.denied) {
      // The folder is allowed, but the browser wants a fresh OK this session and it was not given.
      setFileState("ask");
      if (!quiet) toast(`Reefora PDF may save into ${S.name}, but the browser asks again after a restart. Press Ctrl+S (or Save to PDF) and choose Allow — pick "Allow on every visit" if it is offered.`, 9000);
      return;
    } else if (!h && localPath() && window.showDirectoryPicker) {
      offerFolder();   // Save means replace the file on disk, never a surprise copy
      return;
    } else if (quiet) {
      return;
    } else if (!h && window.showSaveFilePicker) {
      if (!(await pickSaveHandle())) return;
    } else if (!h && !window.showDirectoryPicker && !window.showSaveFilePicker) {
      // Brave (and some other browsers) switch the file access API off: say how to turn it on, copy only on request.
      noFileAccess();
      return;
    } else if (!h) {
      // No file access API: hand over a copy instead.
      if (isXo()) return saveXopp();
      const W = await import("./export.js");
      download(await W.writeAnnotated(S.bytes, S.items, S.vp1.map((v) => v.transform), { id: S.fp }), S.name, "application/pdf");
      return;
    } else {
      toast("Permission to write the file was not given. Your ink stays in the browser.", 5000);
      return;
    }
  }
  S.file.saving = true;
  setFileState("saving");
  try {
    const xo = isXo();
    const h = targetHandle();
    let out;
    if (xo) {
      S.file.dirty = false;
      out = await buildXopp(S.name, xoppPages());
    } else {
      const W = await import("./export.js");
      if (S.file.rewritable === undefined) S.file.rewritable = await W.canRewrite(S.bytes);
      if (!S.file.rewritable) { S.file.mode = "blocked"; setFileState("blocked"); return; }
      S.file.dirty = false;
      out = await W.writeAnnotated(S.bytes, S.items, S.vp1.map((v) => v.transform), { id: S.fp });
    }
    if (S.pdf !== doc || targetHandle() !== h) { S.file.dirty = true; return; }
    if (h.native) {
      const bytes = out instanceof Uint8Array ? out : new Uint8Array(await new Response(out).arrayBuffer());
      await nativeWrite(h.path, bytes, xo ? null : S.diskSize);
    } else {
      const w = await h.createWritable();
      await w.write(out);
      await w.close();
    }
    if (!xo && h === S.handle) S.diskSize = out.length;
    setFileState("saved");
  } catch (e) {
    console.error("save to file", e);
    S.file.dirty = true;
    if (S.pdf === doc) setFileState("error", e.message || String(e));
  } finally {
    S.file.saving = false;
    if (S.file.pending && S.pdf === doc) { S.file.pending = false; saveToFile(true); }
    else if (S.pdf === doc && S.file.dirty && S.file.mode === "on" && !S.file.auto) setFileState("dirty");
  }
}

// ---------------------------------------------------------------- undo / redo / save
function pushOp(op) {
  S.undo.push(op);
  if (S.undo.length > 300) S.undo.shift();
  S.redo = [];
  updateUndoButtons();
  touched(op);
}

function touched(op) {
  if (S.sel && !(S.items.get(S.sel.page) || []).includes(S.sel.item)) S.sel = null;
  const pages = op.t === "multi" ? op.ops.map((o) => o.page) : [op.page];
  new Set(pages).forEach((p) => { drawInk(p); refreshThumbInk(p); });
  if (activeText()) { syncTextUi(); syncColorUi(); }
  markDirty();
}

function applyOp(op, reverse) {
  if (op.t === "multi") {
    (reverse ? [...op.ops].reverse() : op.ops).forEach((o) => applyOp(o, reverse));
    return;
  }
  const list = itemsOf(op.page);
  if (op.t === "add") {
    if (reverse) { const k = list.indexOf(op.item); if (k >= 0) list.splice(k, 1); }
    else list.push(op.item);
  } else if (op.t === "remove") {
    if (reverse) for (let j = op.list.length - 1; j >= 0; j--) list.splice(op.list[j][0], 0, op.list[j][1]);
    else for (const [k] of op.list) list.splice(k, 1);
  } else if (op.t === "edit") {
    for (const [k, v] of Object.entries(reverse ? op.before : op.after)) op.item[k] = Array.isArray(v) ? v.slice() : v;
  }
}

function undo() {
  const op = S.undo.pop();
  if (!op) return;
  applyOp(op, true);
  S.redo.push(op);
  updateUndoButtons();
  touched(op);
}
function redo() {
  const op = S.redo.pop();
  if (!op) return;
  applyOp(op, false);
  S.undo.push(op);
  updateUndoButtons();
  touched(op);
}
function updateUndoButtons() {
  $("#btn-undo").disabled = !S.undo.length;
  $("#btn-redo").disabled = !S.redo.length;
}

const cleanItem = (it) => { const { _editing, ...rest } = it; return rest; };

async function flushSave() {
  if (!S.dirty || !S.fp) return;
  S.dirty = false;
  const pages = {};
  for (const [k, v] of S.items) if (v.length) pages[k] = v.map(cleanItem);
  try {
    await P.idbPut("notes", S.fp, { name: S.name, updated: Date.now(), pages });
  } catch (e) {
    S.dirty = true;
    console.error("autosave failed", e);
    toast("Autosave failed: " + (e.message || e), 5000);
  }
}
const saveSoon = debounce(flushSave, 700);
function markDirty() { S.dirty = true; saveSoon(); fileChanged(); }

function xoppPages() {
  return S.vp1.map((vp, i) => ({ width: vp.width, height: vp.height, pdfPage: i, items: (S.items.get(i) || []).map(cleanItem) }));
}

async function importXopp() {
  if (!S.pdf) return;
  let entry = null;
  if (window.showOpenFilePicker) {
    try {
      const [h] = await showOpenFilePicker({ types: [{ description: "Xournal++ notes", accept: { "application/octet-stream": [".xopp"] } }] });
      entry = { file: await h.getFile(), handle: h };
    } catch (e) { if (e.name === "AbortError") return; }
  }
  if (!entry) {
    entry = await new Promise((resolve) => {
      const inp = $("#file-input");
      inp.value = "";
      inp.onchange = () => resolve(inp.files[0] ? { file: inp.files[0], handle: null } : null);
      inp.click();
    });
    if (!entry || !/\.xopp$/i.test(entry.file.name)) return entry && toast("Pick a .xopp file.");
  }
  try {
    const x = await parseXopp(new Uint8Array(await entry.file.arrayBuffer()));
    if (x.pdfName && x.pdfName !== S.name) toast(`Note: ${entry.file.name} was made for “${x.pdfName}”.`, 5000);
    applyXopp(x);
    if (entry.handle) setXoppHandle(entry.handle);
    else S.xoppLoaded = true;
  } catch (e) {
    toast("Could not import: " + (e.message || e), 6000);
  }
}

async function saveXopp() {
  if (!S.pdf) return;
  const bytes = await buildXopp(S.name, xoppPages());
  const name = await saveBytes(bytes, S.name.replace(/\.pdf$/i, "") + ".xopp", "application/octet-stream", "xopp");
  if (name) toast(`Saved ${name}. Xournal++ opens it next to ${S.name}.`, 4500);
}

// ---------------------------------------------------------------- pages
/** Show new PDF bytes in place (same document id, same ink), e.g. after a page was added. */
async function swapDoc(bytes, items, page) {
  const task = openDoc(bytes);
  const pdf = await task.promise;
  const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, k) => pdf.getPage(k + 1)));
  io?.disconnect();
  tio?.disconnect();
  for (const p of S.pages) p.task?.cancel();
  S.task?.destroy();
  Object.assign(S, { task, pdf, bytes, items, vp1: pages.map((p) => p.getViewport({ scale: 1 })), texts: null, sel: null, undo: [], redo: [] });
  S.find = { q: "", hits: [], idx: -1 };
  S.file.rewritable = undefined;
  pagesEl.replaceChildren();
  thumbsEl.replaceChildren();
  $("#page-count").textContent = `/ ${pdf.numPages}`;
  buildPages();
  buildThumbs();
  applyScale(S.scale, false);
  updateUndoButtons();
  goToPage(page + 1, { flash: false });
  onScroll();
  if (S.recent?.fp === S.fp) { S.recent.pages = pdf.numPages; P.idbPut("recent", S.fp, S.recent).catch(() => {}); }
}

/** With ink going to a .xopp, the PDF itself still has to get the new page. */
async function writePdfPages() {
  const h = S.handle;
  try {
    let out = S.bytes;
    if (S.file.fromFile) { const W = await import("./export.js"); out = await W.writeAnnotated(S.bytes, S.items, S.vp1.map((v) => v.transform), { id: S.fp }); }
    if (h?.native) await nativeWrite(h.path, out, S.diskSize);
    else if (h && (await writePermission(h, false))) { const w = await h.createWritable(); await w.write(out); await w.close(); }
    else return false;
    S.diskSize = out.length;
    return true;
  } catch (e) {
    console.warn("write pdf pages", e);
    return false;
  }
}

function pagesChanged() {
  markDirty();
  if (isXo()) writePdfPages().then((ok) => { if (!ok) toast("The page change is shown here, but the PDF file could not be written. Use Save as… to keep it.", 7000); });
}
const keepHint = () => (isXo() || (S.file.mode === "on" && S.file.auto) ? "" : " Press Ctrl+S to keep it in the file.");

async function addBlankPage() {
  if (!S.pdf || S.busyPages) return;
  S.editing?.commit();
  notePop?.close();
  const at = S.cur;
  S.busyPages = true;
  try {
    const W = await import("./export.js");
    const bytes = await W.insertBlankPage(S.bytes, at);
    const oldBytes = S.bytes, oldItems = S.items;
    const items = new Map();
    for (const [k, v] of S.items) items.set(k > at ? k + 1 : k, v);
    await swapDoc(bytes, items, at + 1);
    pagesChanged();
    toastAction(`Blank page added after page ${at + 1}.${keepHint()}`, "Undo", async () => {
      if (S.bytes !== bytes) return;
      await swapDoc(oldBytes, oldItems, at);
      pagesChanged();
    }, 10000);
  } catch (e) {
    console.error("add page", e);
    toast("Could not add a page: " + (e.message || e), 6000);
  } finally {
    S.busyPages = false;
  }
}

async function exportPdf() {
  if (!S.pdf) return;
  toast("Exporting…", 60000);
  try {
    const { exportFlattened } = await import("./export.js");
    const out = await exportFlattened(S.bytes, S.items, S.vp1.map((v) => v.transform));
    $("#toast").hidden = true;
    const name = await saveBytes(out, S.name.replace(/\.pdf$/i, "") + " (annotated).pdf", "application/pdf", "pdf");
    if (name) toast(`Exported ${name}`);
  } catch (e) {
    console.error(e);
    toast("Export failed: " + (e.message || e), 7000);
  }
}

/** The PDF as it looks now, ink included, for Share. */
async function shareBytes() {
  if (![...S.items.values()].some((l) => l.length)) return { bytes: S.bytes, inkMissing: false };
  const W = await import("./export.js");
  if (!(await W.canRewrite(S.bytes))) return { bytes: S.bytes, inkMissing: true };
  return { bytes: await W.writeAnnotated(S.bytes, S.items, S.vp1.map((v) => v.transform), { id: S.fp }), inkMissing: false };
}

// ---------------------------------------------------------------- find
async function pageTexts() {
  if (S.texts) return S.texts;
  const pdf = S.pdf;
  const out = new Array(pdf.numPages);
  for (let i = 0; i < pdf.numPages; i++) {
    const page = await pdf.getPage(i + 1);
    const tc = await page.getTextContent();
    out[i] = tc.items.map((it) => (it.str || "") + (it.hasEOL ? "\n" : "")).join("").replace(/[ \t]+\n/g, "\n");
    if (S.pdf !== pdf) throw new Error("Document changed");
  }
  S.texts = out;
  return out;
}

async function runFind(q) {
  q = q.trim();
  S.find = { q, hits: [], idx: -1 };
  $$(".textLayer span.hit").forEach((s) => s.classList.remove("hit", "cur"));
  if (!q || !S.pdf) { $("#find-count").textContent = ""; return; }
  const texts = await pageTexts();
  const nq = q.toLowerCase();
  texts.forEach((t, page) => {
    const low = t.toLowerCase().replace(/\s+/g, " ");
    let k = low.indexOf(nq), n = 0;
    while (k >= 0) { S.find.hits.push({ page, n: n++ }); k = low.indexOf(nq, k + nq.length); }
  });
  S.pages.forEach((_, i) => markFindHits(i));
  if (!S.find.hits.length) { $("#find-count").textContent = "0"; return; }
  const after = S.find.hits.findIndex((h) => h.page >= S.cur);
  stepFind(0, after < 0 ? 0 : after);
}

function markFindHits(i) {
  const st = S.pages[i];
  if (!st?.textDiv) return;
  $$("span.hit", st.textDiv).forEach((s) => s.classList.remove("hit", "cur"));
  const q = S.find.q.toLowerCase();
  if (!q || !S.find.hits.some((h) => h.page === i)) return;
  const spans = $$("span", st.textDiv).filter((s) => !s.children.length && s.textContent.toLowerCase().includes(q));
  spans.forEach((s) => s.classList.add("hit"));
  const cur = S.find.hits[S.find.idx];
  if (cur && cur.page === i) {
    const s = spans[Math.min(cur.n, spans.length - 1)];
    if (s) { s.classList.add("cur"); s.scrollIntoView({ block: "center" }); }
  }
}

function stepFind(d, absolute = null) {
  const h = S.find.hits;
  if (!h.length) return;
  S.find.idx = absolute ?? (S.find.idx + d + h.length) % h.length;
  const hit = h[S.find.idx];
  $("#find-count").textContent = `${S.find.idx + 1}/${h.length}`;
  const st = S.pages[hit.page];
  if (st.rendered === S.scale && st.textDiv) {
    S.pages.forEach((_, i) => markFindHits(i));
  } else {
    goToPage(hit.page + 1, { flash: false });
    st.onRendered = () => markFindHits(hit.page);
  }
}

// ---------------------------------------------------------------- text selection guard
// Same fix as pdf.js's own viewer: while selecting, put the text layer's invisible endOfContent block
// right after the selection's moving end. Without it Chrome/Brave jump to unrelated text whenever the
// pointer crosses a gap between text pieces, so the selection grabs extra lines and blocks.
// ---------------------------------------------------------------- mouse buttons
// Pressing the scroll wheel over the PDF, and the back/forward buttons on the side of a mouse,
// switch tools (or undo/redo), as set in Settings. Browsers would go back a page on the side
// buttons: that is stopped here.
const MB_TOOLS = [["select", "Select text"], ["pen", "Pen"], ["highlighter", "Highlighter"], ["eraser", "Eraser"],
  ["text", "Text"], ["note", "Comment"], ["move", "Select and move"]];
const MB = { mid: "next", back: "next", fwd: "prev", tools: ["select", "pen", "highlighter", "note"] };
async function initMouseButtons() {
  Object.assign(MB, await P.getSetting("mouse.side", {}));
  MB.tools = MB.tools.filter((t) => MB_TOOLS.some(([k]) => k === t));
  const save = () => P.setSetting("mouse.side", { mid: MB.mid, back: MB.back, fwd: MB.fwd, tools: MB.tools });
  const box = $("#set-mb-tools");
  box.replaceChildren(...MB_TOOLS.map(([k, name]) => {
    const l = document.createElement("label");
    l.className = "check";
    const c = Object.assign(document.createElement("input"), { type: "checkbox", value: k });
    l.append(c, " " + name);
    return l;
  }));
  const fill = () => {
    $("#set-mb-mid").value = MB.mid;
    $("#set-mb-back").value = MB.back;
    $("#set-mb-fwd").value = MB.fwd;
    box.querySelectorAll("input").forEach((c) => (c.checked = MB.tools.includes(c.value)));
  };
  fill();
  $("#btn-settings").addEventListener("click", fill);
  $("#set-mb-mid").onchange = (e) => { MB.mid = e.target.value; save(); };
  $("#set-mb-back").onchange = (e) => { MB.back = e.target.value; save(); };
  $("#set-mb-fwd").onchange = (e) => { MB.fwd = e.target.value; save(); };
  box.onchange = () => {
    MB.tools = [...box.querySelectorAll("input:checked")].map((c) => c.value);
    save();
  };
  const run = (what) => {
    if (what === "undo") return undo();
    if (what === "redo") return redo();
    if (what !== "next" && what !== "prev") return;
    const list = MB.tools.length ? MB.tools : MB_TOOLS.map(([k]) => k);
    const i = list.indexOf(S.tool);
    const t = i < 0 ? list[0] : list[(i + (what === "next" ? 1 : -1) + list.length) % list.length];
    if (t !== S.tool) setTool(t);
    toast(MB_TOOLS.find(([k]) => k === t)[1], 1200);
  };
  // The wheel press counts only over the PDF pages, and not in a text box being typed in (middle
  // click pastes there), so it still opens links in a new tab in the sidebar and elsewhere.
  const onPage = (e) => e.button === 1 && MB.mid !== "none" && e.target.closest?.("#pages") &&
    !e.target.closest("a, [contenteditable], input, textarea");
  const mine = (e) => e.button === 3 || e.button === 4 || onPage(e);
  document.addEventListener("mousedown", (e) => {
    if (!mine(e)) return;
    e.preventDefault();
    if (document.querySelector("dialog[open]")) return;
    run(e.button === 1 ? MB.mid : e.button === 3 ? MB.back : MB.fwd);
  }, true);
  for (const ev of ["mouseup", "auxclick", "pointerup"]) document.addEventListener(ev, (e) => { if (mine(e)) e.preventDefault(); }, true);
}

// ---------------------------------------------------------------- how-to intro
// Shown once, the first time Inkwell starts; the ? button and the start screen open it again.
function initIntro() {
  const dlg = $("#intro-dlg");
  const open = () => { if (!dlg.open) { dlg.showModal(); webPlaced = ""; placeWeb(); } };
  const close = () => dlg.close();
  $("#btn-help").onclick = open;
  $("#welcome-help").onclick = (e) => { e.preventDefault(); open(); };
  $("#intro-close").onclick = close;
  $("#intro-ok").onclick = close;
  dlg.addEventListener("close", () => { P.setSetting("intro.seen", true); webPlaced = ""; placeWeb(); });
  P.getSetting("intro.seen", false).then((seen) => { if (!seen && !document.querySelector("dialog[open]")) open(); });
}

let snapDragging = false; // initSnapSelect sets the selection itself; the guard then stays out of the way
function initSelectionGuard() {
  const layers = () => document.querySelectorAll(".textLayer");
  const reset = (layer) => {
    const end = layer.querySelector(":scope .endOfContent");
    if (end) { layer.append(end); end.style.width = ""; end.style.height = ""; }
    layer.classList.remove("selecting");
  };
  let down = false, prev = null;
  document.addEventListener("pointerdown", () => { down = true; });
  document.addEventListener("pointerup", () => { down = false; layers().forEach(reset); });
  window.addEventListener("blur", () => { down = false; layers().forEach(reset); });
  document.addEventListener("keyup", () => { if (!down) layers().forEach(reset); });
  document.addEventListener("selectionchange", () => {
    if (snapDragging) return;
    const sel = document.getSelection();
    if (!sel.rangeCount) { layers().forEach(reset); prev = null; return; }
    const range = sel.getRangeAt(0);
    for (const layer of layers()) {
      if (range.intersectsNode(layer)) layer.classList.add("selecting");
      else reset(layer);
    }
    const moveStart = prev && (range.compareBoundaryPoints(Range.END_TO_END, prev) === 0 || range.compareBoundaryPoints(Range.START_TO_END, prev) === 0);
    let anchor = moveStart ? range.startContainer : range.endContainer;
    if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
    if (!moveStart && range.endOffset === 0) {
      do {
        while (anchor && !anchor.previousSibling) anchor = anchor.parentNode;
        anchor = anchor?.previousSibling;
      } while (anchor && !anchor.childNodes.length);
    }
    const layer = anchor?.parentElement?.closest(".textLayer");
    const end = layer?.querySelector(":scope .endOfContent");
    if (end && anchor !== end) {
      end.style.width = layer.style.width;
      end.style.height = layer.style.height;
      anchor.parentElement.insertBefore(end, moveStart ? anchor : anchor.nextSibling);
    }
    prev = range.cloneRange();
  });
}

// ---------------------------------------------------------------- mouse drag selection
// Chromium (and pdf.js's own viewer) keeps the selection's end where it was while the pointer is
// over empty space: a margin, past a line's end, between lines. Dragging from left of a paragraph
// to past its last word then selects only part of it, from an odd start. So a mouse drag on the
// text layer is done here: every pointer position snaps to the nearest character on that line
// (the line's end past it, its start before it). Double/triple-click and touch stay native.
// Shared by drag selection and the highlighter: nearest character to a point, from cached text boxes.
const snapSpans = (layer) => [...layer.querySelectorAll("span")].filter((sp) => sp.firstChild?.nodeType === 3 && sp.textContent.length);
/** The text layer under the point, or the nearest one (pointer between pages). */
const snapLayerAt = (x, y) => {
  const hit = document.elementFromPoint(x, y)?.closest?.(".page")?.querySelector(".textLayer");
  if (hit) return hit;
  let best = null, bd = Infinity;
  for (const l of document.querySelectorAll(".textLayer")) {
    const r = l.getBoundingClientRect();
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d < bd) { bd = d; best = l; }
  }
  return best;
};
// Each text piece's box, measured once per drag and kept relative to its layer, so a mouse move
// (or a scroll) costs no layout reads: reading every span's box on every move made dragging stutter.
let snapBoxes = new Map();
const snapReset = () => { snapBoxes = new Map(); };
const snapBoxesOf = (layer) => {
  let list = snapBoxes.get(layer);
  if (list && list.every((b) => b.node.isConnected)) return list;
  const L = layer.getBoundingClientRect();
  list = [];
  for (const sp of snapSpans(layer)) {
    for (const r of sp.getClientRects()) list.push({ node: sp.firstChild, l: r.left - L.left, t: r.top - L.top, r: r.right - L.left, b: r.bottom - L.top });
  }
  snapBoxes.set(layer, list);
  return list;
};
/** {node, offset} of the character nearest to the point. */
const snapCaret = (x, y) => {
  const layer = snapLayerAt(x, y);
  if (!layer) return null;
  const L = layer.getBoundingClientRect(), lx = x - L.left, ly = y - L.top;
  let best = null, score = Infinity;
  for (const b of snapBoxesOf(layer)) {
    const dy = ly < b.t ? b.t - ly : ly > b.b ? ly - b.b : 0;
    const dx = lx < b.l ? b.l - lx : lx > b.r ? lx - b.r : 0;
    const sc = dy * 1000 + dx; // same line first, then the nearest along it
    if (sc < score) { score = sc; best = b; }
  }
  if (!best) return null;
  const node = best.node, len = node.length;
  if (lx <= best.l) return { node, offset: 0 };
  if (lx >= best.r) return { node, offset: len };
  const cy = L.top + Math.min(best.b - 1, Math.max(best.t + 1, ly));
  const cp = document.caretPositionFromPoint?.(x, cy);
  if (cp && cp.offsetNode === node) return { node, offset: Math.min(cp.offset, len) };
  // Covered by the drawing layer (highlighter) or no caret API: find the character by its box.
  return { node, offset: offsetAt(node, x) };
};
/** Offset in a text node of the character boundary nearest to x (binary search over character boxes). */
function offsetAt(node, x) {
  const r = document.createRange();
  let lo = 0, hi = node.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    r.setStart(node, m); r.setEnd(node, m + 1);
    const b = r.getBoundingClientRect();
    if (x < b.left + b.width / 2) hi = m; else lo = m + 1;
  }
  return lo;
}
/** Whether the point is on a piece of text (within a few pixels). */
function snapOnText(x, y, pad = 3) {
  const layer = snapLayerAt(x, y);
  if (!layer) return false;
  const L = layer.getBoundingClientRect(), lx = x - L.left, ly = y - L.top;
  return snapBoxesOf(layer).some((b) => lx >= b.l - pad && lx <= b.r + pad && ly >= b.t - pad && ly <= b.b + pad);
}

function initSnapSelect() {
  let drag = null, lastX = 0, lastY = 0, scrollT = 0, moved = false, focusAt = null;
  const extendTo = (x, y) => {
    const c = snapCaret(x, y);
    if (!c || !drag) return;
    if (focusAt && focusAt.node === c.node && focusAt.offset === c.offset) return; // same character: nothing to repaint
    focusAt = c;
    try {
      getSelection().setBaseAndExtent(drag.node, drag.offset, c.node, c.offset);
    } catch {}
  };
  // One update per frame: the pointer can fire several moves a frame, only the last one matters.
  const frame = () => {
    if (!drag) return;
    const r = viewer.getBoundingClientRect(), edge = 28;
    const dy = lastY < r.top + edge ? -(r.top + edge - lastY) : lastY > r.bottom - edge ? lastY - (r.bottom - edge) : 0;
    if (dy) { viewer.scrollTop += Math.max(-40, Math.min(40, dy)); moved = true; }
    if (moved) { moved = false; extendTo(lastX, lastY); }
    scrollT = requestAnimationFrame(frame);
  };
  viewer.addEventListener("mousedown", (e) => {
    if (S.tool !== "select" || e.button !== 0 || e.detail > 1 || !e.target.closest?.(".textLayer")) return;
    snapReset(); // zoom or re-render since the last drag: measure again
    focusAt = null;
    const sel = getSelection();
    const c = snapCaret(e.clientX, e.clientY);
    if (!c) return;
    e.preventDefault();
    document.activeElement?.blur?.();
    if (e.shiftKey && sel.rangeCount && sel.anchorNode?.parentElement?.closest(".textLayer")) {
      // Shift+click: keep the start (the last click or selection), move the end here.
      drag = { node: sel.anchorNode, offset: sel.anchorOffset };
    } else {
      drag = c;
      sel.collapse(c.node, c.offset);
    }
    lastX = e.clientX; lastY = e.clientY;
    snapDragging = true;
    extendTo(lastX, lastY);
    cancelAnimationFrame(scrollT);
    scrollT = requestAnimationFrame(frame);
  });
  document.addEventListener("mousemove", (e) => {
    if (!drag) return;
    if (!(e.buttons & 1)) { end(); return; }
    lastX = e.clientX; lastY = e.clientY; moved = true;
  });
  const end = () => {
    if (drag && moved) extendTo(lastX, lastY); // the last move before release
    drag = null; snapDragging = false; moved = false; cancelAnimationFrame(scrollT);
  };
  document.addEventListener("mouseup", end, true);
  window.addEventListener("blur", end);
}

// ---------------------------------------------------------------- selection bar
let selInfo = null;
function selectionInfo() {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const text = sel.toString().trim();
  if (!text) return null;
  const node = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
  const pageEl = node?.closest?.(".page");
  if (!pageEl) return null;
  // A copy: on touch screens the tap on the selection bar clears the live selection first.
  return { text, page: +pageEl.dataset.index + 1, range: sel.getRangeAt(0).cloneRange() };
}

function showSelbar() {
  selInfo = selectionInfo();
  const bar = $("#selbar");
  if (!selInfo) { bar.hidden = true; return; }
  const rects = [...selInfo.range.getClientRects()];
  const last = rects[rects.length - 1] || selInfo.range.getBoundingClientRect();
  const preset = [...bar.querySelectorAll(".hl-dot[data-c]")].some((d) => d.dataset.c === S.color.highlighter);
  bar.querySelectorAll(".hl-dot[data-c]").forEach((d) => d.classList.toggle("active", d.dataset.c === S.color.highlighter));
  const custom = $("#hl-custom-dot");
  custom.classList.toggle("active", !preset);
  if (!preset) { custom.style.setProperty("--c", S.color.highlighter); $("#hl-custom").value = S.color.highlighter; }
  $("#sel-unhl").hidden = !highlightsInSelection().length;
  // Inside the PDF area: the AI sidebar (a separate web view on the desktop) would cover its right part.
  // A narrow PDF area wraps the bar onto two rows.
  const V = viewer.getBoundingClientRect();
  bar.style.maxWidth = Math.max(240, Math.min(innerWidth, V.right) - Math.max(0, V.left) - 16) + "px";
  bar.hidden = false;
  const bw = bar.offsetWidth;
  bar.style.left = Math.max(Math.max(8, V.left + 8), Math.min(Math.min(innerWidth, V.right) - bw - 8, last.right - bw / 2)) + "px";
  if (D?.android) {
    // Touch: Android's selection handles hang below the text, so the bar goes above it.
    const first = rects[0] || last, top = $("#toolbar").getBoundingClientRect().bottom + 4;
    const above = first.top - bar.offsetHeight - 10;
    bar.style.top = (above >= top ? above : Math.min(innerHeight - bar.offsetHeight - 8, last.bottom + 34)) + "px";
    return;
  }
  bar.style.top = Math.min(innerHeight - bar.offsetHeight - 8, last.bottom + 8) + "px";
}
function hideSelbar() { $("#selbar").hidden = true; }

/** The selection's line boxes in page coordinates. */
function selPageRects() {
  const out = [];
  for (const r of selInfo.range.getClientRects()) {
    if (r.width < 1 || r.height < 1) continue;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const st = S.pages.find((p) => { const b = p.el.getBoundingClientRect(); return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom; });
    if (!st) continue;
    const b = st.el.getBoundingClientRect();
    out.push({ i: S.pages.indexOf(st), x0: (r.left - b.left) / S.scale, x1: (r.right - b.left) / S.scale, y0: (r.top - b.top) / S.scale, y1: (r.bottom - b.top) / S.scale });
  }
  return out;
}

/** Highlights (selection highlights and highlighter strokes) under the selected text. */
function highlightsInSelection() {
  const found = [];
  if (!selInfo) return found;
  for (const { i, x0, y0, x1, y1 } of selPageRects()) {
    for (const it of S.items.get(i) || []) {
      if (!isHl(it) || found.some((f) => f.it === it)) continue;
      const [a0, b0, a1, b1] = itemBounds(it);
      const ow = Math.min(a1, x1) - Math.max(a0, x0), oh = Math.min(b1, y1) - Math.max(b0, y0);
      if (ow > 1 && oh > (y1 - y0) * 0.3) found.push({ i, it });
    }
  }
  return found;
}

function removeSelHighlights() {
  const found = highlightsInSelection();
  getSelection().removeAllRanges();
  if (!found.length) return;
  const ops = [];
  for (const i of new Set(found.map((f) => f.i))) {
    const list = itemsOf(i);
    const op = { t: "remove", page: i, list: [] };
    found.filter((f) => f.i === i).map((f) => list.indexOf(f.it)).filter((k) => k >= 0).sort((a, b) => b - a)
      .forEach((k) => { op.list.push([k, list[k]]); list.splice(k, 1); });
    ops.push(op);
  }
  const op = ops.length === 1 ? ops[0] : { t: "multi", ops };
  pushOp(op);
  toastAction(`Removed ${found.length} highlight${found.length === 1 ? "" : "s"}.`, "Undo", () => undoOp(op), 8000);
}

/** Undo one particular change, if nothing else happened after it. */
function undoOp(op) {
  if (S.undo[S.undo.length - 1] === op) undo();
  else toast("Other changes came after it: use Ctrl+Z to step back.");
}

/** Underline or strike through the selected text (pen colour), like Xournal++'s text popup. */
function lineSelection(kind) {
  if (!selInfo) return;
  const ops = [];
  const color = [...hexToRgb(S.color.pen), 1];
  for (const { i, x0, x1, y0, y1 } of selPageRects()) {
    const h = y1 - y0;
    const y = kind === "strike" ? y0 + h * 0.55 : y0 + h * 0.9;
    const item = { type: "stroke", tool: "pen", color, width: Math.max(0.8, h * 0.07), pts: [x0, y, x1, y], pr: null };
    itemsOf(i).push(item);
    ops.push({ t: "add", page: i, item });
  }
  if (ops.length) {
    const op = { t: "multi", ops };
    pushOp(op);
    toastAction(kind === "strike" ? "Struck through." : "Underlined.", "Undo", () => undoOp(op), 6000);
  }
  getSelection().removeAllRanges();
  hideSelbar();
}

async function copySelection() {
  if (!selInfo) return;
  try { await navigator.clipboard.writeText(selInfo.text); toast("Copied."); }
  catch { document.execCommand("copy") ? toast("Copied.") : toast("Could not copy: press Ctrl+C."); }
}

function highlightSelection() {
  if (!selInfo) return;
  const op = highlightRange(selInfo.range);
  if (op) toastAction("Highlighted.", "Undo", () => undoOp(op), 6000);
  getSelection().removeAllRanges();
  hideSelbar();
}
/** Highlighter strokes over each line of a text range (one undo step); the op, or null. */
function highlightRange(range) {
  const ops = [];
  const color = hlColor(S.color.highlighter);
  for (const r of range.getClientRects()) {
    if (r.width < 1 || r.height < 1) continue;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const st = S.pages.find((p) => { const b = p.el.getBoundingClientRect(); return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom; });
    if (!st) continue;
    const i = S.pages.indexOf(st);
    const b = st.el.getBoundingClientRect();
    const y = (cy - b.top) / S.scale, h = r.height / S.scale;
    const item = { type: "stroke", tool: "highlighter", color, width: h, pts: [(r.left - b.left) / S.scale, y, (r.right - b.left) / S.scale, y], pr: null };
    itemsOf(i).push(item);
    ops.push({ t: "add", page: i, item });
  }
  if (!ops.length) return null;
  const op = { t: "multi", ops };
  pushOp(op);
  const pages = new Set(ops.map((o) => o.page));
  pages.forEach((i) => drawInk(i));
  return op;
}

// ---------------------------------------------------------------- AI sidebar
const AIS = { key: "", hasKey: false, keyStatus: null, model: AI.DEFAULTS.model, baseUrl: AI.DEFAULTS.baseUrl, budget: AI.DEFAULTS.budgetChars, freeOnly: false };
const chat = { history: [], abort: null, quote: null };

// ---- Side panel: the web page in the browser's current tab stands in for the PDF ----
const WP = { title: "", url: "", text: "", tabId: 0 };   // last page read from a tab

/** Runs inside the web page: title, URL, visible text and the selected text. */
function grabPage() {
  const a = document.activeElement;
  let sel = "";
  if (a && /^(TEXTAREA|INPUT)$/.test(a.tagName) && typeof a.selectionStart === "number" && a.selectionEnd > a.selectionStart) sel = a.value.slice(a.selectionStart, a.selectionEnd);
  else sel = String(getSelection() || "");
  return { title: document.title, url: location.href, text: document.body ? document.body.innerText : "", sel };
}

/** The tab the panel works on: the active tab of its browser window. */
async function panelTabId() {
  let w = await chrome.windows.getCurrent();
  if (w.type !== "normal") w = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }); // popup-window fallback
  const [t] = await chrome.tabs.query({ active: true, windowId: w.id });
  return t?.id || 0;
}

/** Reads a tab (default: the current one). Null when the browser does not let Inkwell in. */
async function readTab(tabId = 0) {
  try {
    tabId ||= await panelTabId();
    if (!tabId) return null;
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: grabPage });
    const p = r?.result;
    if (!p) return null;
    WP.title = p.title || p.url;
    WP.url = p.url;
    WP.text = (p.text || "").replace(/[ \t]+\n/g, "\n").replace(/\n\s*\n+/g, "\n\n").trim();
    WP.tabId = tabId;
    updateCtxLine();
    return { ...WP, sel: (p.sel || "").trim() };
  } catch (e) {
    console.warn("read tab", e);
    toastAction("Reefora PDF cannot read this tab. Browser pages (settings, extension store, PDFs in Reefora PDF) stay closed; for other sites, allow access.", "Allow on all sites", async () => {
      if (await P.requestAllSites()) toast("Allowed. Try again.");
    }, 9000);
    return null;
  }
}
async function tabTexts() {
  const p = await readTab();
  if (!p) throw new Error("Could not read this tab.");
  if (!p.text) throw new Error("This tab has no text.");
  return [p.text];
}

/** Put the tab's text or selection into the web AI's prompt box (never sends it). */
async function sendTabToWeb(what, tabId = 0, soon = false, fallbackSel = "") {
  const p = await readTab(tabId);
  let text;
  if (what === "sel") {
    const sel = p?.sel || fallbackSel;
    if (!sel) return toast("Select text on the page first.");
    text = p ? `From "${p.title}" (${p.url}):\n\n"${sel}"\n\n` : `"${sel}"\n\n`;
  } else {
    if (!p) return;
    if (!p.text) return toast("This tab has no text.");
    const MAX = 60000, cut = p.text.length > MAX;
    text = `From "${p.title}" (${p.url}${cut ? ", text cut short" : ""}):\n\n${cut ? p.text.slice(0, MAX) : p.text}\n\n`;
  }
  return soon ? sendToWebSoon(text) : sendToWeb(text);
}

/** Find an AI search result in the tab and show it there. */
async function findInTab(q) {
  if (!q || !WP.tabId) return;
  try {
    await chrome.tabs.update(WP.tabId, { active: true });
    await chrome.scripting.executeScript({
      target: { tabId: WP.tabId }, args: [q],
      func: (s) => { getSelection().removeAllRanges(); if (!window.find(s, false, false, true)) window.find(s.slice(0, 60), false, false, true); },
    });
  } catch { toast("Could not show it in the tab."); }
}

/** Right-click menu actions from the service worker ("panel.action" in session storage). */
let panelLastT = 0;
async function panelAction(a) {
  if (!a || a.t === panelLastT || Date.now() - (a.t || 0) > 20000) return;
  panelLastT = a.t;
  chrome.storage.session.remove("panel.action").catch(() => {});
  if (a.kind === "sel" && UI.chat && aiPane === "chat" && !needsKey()) {
    const p = await readTab(a.tabId);
    const sel = p?.sel || a.text;
    if (!sel) return toast("Select text on the page first.");
    setQuote({ page: 0, text: sel });
    $("#prompt").focus();
    return;
  }
  sendTabToWeb(a.kind === "sel" ? "sel" : "page", a.tabId, true, a.text);
}
async function initPanel() {
  $("#ai-settings-btn").onclick = () => openSettings();
  const r = await chrome.storage.session.get("panel.action").catch(() => ({}));
  panelAction(r["panel.action"]);
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === "session" && ch["panel.action"]?.newValue) panelAction(ch["panel.action"].newValue);
  });
}

async function loadAiSettings() {
  if (D?.ai) {
    // Migrate any legacy plaintext localStorage key into OS-backed encrypted storage,
    // removing the plaintext copy only after encrypted storage confirms persistence.
    const legacy = P.readLegacyLocalKey();
    if (legacy) {
      try {
        const res = await D.ai.setKey(legacy);
        if (res?.persisted) P.clearLegacyLocalKey();
      } catch {}
    }
    try {
      AIS.keyStatus = await D.ai.keyStatus();
      AIS.hasKey = !!AIS.keyStatus?.hasKey;
    } catch {
      AIS.keyStatus = null;
      AIS.hasKey = false;
    }
    AIS.key = "";
  } else {
    AIS.key = await P.getSetting("ai.key", "");
    AIS.hasKey = !!AIS.key;
  }
  AIS.model = await P.getSetting("ai.model", AI.DEFAULTS.model);
  AIS.baseUrl = await P.getSetting("ai.baseUrl", AI.DEFAULTS.baseUrl);
  AIS.budget = await P.getSetting("ai.budget", AI.DEFAULTS.budgetChars);
  AIS.freeOnly = await P.getSetting("ai.freeOnly", false);
  $("#ai-model-name").textContent = AIS.model;
}

const UI = { chat: true, search: true };   // sidebar tabs the user wants (settings ui.chatTab / ui.searchTab)
let aiPane = "web";                        // last pane other than settings; Web is the default

function showAiPane(name) {
  if (name === "home") name = aiPane;
  if ((name === "chat" && !UI.chat) || (name === "search" && !UI.search)) name = "web";
  if (name === "settings") return openSettings();
  aiPane = name;
  for (const p of ["chat", "search", "web"]) $("#ai-" + p).hidden = p !== name;
  $$(".ai-tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === name)));
  $("#ai-model-line").hidden = name === "web" || (!UI.chat && !UI.search);
  if (name === "web" && !document.body.classList.contains("no-ai")) loadWebSite(false);
  placeWeb();
}

/** Settings: a dialog opened from the toolbar (it used to be a pane of the AI sidebar). */
let RA = null; // read aloud
function openSettings(section) {
  fillSettings();
  RA?.fillSettings?.();
  renderFolders();
  const dlg = $("#settings-dlg");
  if (!dlg.open) {
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
  }
  webPlaced = "";
  placeWeb(); // the chat view would sit on top of the dialog
  if (section === "read") $("#set-read-h")?.scrollIntoView({ block: "start" });
}

function applyAiTabs() {
  $('.ai-tab[data-tab="chat"]').hidden = !UI.chat;
  $('.ai-tab[data-tab="search"]').hidden = !UI.search;
  $(".ai-tabs").hidden = !UI.chat && !UI.search;   // only Web left: no tab row
  $("#ai-new").hidden = !UI.chat;
  $("#ai-api").hidden = !UI.chat && !UI.search;
  showAiPane(aiPane);
}

/** Selection actions when Chat is off or has no key: put the text into the web AI's prompt box. */
function webPrompt(a, q) {
  const src = `From "${S.name}", page ${q.page}:\n\n"${q.text}"\n\n`;
  if (a === "explain") return `Explain this passage in simple words.\n\n${src}`;
  if (a === "translate") return `Translate this passage into ${userLanguage()}. Then add one line on anything that is hard to translate.\n\n${src}`;
  return src;
}
async function sendToWebSoon(text) {
  setAiOpen(true);
  showAiPane("web");
  const f = $("#web-frame");
  if (D) await webReady();
  else if (!f.dataset.ready) {
    await new Promise((r) => {
      const t = setTimeout(r, 10000);
      f.addEventListener("load", () => { clearTimeout(t); setTimeout(r, 1500); }, { once: true });
    });
  }
  sendToWeb(text);
}

// ---- Web AI tab: Gemini / ChatGPT website in a frame, with the user's own login ----
let webSeq = 0;
function loadWebSite(force) {
  const f = $("#web-frame");
  const site = $("#web-site").value;
  if (!force && f.dataset.site === site) return;
  // Another site: the other tabs move to it too, the next time they are shown.
  if (f.dataset.site && f.dataset.site !== site) tabs.forEach((t, i) => i !== tabIdx && (t.webShown = false));
  f.dataset.site = site;
  if (tabs[tabIdx]) tabs[tabIdx].webShown = true;
  delete f.dataset.ready;
  webGo(f.dataset.url = webChatFor(site) || site);
  P.setSetting("web.site", site);
}
function webGo(url) {
  if (!D) { $("#web-frame").src = url; return; }
  webLive.set(curWeb, url);
  D.webOpen(url, $("#web-frame").getBoundingClientRect())
    .catch((e) => toast("Could not open the site: " + e, 5000))
    .finally(() => { webPlaced = ""; placeWeb(); });
}

// ---- Desktop app: the site is a second web view laid over #web-frame (an empty placeholder) ----
// Desktop tabs: each tab has its own web view (ids "web", "web-2", ...), so switching
// tabs never reloads a chat. A tab's chat lives until the tab closes (each takes RAM).
const webLive = new Map(); // id -> address
let curWeb = "web", webIds = 1, webSwitching = false, webPlaced = "";

/** Show this tab's web view (desktop app). Its chat opens later, in restoreWebChat, if it isn't alive. */
async function useWeb(id) {
  if (!DESK || !id) return;
  const was = tabs.find((x) => x.webId === curWeb);
  if (was && curWeb !== id) was.leftAt = Date.now();
  const now = tabs.find((x) => x.webId === id);
  if (now) now.asleep = false;
  curWeb = id;
  await D.webUse(id).catch(() => {});
  const f = $("#web-frame");
  delete f.dataset.ready;
  if (webLive.has(id)) {
    const u = webLive.get(id);
    f.dataset.url = u;
  } else {
    delete f.dataset.url;
    const t = tabs.find((x) => x.webId === id);
    if (t) t.webShown = false;
  }
  webPlaced = "";
  placeWeb();
}
// Sleep (like Brave's memory saver): a tab's chat closes after the tab has not been
// shown for webSleepMin minutes; it reopens at its saved address when the tab is shown.
// The tab you are on never sleeps. 0 = off. Setting "web.sleep".
let webSleepMin = 30;
function setWebSleep(min) {
  webSleepMin = [0, 10, 30, 60].includes(+min) ? +min : 30;
  P.setSetting("web.sleep", webSleepMin);
  if ($("#set-web-sleep")) $("#set-web-sleep").value = String(webSleepMin);
}
function sleepIdleChats() {
  if (!DESK || !webSleepMin) return;
  const limit = Date.now() - webSleepMin * 60000;
  let changed = false;
  for (const t of tabs) {
    if (t.webId === curWeb || !webLive.has(t.webId) || !t.leftAt || t.leftAt > limit) continue;
    dropWeb(t.webId);
    t.webShown = false;
    t.asleep = true;
    changed = true;
  }
  if (changed) renderTabs();
}
setInterval(sleepIdleChats, 60000);
/** Close a tab's web view. */
function dropWeb(id) {
  if (!DESK || !id || id === curWeb || !webLive.has(id)) return;
  webLive.delete(id);
  D.webClose(id).catch(() => {});
}
function placeWeb() {
  if (!D || !webLive.has(curWeb)) return;
  const f = $("#web-frame"), r = f.getBoundingClientRect();
  const hit = (m) => { const b = m.getBoundingClientRect(); return b.right > r.left && b.left < r.right && b.bottom > r.top && b.top < r.bottom; };
  // Menus of the page would sit under the web view: hide it while one overlaps.
  const covered = [...document.querySelectorAll(".menu:not([hidden])")].some(hit);
  const visible = !!f.dataset.site && !document.body.classList.contains("no-ai") && !$("#ai-web").hidden &&
    r.width > 20 && r.height > 20 && !covered && !document.querySelector("dialog[open]");
  const key = [r.x, r.y, r.width, r.height].map(Math.round).join() + visible;
  if (key === webPlaced) return;
  webPlaced = key;
  D.webPlace(r, visible).catch(() => {});
}
/** Wait (up to 12 s) until the site has loaded and its prompt box is ready. */
async function webReady() {
  for (let t = 0; t < 24; t++) {
    const state = await D.webEval("document.readyState");
    const ready = state === "complete" && (await D.webEval("!!(window.__inkwell && (window.__inkwell.ready ? window.__inkwell.ready() : true))"));
    if (ready) {
      if (t) await new Promise((r) => setTimeout(r, 400));
      return;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}
function watchWeb() {
  const again = () => requestAnimationFrame(placeWeb);
  new ResizeObserver(again).observe($("#web-frame"));
  new ResizeObserver(again).observe(document.body);
  window.addEventListener("resize", again);
  const mo = new MutationObserver(again);
  document.querySelectorAll(".menu").forEach((m) => mo.observe(m, { attributes: true, attributeFilter: ["hidden"] }));
  mo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  // Which chat is open: these sites change the address without reloading.
  setInterval(async () => {
    if (!webSwitching && webLive.has(curWeb) && $("#web-frame").dataset.site) { const u = await D.webUrl().catch(() => null); if (u) noteWebUrl(u); }
  }, 1500);
  D.onWebSave(() => saveToFile(true));
}

// ---- the chat you had open in the Web tab, per PDF (key = fingerprint) plus the last one ("*"); setting "web.chats"
let webChats = {};
function webChatFor(site) {
  for (const k of [S.fp, "*"]) { const c = k && webChats[k]; if (c?.site === site && c.url) return c.url; }
  return "";
}
/** After a PDF opens: show the chat that was open with it last time (if the Web tab is already loaded). */
function restoreWebChat() {
  const f = $("#web-frame");
  if (!f.dataset.site) return;
  const tab = DESK ? tabs[tabIdx] : null;
  if (tab?.webShown && webLive.has(curWeb)) return; // this tab's chat is open already: no reload
  if (tab) tab.webShown = true;
  let want = webChatFor(f.dataset.site);
  if (tab && !webLive.has(curWeb) && (tabs.length > 1 || webLive.size)) {
    // A new web view: this PDF's own chat, else a new chat (not another PDF's).
    const c = S.fp && webChats[S.fp];
    want = (c?.site === f.dataset.site && c.url) || f.dataset.site;
  }
  if (!want || want === f.dataset.url) return;
  delete f.dataset.ready;
  webGo(f.dataset.url = want);
}
function rememberWebChat(e) {
  const f = $("#web-frame");
  if (e.source === f.contentWindow && e.data?.type === "inkwell-save") { saveToFile(true); return; }
  if (e.source !== f.contentWindow || e.data?.type !== "inkwell-url") return;
  let u;
  try { u = new URL(e.data.url); } catch { return; }
  if (u.origin === e.origin) noteWebUrl(u.href, true);
}
function noteWebUrl(href, always = false) {
  const f = $("#web-frame");
  if (!f.dataset.site || (!always && href === f.dataset.url)) return;
  let u;
  try { u = new URL(href); } catch { return; }
  if (u.protocol !== "https:" || /^(accounts|auth|login|signin)\./.test(u.hostname)) return;
  const siteHost = new URL(f.dataset.site).hostname.split(".").slice(-2).join(".");
  if (!u.hostname.endsWith(siteHost) && !(siteHost === "microsoft.com" && /(^|\.)copilot\.com$/.test(u.hostname))) return;
  f.dataset.url = u.href;
  if (webLive.has(curWeb)) webLive.set(curWeb, u.href);
  const entry = { site: f.dataset.site, url: u.href, t: Date.now() };
  webChats["*"] = entry;
  if (S.fp) webChats[S.fp] = entry;
  const keys = Object.keys(webChats).filter((k) => k !== "*").sort((a, b) => webChats[b].t - webChats[a].t);
  for (const k of keys.slice(80)) delete webChats[k];
  P.setSetting("web.chats", webChats);
}

/** Put text into the site's prompt box. True when the site took it. */
function webInsert(text) {
  if (D) return D.webEval(`window.__inkwell ? window.__inkwell.insert(${JSON.stringify(text)}) : false`).then((r) => r === true);
  const f = $("#web-frame");
  const id = ++webSeq;
  const origin = new URL(f.dataset.site || $("#web-site").value).origin;
  return new Promise((res) => {
    const onAck = (e) => {
      if (e.source !== f.contentWindow || e.data?.type !== "inkwell-insert-result" || e.data.id !== id) return;
      done(!!e.data.ok);
    };
    const done = (ok) => { window.removeEventListener("message", onAck); clearTimeout(t); res(ok); };
    const t = setTimeout(() => done(false), 1500);
    window.addEventListener("message", onAck);
    try { f.contentWindow.postMessage({ type: "inkwell-insert", id, text }, origin); } catch {}
  });
}
async function sendToWeb(text) {
  if (!text) { toast("Nothing to send."); return; }
  if (await webInsert(text)) { toast("Added to the prompt box. Edit it, then send."); return; }
  try { await navigator.clipboard.writeText(text); toast("Copied. Click the prompt box and press Ctrl+V.", 4000); }
  catch { toast("Could not reach the site or the clipboard.", 4000); }
}

/** Desktop: hand the PDF to the site in base64 pieces, then attach it. "seen" | "maybe" | "". */
async function webAttachDesktop(bytes, name, text) {
  await webReady();
  const CH = D?.android ? 256 * 1024 : 768 * 1024;
  for (let i = 0; i < bytes.length; i += CH) {
    const sub = bytes.subarray(i, i + CH);
    let bin = "";
    for (let j = 0; j < sub.length; j += 0x8000) bin += String.fromCharCode.apply(null, sub.subarray(j, j + 0x8000));
    if ((await D.webEval(`window.__inkwell ? window.__inkwell.part(${JSON.stringify(btoa(bin))}, ${i === 0}) : null`)) == null) return "";
  }
  const how = await D.webEval(`window.__inkwell.attachFile(${JSON.stringify(name)}, "application/pdf")`);
  if (!how) return "";
  for (const t0 = Date.now(); Date.now() - t0 < 3000;) {
    if ((await D.webEval(`window.__inkwell.seen(${JSON.stringify(name)})`)) === true) {
      if (text) await webInsert(text);
      return "seen";
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return "maybe";
}

/** Attach the open PDF (with ink, if any) to the web AI's prompt. Falls back to the document's text. */
async function webSendPdf() {
  if (!S.pdf) return toast("Open a PDF first.");
  const f = $("#web-frame");
  const btn = $("#web-send-pdf");
  btn.disabled = true;
  try {
    let bytes = S.bytes;
    if ([...S.items.values()].some((l) => l.length)) {
      try { bytes = await W.writeAnnotated(S.bytes, S.items, S.vp1.map((v) => v.transform), { id: S.fp }); } catch { bytes = S.bytes; }
    }
    const name = /\.pdf$/i.test(S.name) ? S.name : S.name + ".pdf";
    const buf = bytes.slice().buffer;
    const id = ++webSeq;
    const origin = new URL(f.dataset.site || $("#web-site").value).origin;
    const how = D ? await webAttachDesktop(bytes, name, `Read the attached PDF "${name}". `) : await new Promise((res) => {
      const onAck = (e) => {
        if (e.source !== f.contentWindow || e.data?.type !== "inkwell-file-result" || e.data.id !== id) return;
        window.removeEventListener("message", onAck); res(e.data.seen ? "seen" : e.data.how ? "maybe" : "");
      };
      window.addEventListener("message", onAck);
      setTimeout(() => { window.removeEventListener("message", onAck); res(""); }, 6000);
      try { f.contentWindow.postMessage({ type: "inkwell-file", id, bytes: buf, name, mime: "application/pdf", text: `Read the attached PDF "${name}". ` }, origin, [buf]); } catch { res(""); }
    });
    if (how === "seen") return toast(`Attached ${name}. Ask your question, then send.`, 4000);
    if (how === "maybe") return toast(`Gave ${name} to the site, but it does not show it yet. Many sites need you to sign in before you can attach files. If it does not appear, use Send page.`, 7000);
    // The site took no file (not signed in, or it blocks it): send the text instead.
    const texts = await pageTexts();
    let all = texts.map((t, i) => (t || "").replace(/\n\s*\n+/g, "\n").trim() && `[Page ${i + 1}]\n${t.replace(/\n\s*\n+/g, "\n").trim()}`).filter(Boolean).join("\n\n");
    if (!all) return toast("This site did not take the file, and the PDF has no text layer. Sign in on the site, or use Open in tab and attach it there.", 6000);
    const MAX = 60000;
    const cut = all.length > MAX;
    if (cut) all = all.slice(0, MAX);
    toast(cut ? "This site did not take the file. Sending the first part of the text instead." : "This site did not take the file. Sending the text instead.", 4000);
    sendToWeb(`From "${S.name}" (${S.pdf.numPages} pages${cut ? ", text cut short" : ""}):\n\n${all}\n\n`);
  } finally { btn.disabled = false; }
}

async function webSendPage() {
  if (PANEL && !S.pdf) return sendTabToWeb("page");
  if (!S.pdf) return toast("Open a PDF first.");
  const texts = await pageTexts();
  const t = (texts[S.cur] || "").replace(/\n\s*\n+/g, "\n").trim();
  if (!t) return toast("This page has no text layer (scanned?). Select text, or use the Chat tab, which can send a page image.", 5000);
  if (D) await webReady();
  sendToWeb(`From "${S.name}", page ${S.cur + 1}:\n\n${t}\n\n`);
}

function webSendSelection() {
  if (PANEL && !S.pdf) return sendTabToWeb("sel");
  const s = selectionInfo() || selInfo;
  if (!s?.text) return toast("Select text in the PDF first.");
  sendToWeb(`From "${S.name}", page ${s.page}:\n\n"${s.text}"\n\n`);
}

function setAiOpen(open, focus = false) {
  if (PANEL) open = true; // the side panel is the sidebar; the browser closes it
  document.body.classList.toggle("no-ai", !open);
  $("#btn-ai").classList.toggle("active", open);
  if (!PANEL) P.setSetting("ui.ai", open);
  if (open && focus && $("#ai-chat").hidden === false) setTimeout(() => $("#prompt").focus(), 0);
  if (open && !$("#ai-web").hidden) loadWebSite(false);
  placeWeb();
  if (S.fit && S.pdf) setTimeout(() => applyScale(fitScale()), 0);
}

function renderDesktopKeyStatus() {
  const note = $("#key-status");
  const clearRow = $("#key-clear-row");
  if (!D?.ai) {
    if (note) note.hidden = true;
    if (clearRow) clearRow.hidden = true;
    return;
  }
  const st = AIS.keyStatus || { hasKey: AIS.hasKey, protected: false, persisted: false, backend: "unknown" };
  $("#set-key").value = "";
  $("#set-key").placeholder = st.hasKey ? "Saved securely — leave blank to keep" : "sk-or-v1-…";
  if (note) {
    note.hidden = false;
    note.classList.toggle("warn", !st.protected);
    if (st.protected) {
      note.textContent = st.hasKey
        ? `API key is saved in OS secure storage (${st.backend}).`
        : `OS secure storage ready (${st.backend}).`;
    } else {
      note.textContent = `OS encrypted storage is unavailable (${st.backend}). A key entered here stays in memory for this session only and is not saved to disk.`;
    }
  }
  if (clearRow) clearRow.hidden = !st.hasKey;
}

function fillSettings() {
  if (D?.ai) {
    renderDesktopKeyStatus();
    D.ai.keyStatus().then((st) => { AIS.keyStatus = st; AIS.hasKey = !!st.hasKey; renderDesktopKeyStatus(); }).catch(() => {});
  } else {
    $("#set-key").value = AIS.key;
    $("#set-key").placeholder = "sk-or-v1-…";
    renderDesktopKeyStatus();
  }
  $("#set-model").value = AIS.model;
  $("#set-base").value = AIS.baseUrl;
  $("#set-budget").value = AIS.budget;
  $("#set-free").checked = AIS.freeOnly;
  $("#models-note").textContent = "";
  $("#set-web-site").value = $("#web-site").value;
  $("#set-show-chat").checked = UI.chat;
  $("#set-show-search").checked = UI.search;
}

let models = [];
async function loadModels() {
  let base;
  try {
    base = AI.validateBaseUrl($("#set-base").value.trim() || AI.DEFAULTS.baseUrl);
  } catch (e) {
    $("#models-note").textContent = e.message || String(e);
    return;
  }
  $("#models-note").textContent = "Loading models…";
  try {
    if (!D?.ai && !base.startsWith("https://openrouter.ai") && !(await P.hasOrigin(base)) && !(await P.requestOrigin(base))) {
      $("#models-note").textContent = "Permission to reach that server was not given.";
      return;
    }
    models = await AI.listModels(base, $("#set-key").value.trim());
    fillModelList();
  } catch (e) {
    $("#models-note").textContent = "Could not load models: " + (e.message || e);
  }
}
function fillModelList() {
  const free = $("#set-free").checked;
  const list = models.filter((m) => !free || m.free);
  $("#model-list").replaceChildren(...list.map((m) => {
    const o = document.createElement("option");
    o.value = m.id;
    o.label = `${m.name}${m.free ? " · free" : ""}${m.vision ? " · images" : ""}`;
    return o;
  }));
  $("#models-note").textContent = `${list.length} models${free ? " (free only)" : ""}. Type to filter the Model box.`;
}

async function saveSettings(e) {
  e.preventDefault();
  let base;
  try {
    base = AI.validateBaseUrl($("#set-base").value.trim() || AI.DEFAULTS.baseUrl);
  } catch (err) {
    $("#models-note").textContent = err.message || String(err);
    return;
  }
  if (!D?.ai && !base.startsWith("https://openrouter.ai") && !(await P.hasOrigin(base)) && !(await P.requestOrigin(base))) {
    $("#models-note").textContent = "Permission to reach that server was not given.";
    return;
  }
  const typedKey = $("#set-key").value.trim();
  let keyNote = "";
  if (D?.ai) {
    if (typedKey) {
      const res = await D.ai.setKey(typedKey);
      AIS.keyStatus = res;
      AIS.hasKey = !!res.hasKey;
      if (res.persisted) P.clearLegacyLocalKey();
      if (res.note) keyNote = res.note;
    }
    AIS.key = "";
  } else {
    AIS.key = typedKey;
    AIS.hasKey = !!AIS.key;
  }
  AIS.model = $("#set-model").value.trim() || AI.DEFAULTS.model;
  AIS.baseUrl = base;
  AIS.budget = Math.max(4000, +$("#set-budget").value || AI.DEFAULTS.budgetChars);
  AIS.freeOnly = $("#set-free").checked;
  const saves = [
    P.setSetting("ai.model", AIS.model), P.setSetting("ai.baseUrl", AIS.baseUrl),
    P.setSetting("ai.budget", AIS.budget), P.setSetting("ai.freeOnly", AIS.freeOnly),
  ];
  if (!D?.ai) saves.push(P.setSetting("ai.key", AIS.key));
  await Promise.all(saves);
  $("#ai-model-name").textContent = AIS.model;
  $("#settings-dlg").close();
  toast(keyNote || "Settings saved", keyNote ? 6000 : 3000);
}

const needsKey = () => !(D?.ai ? AIS.hasKey : AIS.key) && AIS.baseUrl.startsWith("https://openrouter.ai");

function aiResetChat() {
  chat.abort?.abort();
  chat.history = [];
  setQuote(null);
  const m = $("#messages");
  m.replaceChildren();
  const hello = document.createElement("div");
  hello.className = "msg hello";
  hello.innerHTML = PANEL && !S.pdf
    ? "Ask anything about the web page in this tab. Reefora PDF reads the tab only when you ask or press <b>Send page</b>. Right-click selected text › <b>Send to Reefora PDF AI</b> to ask about a passage."
    : S.pdf
    ? "Ask anything about this PDF. Answers link to pages like <b>p. 3</b> — click one to jump there. Select text with the <b>Select</b> tool to ask about a passage."
    : "Open a PDF, then ask questions about it here.";
  m.append(hello);
  $("#search-results").replaceChildren();
  updateCtxLine();
}

function updateCtxLine(ctx) {
  const el = $("#ai-ctx");
  if (PANEL && !S.pdf) { el.textContent = WP.url ? (ctx && ctx.mode !== "full" ? "excerpts · " : "") + WP.title : "this tab"; el.title = WP.url; return; }
  if (!S.pdf) { el.textContent = ""; return; }
  if (!ctx) { el.textContent = `${S.pdf.numPages} pages`; return; }
  el.textContent = ctx.mode === "full" ? `whole PDF sent · ${S.pdf.numPages} pages` : `excerpts · ${ctx.pages} of ${S.pdf.numPages} pages`;
}

function setQuote(q) {
  chat.quote = q;
  $("#sel-quote").hidden = !q;
  $("#chip-sel").hidden = !q;
  if (q) $("#sel-quote span").textContent = `${q.page ? `p. ${q.page}: ` : ""}“${q.text}”`;
}

function addMsg(role, html, cls = "") {
  const d = document.createElement("div");
  d.className = `msg ${role} ${cls}`.trim();
  if (html !== null) d.innerHTML = html;
  $("#messages").append(d);
  d.scrollIntoView({ block: "end" });
  return d;
}

async function pageImage(i) {
  const page = await S.pdf.getPage(i + 1);
  const vp = page.getViewport({ scale: Math.min(2, 1400 / S.vp1[i].width) });
  const c = document.createElement("canvas");
  c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
  return c.toDataURL("image/jpeg", 0.85);
}

function setBusy(busy) {
  const b = $("#send");
  b.querySelector("use").setAttribute("href", busy ? "#i-stop" : "#i-send");
  b.title = busy ? "Stop" : "Send (Enter)";
  $("#search-go").disabled = busy;
}

async function ask(question, { quote = chat.quote, forcePageImage = false } = {}) {
  const web = PANEL && !S.pdf;
  if (!S.pdf && !web) { toast("Open a PDF first."); return; }
  if (needsKey()) { setAiOpen(true); showAiPane("settings"); toast("Add your OpenRouter API key first."); return; }
  if (chat.abort) return;
  setAiOpen(true);
  showAiPane("chat");
  const userText = quote ? `About this passage${quote.page ? ` from page ${quote.page}` : ""}:\n"${quote.text}"\n\n${question}` : question;
  const u = addMsg("user", null);
  if (quote) {
    const qd = document.createElement("span");
    qd.className = "quote";
    qd.textContent = `${quote.page ? `p. ${quote.page}: ` : ""}“${quote.text.length > 220 ? quote.text.slice(0, 220) + "…" : quote.text}”`;
    u.append(qd);
  }
  u.append(document.createTextNode(question));
  setQuote(null);
  const bot = addMsg("bot", "", "pending");
  const status = document.createElement("div");
  status.className = "status";
  status.textContent = web ? "Reading the page…" : "Reading the PDF…";
  bot.append(status);
  chat.abort = new AbortController();
  setBusy(true);
  let text = "";
  try {
    const texts = web ? await tabTexts() : await pageTexts();
    const ctx = AI.buildContext(texts, question + " " + (quote?.text || ""), web ? 1 : S.cur + 1, AIS.budget);
    updateCtxLine(ctx);
    const curText = (texts[S.cur] || "").trim();
    const scanned = !web && curText.length < 30;
    const sys = web ? AI.systemPrompt(WP.title, 1, ctx, "", WP.url)
      : AI.systemPrompt(S.name, S.pdf.numPages, ctx, `- The user is currently looking at page ${S.cur + 1}.`);
    let content = userText;
    if (!web && (forcePageImage || (scanned && /page|sayfa|this|bu /i.test(question)))) {
      status.textContent = "Attaching an image of the page…";
      content = [
        { type: "text", text: `${userText}\n\n(An image of page ${S.cur + 1} is attached.)` },
        { type: "image_url", image_url: { url: await pageImage(S.cur) } },
      ];
    }
    status.textContent = "Thinking…";
    const messages = [{ role: "system", content: sys }, ...chat.history.slice(-12), { role: "user", content }];
    let pending = false;
    text = await AI.streamChat({
      baseUrl: AIS.baseUrl, apiKey: AIS.key, model: AIS.model, messages, signal: chat.abort.signal,
      onDelta: (t) => {
        text = t;
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
          pending = false;
          if (!text) return;
          bot.innerHTML = renderMarkdown(text);
          const box = $("#messages");
          if (box.scrollHeight - box.scrollTop - box.clientHeight < 120) box.scrollTop = box.scrollHeight;
        });
      },
    });
    bot.classList.remove("pending");
    bot.innerHTML = text ? renderMarkdown(text) : "<p><em>(empty answer)</em></p>";
    chat.history.push({ role: "user", content: userText }, { role: "assistant", content: text });
  } catch (e) {
    bot.classList.remove("pending");
    if (e.name === "AbortError") {
      bot.innerHTML = text ? renderMarkdown(text) : "";
      bot.insertAdjacentHTML("beforeend", '<p class="status">Stopped.</p>');
      if (text) chat.history.push({ role: "user", content: userText }, { role: "assistant", content: text });
    } else {
      bot.classList.add("error");
      bot.textContent = "⚠ " + (e.message || e);
    }
  } finally {
    chat.abort = null;
    setBusy(false);
  }
}

async function aiSearch(q) {
  q = q.trim();
  const web = PANEL && !S.pdf;
  if (!q || (!S.pdf && !web)) return;
  if (needsKey()) { showAiPane("settings"); toast("Add your OpenRouter API key first."); return; }
  if (chat.abort) return;
  const box = $("#search-results");
  box.innerHTML = '<div class="status">Searching…</div>';
  chat.abort = new AbortController();
  setBusy(true);
  try {
    const texts = web ? await tabTexts() : await pageTexts();
    const ctx = AI.buildContext(texts, q, web ? 1 : S.cur + 1, AIS.budget);
    updateCtxLine(ctx);
    const reply = await AI.streamChat({
      baseUrl: AIS.baseUrl, apiKey: AIS.key, model: AIS.model, signal: chat.abort.signal, temperature: 0,
      messages: [
        { role: "system", content: web ? AI.systemPrompt(WP.title, 1, ctx, AI.SEARCH_INSTRUCTION + " Use page 1 for every result.", WP.url) : AI.systemPrompt(S.name, S.pdf.numPages, ctx, AI.SEARCH_INSTRUCTION) },
        { role: "user", content: `Search: ${q}` },
      ],
    });
    const results = AI.parseSearchJson(reply).filter((r) => r.page <= (web ? 1 : S.pdf.numPages));
    box.replaceChildren();
    if (!results.length) { box.innerHTML = '<div class="status">Nothing found for that.</div>'; return; }
    for (const r of results) {
      const b = document.createElement("button");
      b.className = "result";
      const pg = document.createElement("div"); pg.className = "pg"; pg.textContent = web ? "Show in tab" : `Page ${r.page}`;
      const qq = document.createElement("q"); qq.textContent = r.quote;
      const why = document.createElement("small"); why.textContent = r.why;
      b.append(pg);
      if (r.quote) b.append(qq);
      if (r.why) b.append(why);
      b.onclick = () => (web ? findInTab(r.quote) : goToPage(r.page, { quote: r.quote }));
      box.append(b);
    }
  } catch (e) {
    box.innerHTML = "";
    const d = document.createElement("div");
    d.className = "status";
    d.textContent = e.name === "AbortError" ? "Stopped." : "⚠ " + (e.message || e);
    box.append(d);
  } finally {
    chat.abort = null;
    setBusy(false);
  }
}

function sendPrompt() {
  if (chat.abort) { chat.abort.abort(); return; }
  const ta = $("#prompt");
  const q = ta.value.trim();
  if (!q && !chat.quote) return;
  ta.value = "";
  autoGrow(ta);
  ask(q || "Explain this passage.");
}

function autoGrow(ta) { ta.style.height = "auto"; ta.style.height = Math.min(160, ta.scrollHeight) + "px"; }

function userLanguage() {
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(navigator.language.split("-")[0]) || "English"; }
  catch { return "English"; }
}

// ---------------------------------------------------------------- tools UI
function setTool(t) {
  S.tool = t;
  document.body.className = document.body.className.replace(/\btool-\w+/g, "").trim();
  document.body.classList.add("tool-" + t);
  $$(".tool").forEach((b) => b.classList.toggle("active", b.dataset.tool === t));
  const hasColor = t in S.color;
  $("#colors").style.visibility = hasColor ? "" : "hidden";
  $(".color-pick").style.visibility = hasColor ? "" : "hidden";
  $("#widths").style.visibility = t in S.widthIdx ? "" : "hidden";
  syncColorUi();
  $$(".width").forEach((b) => b.classList.toggle("active", +b.dataset.w === S.widthIdx[t]));
  if (t !== "select") { getSelection()?.removeAllRanges(); hideSelbar(); }
  if (t !== "move" && S.sel) select(null, null);
  if (t !== "text") S.editing?.commit();
  if (t !== "note" && t !== "select") notePop?.close();
  syncTextUi();
  syncColorUi();
  P.setSetting("tool", t);
}

function syncColorUi() {
  const a = activeText() || activeNote();
  const c = a ? toHex(a.item.color) : S.color[S.tool];
  $$(".swatch").forEach((b) => b.classList.toggle("active", b.dataset.c === c));
  if (c) $("#color-custom").value = c;
  syncHlFadeUi();
}

function syncHlFadeUi() {
  const pct = Math.round(hlFade * 100);
  $("#set-hl-fade").value = pct;
  $("#hl-fade-val").textContent = pct + "%";
  const [r, g, b] = hlColor(S.color.highlighter);
  $("#hl-fade-demo").style.background = `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
}

function setHlFade(pct) {
  hlFade = Math.min(90, Math.max(0, +pct || 0)) / 100;
  syncHlFadeUi();
  P.setSetting("hl.fade", hlFade);
}

function setColor(c) {
  if (noteColor(c)) return;
  if (S.sel?.item?.type === "note") {
    const it = S.sel.item, before = { color: it.color.slice() }, after = { color: [...hexToRgb(c), 1] };
    it.color = after.color.slice();
    pushOp({ t: "edit", page: S.sel.page, item: it, before, after });
    S.color.note = c; P.setSetting("colors", S.color); syncColorUi();
    return;
  }
  const a = activeText();
  if (a) {
    changeText({ color: [...hexToRgb(c), a.item.color[3] ?? 1] });
    S.color.text = c;
    P.setSetting("colors", S.color);
    syncColorUi();
    return;
  }
  if (!(S.tool in S.color)) return;
  S.color[S.tool] = c;
  syncColorUi();
  P.setSetting("colors", S.color);
}

function buildColors() {
  $("#colors").replaceChildren(...COLORS.map((c) => {
    const b = document.createElement("button");
    b.className = "swatch";
    b.dataset.c = c;
    b.style.background = c;
    b.title = c;
    b.onclick = () => setColor(c);
    return b;
  }));
}

// ---------------------------------------------------------------- wiring
const setSetting = P.setSetting;

function isTyping(e) {
  const t = e.target;
  return t.closest?.("input, textarea, select, [contenteditable]");
}

let share = null;
function wire() {
  buildColors();
  $("#btn-open").onclick = async () => openEntries(await pickFiles());
  $("#welcome-open").onclick = async () => openEntries(await pickFiles());
  $("#btn-save").onclick = () => saveToFile(true);
  share = initShare({
    $, D, windows: WINDOWS, toast, toastAction, build: shareBytes, ready: () => !!S.pdf,
    name: () => S.name, url: () => S.url, save: (bytes, name) => saveBytes(bytes, name, "application/pdf", "pdf"),
  });
  $("#btn-image").onclick = () => {
    const inp = $("#image-input");
    inp.value = "";
    inp.onchange = () => { if (inp.files[0]) insertImage(inp.files[0]); };
    inp.click();
  };
  document.addEventListener("paste", (e) => {
    if (isTyping(e) || !S.pdf) return;
    const items = [...(e.clipboardData?.items || [])];
    const img = items.find((it) => it.kind === "file" && it.type.startsWith("image/"));
    if (img) { e.preventDefault(); insertImage(img.getAsFile()); return; }
    const text = e.clipboardData?.getData("text/plain");
    if (text && text.trim()) {
      e.preventDefault();
      const i = S.cur, vp = S.vp1[i], st = S.pages[i];
      const size = S.textSize;
      const top = Math.max(0, (viewer.scrollTop - st.el.offsetTop) / S.scale);
      const item = { type: "text", text: text.replace(/\r/g, "").slice(0, 5000), x: vp.width * 0.1, y: top + 40, size, font: S.textFont, color: [...hexToRgb(S.color.text), 1] };
      // A long paste becomes a squarish wrapped box instead of one long line; drag its corner to reshape it.
      const w = squareBoxWidth(item, vp.width * 0.8);
      if (w) item.w = w;
      const [, , , y1] = itemBounds(item);
      item.y = Math.max(4, Math.min(item.y, vp.height - (y1 - item.y) - 4));
      itemsOf(i).push(item);
      pushOp({ t: "add", page: i, item });
      setTool("move");
      select(i, item);
    }
  });
  onImageLoad(debounce(() => { S.pages.forEach((st, i) => { if (st.rendered) drawInk(i); }); refreshThumbInk(); }, 50));
  const menu = $("#save-menu");
  const showSaveMenu = (anchor) => {
    $("#opt-autosave").checked = S.file.auto;
    $$('input[name="save-target"]').forEach((r) => (r.checked = r.value === S.file.target));
    const xf = S.xoppFound || S.xoppHandle;
    $("#menu-rmxopp").hidden = !xf;
    if (xf) $("#menu-rmxopp").textContent = `Remove ${xf.name}…`;
    const r = anchor.getBoundingClientRect();
    menu.hidden = false;
    menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, r.left)) + "px";
    menu.style.top = r.bottom + 4 + "px";
  };
  $("#btn-more").onclick = (e) => {
    e.stopPropagation();
    if (!menu.hidden) { menu.hidden = true; return; }
    showSaveMenu(e.currentTarget);
  };
  window._inkwellShowSaveMenu = showSaveMenu;
  menu.onclick = (e) => {
    const m = e.target.closest("[data-m]")?.dataset.m;
    if (!m) return;
    menu.hidden = true;
    if (m === "saveas") saveAs();
    else if (m === "import") importXopp();
    else if (m === "rmxopp") removeXopp();
    else if (m === "export") exportPdf();
    else if (m === "xopp") saveXopp();
  };
  $("#opt-autosave").onchange = (e) => setAutosave(e.target.checked);
  $("#btn-autosave").onclick = () => setAutosave(!S.file.auto);
  $$('input[name="save-target"]').forEach((r) => (r.onchange = () => r.checked && setTarget(r.value)));
  document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !e.target.closest?.("#save-menu, #btn-more")) menu.hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") menu.hidden = true; });
  $("#btn-undo").onclick = undo;
  $("#btn-addpage").onclick = addBlankPage;
  // A click anywhere outside an open comment closes it (colour buttons keep it open).
  document.addEventListener("pointerdown", (e) => {
    if (notePop && !e.target.closest?.(".note-pop, #colors, .color-pick")) notePop.close();
  }, true);
  $("#btn-redo").onclick = redo;
  $$(".tool").forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
  $$(".width").forEach((b) => (b.onclick = () => {
    if (!(S.tool in S.widthIdx)) return;
    S.widthIdx[S.tool] = +b.dataset.w;
    $$(".width").forEach((x) => x.classList.toggle("active", x === b));
    P.setSetting("widths", S.widthIdx);
  }));
  $("#color-custom").addEventListener("input", (e) => setColor(e.target.value));
  // Text options: S / M / L, exact size, resize mode. Buttons don't take focus, so a box being typed in stays open.
  $$("#text-opts button, #colors").forEach((b) => b.addEventListener("mousedown", (e) => e.preventDefault()));
  $$(".tsize").forEach((b) => (b.onclick = () => setTextSize(+b.dataset.size)));
  $$(".tstyle").forEach((b) => { b.onmousedown = (e) => e.preventDefault(); b.onclick = () => toggleTextStyle(b.dataset.st); });
  $("#text-size").addEventListener("change", (e) => setTextSize(e.target.value));
  syncFontButton = initFontPicker({
    current: () => activeText()?.item.font || S.textFont,
    choose: setTextFont,
    getSetting: P.getSetting,
    setSetting: P.setSetting,
  });
  $("#text-size").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") return; // let the page's Ctrl+S save the PDF
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); setTextSize(e.target.value); S.editing?.ta.focus(); }
  });
  $("#text-scale").onclick = () => setTextScale(!S.textScale);
  document.addEventListener("focusout", (e) => {
    if (!S.editing || !keepsTextOpen(e.target) || e.target.closest(".text-grip")) return;
    setTimeout(() => { const f = document.activeElement; if (S.editing && f !== S.editing.ta && !keepsTextOpen(f)) S.editing.commit(); }, 0);
  });
  $("#btn-zoom-in").onclick = () => zoomBy(1.2);
  $("#btn-zoom-out").onclick = () => zoomBy(1 / 1.2);
  $("#zoom").onchange = (e) => {
    const v = e.target.value;
    if (v === "fit") { S.fit = true; if (S.pdf) applyScale(fitScale()); }
    else if (+v) { S.fit = false; if (S.pdf) applyScale(+v); else S.scale = +v; }
  };
  $("#btn-sidebar").onclick = () => {
    const off = document.body.classList.toggle("no-thumbs");
    P.setSetting("ui.thumbs", !off);
    if (S.fit && S.pdf) setTimeout(() => applyScale(fitScale()), 0);
  };
  const pn = $("#page-num");
  pn.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { const n = parseInt(pn.value, 10); if (n) goToPage(n, { flash: false }); viewer.focus(); }
  });
  pn.addEventListener("focus", () => pn.select());

  viewer.addEventListener("scroll", onScroll, { passive: true });
  // Ctrl+wheel zooms. A touchpad pinch also arrives as Ctrl+wheel, but as a stream of small deltas.
  // Re-rendering on each one was jerky and queued work that kept zooming after the fingers lifted.
  // During a pinch the pages are only scaled with a CSS transform (GPU, every frame, around the
  // pointer; Chromium sends delta = -100·ln(scale), so /100 follows the fingers 1:1 like GNOME Papers);
  // the real re-render happens once, 140 ms after the last event, so zoom ends with the fingers.
  let wz = null;
  const endWz = () => {
    const z = wz;
    wz = null;
    if (!z) return;
    cancelAnimationFrame(z.raf);
    pagesEl.style.transform = ""; pagesEl.style.transformOrigin = ""; pagesEl.style.willChange = "";
    const want = Math.round(z.want * 100) / 100;
    if (Math.abs(want - S.scale) < 0.005) return;
    const old = S.scale;
    S.fit = false;
    applyScale(want, false);
    const k = S.scale / old;
    viewer.scrollLeft = z.cx * k - z.fx;
    viewer.scrollTop = z.cy * k - z.fy;
  };
  viewer.addEventListener("wheel", (e) => {
    if (!(e.ctrlKey || e.metaKey) || !S.pdf) return;
    e.preventDefault();
    const pinch = e.deltaMode === 0 && Math.abs(e.deltaY) < 50;
    if (!pinch) { endWz(); zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1); return; }
    if (!wz) {
      const r = viewer.getBoundingClientRect(), p = pagesEl.getBoundingClientRect();
      const fx = e.clientX - r.left, fy = e.clientY - r.top;
      wz = { want: S.scale, fx, fy, cx: viewer.scrollLeft + fx, cy: viewer.scrollTop + fy, ox: e.clientX - p.left, oy: e.clientY - p.top, raf: 0 };
      pagesEl.style.transformOrigin = `${wz.ox}px ${wz.oy}px`;
      pagesEl.style.willChange = "transform";
    }
    wz.want = Math.max(0.25, Math.min(5, wz.want * Math.exp(-e.deltaY / 100)));
    if (!wz.raf) wz.raf = requestAnimationFrame(() => { if (wz) { wz.raf = 0; pagesEl.style.transform = `scale(${wz.want / S.scale})`; } });
    clearTimeout(wz.idle);
    wz.idle = setTimeout(endWz, 140);
  }, { passive: false });
  watchPinch();
  // The view changes size with the window, the side panels and the tab bar; scrolling also re-checks,
  // so a fit that was measured while the layout was still moving corrects itself.
  new ResizeObserver(ensureFit).observe(viewer);
  window.addEventListener("resize", ensureFit);
  viewer.addEventListener("scroll", () => { if (S.fit) ensureFit(); else keepPagesInView(); }, { passive: true });

  // find
  const fi = $("#find-input");
  const findNow = debounce(() => runFind(fi.value), 250);
  fi.addEventListener("input", findNow);
  fi.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (S.find.q !== fi.value.trim()) runFind(fi.value); else stepFind(e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") { fi.value = ""; runFind(""); viewer.focus(); }
  });
  $("#find-next").onclick = () => stepFind(1);
  $("#find-prev").onclick = () => stepFind(-1);

  // selection
  initSelectionGuard();
  initMouseButtons();
  initIntro();
  RA = initReadAloud({ S, $, renderPage, viewer, toast, getSetting: P.getSetting, setSetting: P.setSetting, D, openSettings });
  initSnapSelect();
  document.addEventListener("mouseup", (e) => {
    if (S.tool !== "select" || e.target.closest("#selbar, #ai, #toolbar")) return;
    setTimeout(showSelbar, 0);
  });
  document.addEventListener("keyup", (e) => { if (S.tool === "select" && e.shiftKey) showSelbar(); });
  // Touch screens select with a long press and drag handles: no mouseup, so follow the selection itself.
  let selT = 0, pressed = false;
  document.addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse") pressed = true; }, true);
  document.addEventListener("pointerup", () => { pressed = false; }, true);
  document.addEventListener("selectionchange", () => {
    if (D?.android) {
      // Android's own Copy/Share bar only where text can be edited; over PDF text Inkwell's bar replaces it.
      const ed = document.activeElement?.matches?.("input, textarea, [contenteditable], [contenteditable] *");
      globalThis.InkwellAndroid?.textMenu?.(!!ed);
    }
    if (S.tool !== "select") return;
    clearTimeout(selT);
    selT = setTimeout(() => {
      if (pressed) return; // a mouse drag: mouseup shows the bar
      const info = selectionInfo();
      if (info) showSelbar();
      else if (!$("#selbar").hidden && !$("#selbar").contains(document.activeElement)) hideSelbar();
    }, 350);
  });
  viewer.addEventListener("scroll", hideSelbar, { passive: true });
  $("#selbar").addEventListener("mousedown", (e) => { if (e.target.id !== "hl-custom") e.preventDefault(); });
  // Any colour: the picker takes focus, so keep the selection's range and use it on change.
  let keptSel = null;
  $("#hl-custom").addEventListener("click", () => { keptSel = selInfo; });
  $("#hl-custom").addEventListener("change", (e) => {
    const c = e.target.value;
    S.color.highlighter = c;
    P.setSetting("colors", S.color);
    syncColorUi();
    $("#hl-custom-dot").style.setProperty("--c", c);
    if (keptSel) { selInfo = keptSel; keptSel = null; highlightSelection(); }
  });
  $("#selbar").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-a]");
    const a = btn?.dataset.a;
    if (!a || !selInfo) return;
    const q = { text: selInfo.text.slice(0, 4000), page: selInfo.page };
    if (a === "copy") { copySelection(); return; }
    if (a === "read") { hideSelbar(); RA?.start(true); return; }
    hideSelbar();
    if (a === "underline" || a === "strike") return lineSelection(a);
    if (a === "unhighlight") return removeSelHighlights();
    if (a === "highlight") {
      const c = btn.dataset.c;
      if (c) { S.color.highlighter = c; P.setSetting("colors", S.color); syncColorUi(); }
      return highlightSelection();
    }
    getSelection().removeAllRanges();
    if (!UI.chat || needsKey()) return sendToWebSoon(webPrompt(a, q));
    if (a === "ask") { setQuote(q); setAiOpen(true); showAiPane("chat"); $("#prompt").focus(); }
    else if (a === "explain") ask("Explain this passage in simple words.", { quote: q });
    else if (a === "translate") ask(`Translate this passage into ${userLanguage()}. Then add one line on anything that is hard to translate.`, { quote: q });
  });

  // AI panel
  $("#btn-ai").onclick = () => setAiOpen(document.body.classList.contains("no-ai"), true);
  $("#ai-close").onclick = () => setAiOpen(false);
  $("#btn-settings").onclick = () => openSettings();
  $("#settings-close").onclick = () => $("#settings-dlg").close();
  $("#settings-dlg").addEventListener("close", () => { webPlaced = ""; placeWeb(); });
  $("#ai-model-line").onclick = () => showAiPane("settings");
  $("#ai-new").onclick = () => { aiResetChat(); showAiPane("chat"); };
  $$(".ai-tab").forEach((t) => (t.onclick = () => showAiPane(t.dataset.tab)));
  P.getSetting("web.site", null).then((v) => {
    if (!v || ![...$("#web-site").options].some((o) => o.value === v)) return;
    $("#web-site").value = v;
    if ($("#web-frame").dataset.site && !$("#ai-web").hidden && !document.body.classList.contains("no-ai")) loadWebSite(false);
  });
  $("#web-site").onchange = () => loadWebSite(true);
  $("#web-open").onclick = () => (D ? openLink($("#web-frame").dataset.url || $("#web-site").value) : window.open($("#web-site").value, "_blank", "noopener"));
  $("#web-send-pdf").onclick = webSendPdf;
  $("#web-send-page").onclick = webSendPage;
  $("#web-send-sel").onmousedown = (e) => e.preventDefault(); // keep the PDF selection
  $("#web-send-sel").onclick = webSendSelection;
  $("#ai-settings").addEventListener("submit", saveSettings);
  $("#set-cancel").onclick = () => $("#settings-dlg").close();
  $("#set-web-site").replaceChildren(...[...$("#web-site").options].map((o) => new Option(o.textContent, o.value)));
  $("#set-web-site").onchange = (e) => { $("#web-site").value = e.target.value; P.setSetting("web.site", e.target.value); delete $("#web-frame").dataset.site; };
  $("#web-frame").addEventListener("load", (e) => { e.target.dataset.ready = "1"; });
  for (const [id, k] of [["#set-show-chat", "chat"], ["#set-show-search", "search"]]) {
    $(id).onchange = (e) => { UI[k] = e.target.checked; P.setSetting(`ui.${k}Tab`, UI[k]); applyAiTabs(); };
  }
  $("#set-load-models").onclick = loadModels;
  if ($("#set-clear-key")) {
    $("#set-clear-key").onclick = async () => {
      if (!D?.ai) return;
      AIS.keyStatus = await D.ai.setKey("");
      AIS.hasKey = false;
      AIS.key = "";
      P.clearLegacyLocalKey();
      renderDesktopKeyStatus();
      toast("API key cleared");
    };
  }
  $("#set-hl-fade").oninput = (e) => setHlFade(e.target.value);
  $("#folder-add").onclick = allowFolder;
  renderFolders();
  $("#set-free").onchange = () => { if (models.length) fillModelList(); };
  const ta = $("#prompt");
  ta.addEventListener("input", () => autoGrow(ta));
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendPrompt(); }
  });
  $("#send").onclick = sendPrompt;
  $("#sel-quote-x").onclick = () => setQuote(null);
  $$(".quick .chip").forEach((c) => (c.onclick = () => {
    if (c.dataset.q === "page") ask(`Summarize page ${S.cur + 1}.`, { quote: null, forcePageImage: (S.texts?.[S.cur] || "x").trim().length < 30 && !!S.texts });
    else if (c.dataset.q === "doc") ask("Summarize the whole document: main points first, then a short outline with page links.", { quote: null });
    else if (c.dataset.q === "sel") ask("Explain this passage in simple words.");
  }));
  $("#search-form").addEventListener("submit", (e) => { e.preventDefault(); aiSearch($("#search-q").value); });
  $("#search-q").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); aiSearch($("#search-q").value); }
  });
  for (const box of ["#messages", "#search-results"]) {
    $(box).addEventListener("click", (e) => {
      const c = e.target.closest(".cite");
      if (c) goToPage(+c.dataset.page);
    });
  }

  // splitter
  const sp = $("#splitter"), aiEl = $("#ai");
  sp.addEventListener("pointerdown", (e) => {
    sp.setPointerCapture(e.pointerId);
    const x0 = e.clientX, w0 = aiEl.offsetWidth;
    const move = (ev) => (aiEl.style.width = Math.max(280, Math.min(innerWidth * 0.7, w0 - (ev.clientX - x0))) + "px");
    const up = () => {
      sp.removeEventListener("pointermove", move);
      P.setSetting("ui.aiWidth", aiEl.offsetWidth);
      if (S.fit && S.pdf) applyScale(fitScale());
    };
    sp.addEventListener("pointermove", move);
    sp.addEventListener("pointerup", up, { once: true });
  });

  // drag & drop
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => { if (e.dataTransfer?.types.includes("Files")) { dragDepth++; document.body.classList.add("dragging"); } });
  window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dragging"); } });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", async (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove("dragging");
    // Desktop app (Electron): PDFs and .xopp files dropped from the file manager open by path,
    // so Save writes back into them.
    if (D?.filePath) {
      const dropped = [...(e.dataTransfer?.files || [])];
      const paths = dropped.map((f) => D.filePath(f)).filter((p) => /\.(pdf|xopp)$/i.test(p));
      if (paths.length && paths.length === dropped.length) return openEntries(await pathEntries(paths));
    }
    const items = [...(e.dataTransfer?.items || [])].filter((it) => it.kind === "file");
    const entries = await Promise.all(items.map(async (it) => {
      const handle = it.getAsFileSystemHandle ? await it.getAsFileSystemHandle().catch(() => null) : null;
      const file = handle?.kind === "file" ? await handle.getFile() : it.getAsFile();
      return { file, handle: handle?.kind === "file" ? handle : null };
    }));
    const files = entries.filter((x) => x.file);
    const images = files.filter((x) => x.file.type.startsWith("image/"));
    if (images.length && S.pdf) {
      const pageEl = document.elementFromPoint(e.clientX, e.clientY)?.closest(".page");
      const at = pageEl ? (() => { const i = +pageEl.dataset.index, r = pageEl.getBoundingClientRect(); return { page: i, x: (e.clientX - r.left) / S.scale, y: (e.clientY - r.top) / S.scale }; })() : null;
      for (const im of images) await insertImage(im.file, at);
      return;
    }
    openEntries(files);
  });

  // keyboard
  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      const k = e.key.toLowerCase();
      if (k === "o") { e.preventDefault(); $("#btn-open").click(); }
      else if (DESK && k === "w" && tabs.length) { e.preventDefault(); closeTab(tabIdx); }
      else if (DESK && k === "t" && e.shiftKey) { e.preventDefault(); reopenClosed(); }
      else if (DESK && (k === "tab" || k === "pagedown" || k === "pageup") && tabs.length > 1) {
        e.preventDefault();
        const back = k === "pageup" || (k === "tab" && e.shiftKey);
        switchTab((tabIdx + (back ? -1 : 1) + tabs.length) % tabs.length);
      }
      else if (k === "s") { e.preventDefault(); if (e.altKey) saveXopp(); else if (e.shiftKey) saveAs(); else saveToFile(true); }
      else if (k === "e") { e.preventDefault(); exportPdf(); }
      else if (k === "j") { e.preventDefault(); $("#btn-ai").click(); }
      else if (k === "u" && e.shiftKey) { e.preventDefault(); RA?.on ? RA.stop() : RA?.start(true); }
      else if (k === "f") { if (S.pdf) { e.preventDefault(); $("#find-input").focus(); $("#find-input").select(); } }
      else if (isTyping(e)) return;
      else if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); redo(); }
      else if (k === "=" || k === "+") { e.preventDefault(); zoomBy(1.2); }
      else if (k === "-") { e.preventDefault(); zoomBy(1 / 1.2); }
      else if (k === "0") { e.preventDefault(); S.fit = false; applyScale(1); }
      return;
    }
    if (isTyping(e) || e.altKey) return;
    const map = { v: "select", p: "pen", h: "highlighter", e: "eraser", t: "text", m: "move", n: "note" };
    if (map[e.key.toLowerCase()]) { setTool(map[e.key.toLowerCase()]); e.preventDefault(); }
    else if (e.key === "F9") { e.preventDefault(); $("#btn-sidebar").click(); }
    else if ((e.key === "Delete" || e.key === "Backspace") && S.sel) { e.preventDefault(); deleteSelection(); }
    else if (e.key === "Escape") { hideSelbar(); if (S.sel) select(null, null); }
    else if (S.sel && e.key.startsWith("Arrow")) {
      e.preventDefault();
      const d = (e.shiftKey ? 10 : 1);
      const before = geometry(S.sel.item);
      translateItem(S.sel.item, e.key === "ArrowLeft" ? -d : e.key === "ArrowRight" ? d : 0, e.key === "ArrowUp" ? -d : e.key === "ArrowDown" ? d : 0);
      pushOp({ t: "edit", page: S.sel.page, item: S.sel.item, before, after: geometry(S.sel.item) });
    }
  });

  window.addEventListener("beforeunload", (e) => {
    const fileBusy = S.file.mode === "on" && (S.file.saving || $("#file-state").textContent === "Saving…");
    if (S.dirty || fileBusy) { flushSave(); if (fileBusy) saveToFile(false); e.preventDefault(); }
  });
  const flushAll = () => {
    flushSave();
    if (S.pdf && S.file.dirty && S.file.mode === "on" && S.file.auto) saveToFile(false);
  };
  document.addEventListener("visibilitychange", () => { if (document.hidden) flushAll(); });
  window.addEventListener("pagehide", flushAll);
}

function initAndroidUi() {
  const dockBar = $("#m-dock-bar");
  const dockOpts = $("#m-dock-opts");
  const findBar = $("#m-find-bar");
  const moreBtn = $("#m-more-btn");
  const moreMenu = $("#m-more-menu");
  const collapseBtn = $("#m-dock-collapse");
  const expandBtn = $("#m-dock-expand");
  const aiFab = $("#m-ai-fab");
  if (!dockBar || !dockOpts || !findBar) return;

  // Move tools, options, and find bar into Android's floating bottom dock & expandable search strip.
  dockBar.insertBefore($("#tools"), collapseBtn);
  dockOpts.append($("#colors"), $(".color-pick"), $("#widths"), $("#text-opts"));
  findBar.insertBefore($("#find"), $("#m-find-close"));

  const syncLayout = () => {
    const phone = innerWidth < 768;
    document.body.classList.toggle("m-phone", phone);
    document.body.classList.toggle("m-tablet", !phone);
    if (phone) document.body.classList.add("no-thumbs");
    syncAndroidDockOpts();
    placeWeb();
  };
  syncLayout();
  window.addEventListener("resize", syncLayout);

  // Minimize / restore bottom tool dock for distraction-free reading.
  const setDockMin = (min) => {
    document.body.classList.toggle("m-dock-min", min);
    expandBtn.hidden = !min;
    syncAndroidDockOpts();
  };
  collapseBtn.onclick = () => setDockMin(true);
  expandBtn.onclick = () => setDockMin(false);

  // Small clickable AI button -> expands sheet (phone: roomy near-full with half/full toggle) / floating card (tablet).
  aiFab.onclick = () => setAiOpen(true, true);
  $("#ai-close").title = "Minimize AI";
  const toggleAiHalf = () => {
    document.body.classList.toggle("m-ai-half");
    webPlaced = "";
    placeWeb();
  };
  const aiSizeBtn = $("#m-ai-size");
  if (aiSizeBtn) aiSizeBtn.onclick = toggleAiHalf;
  const handle = $(".m-sheet-handle");
  if (handle) handle.onclick = toggleAiHalf;

  // Expandable Find bar
  $("#m-search-btn").onclick = () => {
    findBar.hidden = !findBar.hidden;
    if (!findBar.hidden) { $("#find-input").focus(); $("#find-input").select?.(); }
  };
  $("#m-find-close").onclick = () => { findBar.hidden = true; };

  // Overflow More menu (⋯)
  moreBtn.onclick = (e) => {
    e.stopPropagation();
    if (!moreMenu.hidden) { moreMenu.hidden = true; return; }
    const r = moreBtn.getBoundingClientRect();
    moreMenu.hidden = false;
    moreMenu.style.left = Math.max(8, Math.min(innerWidth - moreMenu.offsetWidth - 8, r.right - moreMenu.offsetWidth)) + "px";
    moreMenu.style.top = r.bottom + 4 + "px";
    placeWeb();
  };
  moreMenu.onclick = (e) => {
    const act = e.target.closest("[data-mm]")?.dataset.mm;
    if (!act) return;
    moreMenu.hidden = true;
    placeWeb();
    if (act === "recent") showOpenMenu(moreBtn);
    else if (act === "share") share.open();
    else if (act === "save-menu") window._inkwellShowSaveMenu?.(moreBtn);
    else if (act === "thumbs") $("#btn-sidebar").click();
    else if (act === "zoom-out") $("#btn-zoom-out").click();
    else if (act === "zoom-fit") { S.fit = true; if (S.pdf) applyScale(fitScale()); }
    else if (act === "zoom-in") $("#btn-zoom-in").click();
    else if (act === "image") $("#btn-image").click();
    else if (act === "addpage") $("#btn-addpage").click();
    else if (act === "read") $("#btn-read").click();
    else if (act === "settings") openSettings();
    else if (act === "help") $("#btn-help").click();
  };
  document.addEventListener("pointerdown", (e) => {
    if (!moreMenu.hidden && !e.target.closest?.("#m-more-menu, #m-more-btn")) { moreMenu.hidden = true; placeWeb(); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { moreMenu.hidden = true; findBar.hidden = true; placeWeb(); }
  });
  // On Phone, tapping a page thumbnail closes the overlay drawer automatically.
  $("#thumbs").addEventListener("click", (e) => {
    if (document.body.classList.contains("m-phone") && e.target.closest(".thumb")) {
      document.body.classList.add("no-thumbs");
    }
  });
}

async function init() {
  // Desktop app: settings and notes of the older WebKit build, copied in once.
  if (D?.takeImport) await D.takeImport().then(async (d) => { if (d) { await P.importOld(d); await D.importDone(); } }).catch((e) => console.warn("import", e));
  if (PANEL) { document.body.classList.add("panel"); document.title = "Reefora PDF AI"; }
  wire();
  const colors = await P.getSetting("colors", null);
  if (colors) Object.assign(S.color, colors);
  const widths = await P.getSetting("widths", null);
  if (widths) Object.assign(S.widthIdx, widths);
  const oldText = S.widthIdx.text;
  delete S.widthIdx.text;
  S.textFont = String((await P.getSetting("text.font", DEFAULT_FONT)) || DEFAULT_FONT);
  S.textStyle = (await P.getSetting("text.style", {})) || {};
  S.textSize = clampSize(+(await P.getSetting("text.size", WIDTHS.text[oldText ?? 1] ?? 14)) || 14);
  S.textScale = !!(await P.getSetting("text.scale", false));
  const zoom = await P.getSetting("zoom", "fit");
  if (zoom === "fit") S.fit = true; else { S.fit = false; S.scale = +zoom || 1.25; }
  if (!(await P.getSetting("ui.thumbs", true))) document.body.classList.add("no-thumbs");
  const w = await P.getSetting("ui.aiWidth", 0);
  if (w) $("#ai").style.width = w + "px";
  webChats = (await P.getSetting("web.chats", null)) || {};
  window.addEventListener("message", rememberWebChat);
  UI.chat = await P.getSetting("ui.chatTab", true);
  UI.search = await P.getSetting("ui.searchTab", true);
  if (D) {
    document.body.classList.add("desktop");
    if (WINDOWS) document.body.classList.add("windows");
    if (D.android) {
      document.body.classList.add("android");
      initAndroidUi();
    }
    if (D.android || WINDOWS) {
      // Wrapped/adaptive toolbars: panels below them follow their real height.
      const tb = $("#toolbar");
      new ResizeObserver(() => document.documentElement.style.setProperty("--tb-h", tb.offsetHeight + "px")).observe(tb);
    }
    $("#web-open").textContent = "Open in browser";
    $("#web-open").title = "Open this chat in your web browser";
    watchWeb();
    D.onDrop(async (paths) => openEntries(await pathEntries(paths)));
    D.onOpenPaths?.(async (paths) => openEntries(await pathEntries(paths)));
    // Links in AI answers and comments open in the browser.
    document.addEventListener("click", (e) => {
      const a = e.target.closest?.("a[href^='http']");
      if (!a || a.closest(".note-body[contenteditable='true']")) return;
      e.preventDefault();
      openLink(a.href);
    }, true);
  }
  // On Android, AI starts minimized as the small floating AI button so the PDF is unobstructed.
  setAiOpen(D?.android ? false : await P.getSetting("ui.ai", true));
  applyAiTabs();
  setTool("select"); // Inkwell always starts in Select text (the owner's choice); pen etc. are one key away
  hlFade = Math.min(0.9, Math.max(0, +(await P.getSetting("hl.fade", 0)) || 0));
  syncHlFadeUi();
  await loadAiSettings();
  aiResetChat();
  initOpenMenu();
  if (DESK) setOpenMode(await P.getSetting("open.mode", "tab"));
  await initLook();
  if (DESK) setWebSleep(await P.getSetting("web.sleep", 30));
  if (DESK) { setRestore(await P.getSetting("open.restore", true)); closedList = (await P.getSetting("closed.list", [])) || []; }
  showRecent();
  if (PANEL) initPanel();
  initWhatsNew({ $, P, auto: !PANEL, onToggle: () => { webPlaced = ""; placeWeb(); } })
    .then(() => initUpdate({ $, D, toast, onToggle: () => { webPlaced = ""; placeWeb(); } }))
    .catch((e) => console.warn("what's new", e));
  const file = new URLSearchParams(location.search).get("file");
  if (file) openUrl(file);
  else if (D) D.startupFiles().then(async (f) => {
    if (f.length) { sessionReady = true; return openEntries(await pathEntries(f)); }
    if (DESK) return restoreSession();
  }).catch(() => { sessionReady = true; });
}

init();
