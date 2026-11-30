// Fonts for text boxes: every font installed on this computer, in a searchable list (recent first).
// Desktop app: the list and the font files come from fontconfig. Extension: from the browser's
// Local Font Access (Chrome asks once); until then, well-known fonts that are installed.
import { D } from "./desktop.js";
import { DEFAULT_FONT, fontStack } from "./ink.js";

const $ = (s) => document.querySelector(s);
const byName = new Intl.Collator(undefined, { sensitivity: "base" }).compare;

/** Font names with a nicer label. */
const BASIC = [
  [DEFAULT_FONT, "Default (Sans)"],
  ["serif", "Serif"],
  ["monospace", "Monospace"],
  ["cursive", "Handwriting"],
];
export const fontLabel = (n) => (BASIC.find(([k]) => k === (n || DEFAULT_FONT))?.[1] ?? n);

// Checked one by one when the full list is not available (extension without permission).
const COMMON = ["Arial", "Arial Black", "Arial Narrow", "Bahnschrift", "Book Antiqua", "Bookman Old Style", "Calibri", "Cambria",
  "Candara", "Century Gothic", "Comic Sans MS", "Consolas", "Constantia", "Corbel", "Courier New", "Franklin Gothic Medium",
  "Gabriola", "Garamond", "Georgia", "Impact", "Ink Free", "Lucida Console", "Lucida Sans Unicode", "Microsoft Sans Serif",
  "Palatino Linotype", "Segoe Print", "Segoe Script", "Segoe UI", "Sitka Text", "Tahoma", "Times New Roman", "Trebuchet MS",
  "Verdana", "Cantarell", "DejaVu Sans", "DejaVu Sans Mono", "DejaVu Serif", "Liberation Sans", "Liberation Serif",
  "Liberation Mono", "Noto Sans", "Noto Serif", "Noto Sans Mono", "Ubuntu", "Ubuntu Mono", "Inter", "Roboto", "Roboto Slab",
  "Roboto Mono", "Open Sans", "Lato", "Montserrat", "Source Sans Pro", "Source Serif Pro", "Source Code Pro", "Fira Sans",
  "Fira Code", "Merriweather", "Playfair Display", "Oswald", "Raleway", "PT Sans", "PT Serif", "Nunito", "Poppins",
  "Helvetica", "Helvetica Neue", "Avenir", "Futura", "Gill Sans", "Optima", "Baskerville", "Didot", "Menlo", "Monaco",
  "Hoefler Text", "C059", "P052", "URW Bookman", "Nimbus Sans", "Nimbus Roman", "Z003", "Comic Neue", "Caveat",
  "Dancing Script", "Pacifico", "Lobster", "Indie Flower", "Kalam", "Patrick Hand", "Latin Modern Roman", "TeX Gyre Pagella",
  "TeX Gyre Termes", "TeX Gyre Heros", "Linux Libertine O", "Linux Biolinum O", "EB Garamond", "Crimson Text", "Lora"];

let probeCtx = null;
function installed(name) {
  probeCtx ||= document.createElement("canvas").getContext("2d");
  const t = "mmmmmmmmmmlli WQ@#0Oo";
  return ["monospace", "serif", "sans-serif"].some((base) => {
    probeCtx.font = `40px ${base}`;
    const w0 = probeCtx.measureText(t).width;
    probeCtx.font = `40px "${name}", ${base}`;
    return probeCtx.measureText(t).width !== w0;
  });
}

let all = null;        // installed font names
let allP = null;
let local = null;      // extension: family -> FontData[] (Local Font Access)
let listError = "";

function installedFonts() {
  return (allP ||= (async () => {
    if (D) {
      try {
        all = await Promise.race([D.listFonts(), new Promise((_, no) => setTimeout(() => no(new Error("timed out")), 8000))]);
      } catch (e) { listError = String(e?.message || e); all = []; }
    }
    if (!all?.length) all = COMMON.filter(installed).sort(byName);
    return all;
  })());
}

const canAskLocal = () => !D && "queryLocalFonts" in window && !local;
/** Extension: every installed font, from the browser (needs a click the first time). */
async function askLocalFonts() {
  try {
    const list = await window.queryLocalFonts();
    if (!list.length) return false;
    local = new Map();
    for (const f of list) { if (!local.has(f.family)) local.set(f.family, []); local.get(f.family).push(f); }
    all = [...new Set([...local.keys(), ...(all || [])])].sort(byName);
    return true;
  } catch { return false; }
}
async function localGranted() {
  if (local || !("queryLocalFonts" in window)) return !!local;
  try { if ((await navigator.permissions.query({ name: "local-fonts" })).state === "granted") return askLocalFonts(); } catch {}
  return false;
}

/** The font file of an installed family (for embedding into the PDF), or null. */
export async function fontBytes(name, bold = false, italic = false) {
  if (!name || name === DEFAULT_FONT) return null;
  if (D) return D.fontFile(name, bold, italic);
  if (!(await localGranted())) return null;
  const faces = local.get(name);
  if (!faces) return null;
  const want = (x) => /bold|black|heavy|semibold/i.test(x.style) === bold && /italic|oblique/i.test(x.style) === italic;
  const f = (bold || italic ? faces.find(want) : null) || faces.find((x) => /^(regular|normal|book|roman)$/i.test(x.style)) || faces[0];
  try { return new Uint8Array(await (await f.blob()).arrayBuffer()); } catch { return null; }
}

/**
 * The font button in the text options bar and its menu.
 * opts: current() -> name, choose(name), getSetting, setSetting
 */
export function initFontPicker(opts) {
  const btn = $("#font-btn"), menu = $("#font-menu"), search = $("#font-search"), list = $("#font-list"), ask = $("#font-local");
  let recent = [];
  opts.getSetting("text.fontRecent", []).then((r) => { if (Array.isArray(r)) recent = r.slice(0, 8); });

  const row = (name, label = fontLabel(name)) => {
    const b = document.createElement("button");
    b.type = "button";
    b.role = "option";
    b.dataset.font = name;
    b.textContent = label;
    b.title = label;
    b.style.fontFamily = fontStack(name);
    b.setAttribute("aria-selected", String(name === (opts.current() || DEFAULT_FONT)));
    return b;
  };
  const head = (t) => { const d = document.createElement("div"); d.className = "menu-label"; d.textContent = t; return d; };

  function render() {
    const q = search.value.trim().toLowerCase();
    const fonts = all || [];
    const match = (n) => !q || n.toLowerCase().includes(q) || fontLabel(n).toLowerCase().includes(q);
    list.replaceChildren();
    const rec = recent.filter((n) => n !== DEFAULT_FONT && match(n));
    if (!q && rec.length) { list.append(head("Recent")); rec.forEach((n) => list.append(row(n))); }
    const basic = BASIC.filter(([n, l]) => match(n) || l.toLowerCase().includes(q));
    if (basic.length) { list.append(head("Basic")); basic.forEach(([n, l]) => list.append(row(n, l))); }
    const inst = fonts.filter(match);
    list.append(head(`On this computer (${inst.length})`));
    inst.forEach((n) => list.append(row(n)));
    if (!inst.length) {
      const p = document.createElement("p");
      p.className = "font-none";
      p.textContent = !all ? "Loading fonts…" : q ? "No font with that name." : "No fonts found." + (listError ? ` (${listError})` : "");
      list.append(p);
    }
    ask.hidden = !canAskLocal();
  }

  function place() {
    const r = btn.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = r.bottom + 4 + "px";
  }
  function open() {
    menu.hidden = false;
    search.value = "";
    render();
    place();
    search.focus();
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "center" });
    if (!all) installedFonts().then(() => { if (!menu.hidden) render(); }, (e) => { listError = String(e); render(); });
  }
  const close = () => { menu.hidden = true; };
  function choose(name) {
    recent = [name, ...recent.filter((n) => n !== name)].slice(0, 8);
    opts.setSetting("text.fontRecent", recent);
    close();
    opts.choose(name);
  }

  setTimeout(() => installedFonts().catch(() => {}), 1500); // have the list ready before the first click
  btn.onclick = (e) => { e.stopPropagation(); if (menu.hidden) open(); else close(); };
  search.oninput = render;
  list.onclick = (e) => { const b = e.target.closest("[data-font]"); if (b) choose(b.dataset.font); };
  ask.onclick = async () => {
    if (!(await askLocalFonts())) { ask.textContent = "The browser did not give the font list"; ask.disabled = true; return; }
    render();
  };
  menu.addEventListener("keydown", (e) => {
    const rows = [...list.querySelectorAll("[data-font]")];
    const i = rows.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); close(); btn.focus(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); rows[Math.min(rows.length - 1, i + 1)]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); (i <= 0 ? search : rows[i - 1]).focus(); }
    else if (e.key === "Enter" && document.activeElement === search && rows.length) { e.preventDefault(); choose(rows[0].dataset.font); }
    e.stopPropagation(); // keep tool shortcuts (p, t, n…) out of the search box
  });
  document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !e.target.closest?.("#font-menu, #font-btn")) close(); });
  window.addEventListener("resize", () => { if (!menu.hidden) place(); });

  /** Show the current font on the button. */
  return function syncFontButton(name) {
    btn.textContent = fontLabel(name);
    btn.style.fontFamily = fontStack(name);
    btn.title = `Font: ${fontLabel(name)}`;
  };
}
