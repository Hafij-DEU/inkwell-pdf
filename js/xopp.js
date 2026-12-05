// Xournal++ .xopp (gzip XML, fileversion 4) read/write.
// Item shapes used across the app:
//   stroke: { type:"stroke", tool:"pen"|"highlighter", color:[r,g,b,a], width, pts:[x,y,x,y...], pr:[w...]|null }
//   text:   { type:"text", text, x, y, size, font, color:[r,g,b,a], w? } (w = box width; Xournal++ gets the wrapped lines)
// Coordinates are PDF points with the origin at the page's top-left (pdf.js viewport at scale 1).

import { textLines, sanitizeItem, MAX_NOTES_BYTES } from "./ink.js";

const NAMED = {
  black: "#000000ff", blue: "#3333ccff", red: "#ff0000ff", green: "#008000ff",
  gray: "#808080ff", lightblue: "#00c0ffff", lightgreen: "#00ff00ff",
  magenta: "#ff00ffff", orange: "#ff8000ff", yellow: "#ffff00ff", white: "#ffffffff",
};

export function parseColor(s, def = [0, 0, 0, 1]) {
  if (!s) return def;
  s = NAMED[s.trim().toLowerCase()] || s.trim();
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
  if (!m) return def;
  const h = m[1] + (m[2] || "ff");
  return [0, 2, 4, 6].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
}

export function hexColor(c) {
  return "#" + c.map((v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0")).join("");
}

export function fmt(v) {
  const s = (Math.round(v * 100) / 100).toFixed(2).replace(/\.?0+$/, "");
  return s === "-0" || s === "" ? "0" : s;
}

const floats = (s) => (s || "").trim().split(/\s+/).map(Number).filter((n) => Number.isFinite(n));

async function gunzipIfNeeded(bytes) {
  if (bytes.byteLength > MAX_NOTES_BYTES) throw new Error(".xopp file is too large");
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const ds = new DecompressionStream("gzip");
    const reader = new Blob([bytes]).stream().pipeThrough(ds).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_NOTES_BYTES) {
        try { await reader.cancel(); } catch {}
        throw new Error(".xopp file is too large after decompression");
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { merged.set(c, off); off += c.byteLength; }
    return merged;
  }
  return bytes;
}

export async function gzip(bytes) {
  const cs = new CompressionStream("gzip");
  const out = new Response(new Blob([bytes]).stream().pipeThrough(cs));
  return new Uint8Array(await out.arrayBuffer());
}

/** Parse .xopp bytes -> { pdfName, pages:[{width,height,pdfPage,items}] } */
export async function parseXopp(bytes) {
  const xml = new TextDecoder().decode(await gunzipIfNeeded(bytes));
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("Not a valid .xopp file");
  const out = { pdfName: null, pages: [] };
  for (const pg of doc.getElementsByTagName("page")) {
    const page = {
      width: +pg.getAttribute("width") || 595.28,
      height: +pg.getAttribute("height") || 841.89,
      pdfPage: null,
      items: [],
    };
    const bg = pg.getElementsByTagName("background")[0];
    if (bg && bg.getAttribute("type") === "pdf") {
      const no = parseInt((bg.getAttribute("pageno") || "1").replace(/l+$/, ""), 10);
      page.pdfPage = Number.isFinite(no) ? Math.max(0, no - 1) : out.pages.length;
      const fn = bg.getAttribute("filename");
      if (fn && !out.pdfName) out.pdfName = fn.split(/[\\/]/).pop();
    }
    for (const layer of pg.getElementsByTagName("layer")) {
      for (const el of layer.children) {
        if (el.tagName === "stroke") {
          const p = floats(el.textContent);
          if (p.length < 2) continue;
          const pts = p.slice(0, p.length - (p.length % 2));
          const n = pts.length / 2;
          const w = floats(el.getAttribute("width"));
          let pr = floats(el.getAttribute("pressures"));
          if (pr.length !== n) {
            pr = w.length > 1 ? Array.from({ length: n }, (_, i) => w[1 + Math.min(Math.max(i - 1, 0), w.length - 2)]) : null;
          }
          page.items.push({
            type: "stroke",
            tool: el.getAttribute("tool") === "highlighter" ? "highlighter" : "pen",
            color: parseColor(el.getAttribute("color")),
            width: w[0] || 1.41,
            pts,
            pr,
          });
        } else if (el.tagName === "image") {
          const l = +el.getAttribute("left") || 0, t = +el.getAttribute("top") || 0;
          const r = +el.getAttribute("right") || l + 100, b = +el.getAttribute("bottom") || t + 100;
          const data = (el.textContent || "").replace(/\s+/g, "");
          if (data) {
            const img = sanitizeItem({ type: "image", src: "data:image/png;base64," + data, x: l, y: t, w: r - l, h: b - t });
            if (img) page.items.push(img);
          }
        } else if (el.tagName === "text") {
          page.items.push({
            type: "text",
            text: el.textContent || "",
            x: +el.getAttribute("x") || 0,
            y: +el.getAttribute("y") || 0,
            size: +el.getAttribute("size") || 12,
            ...xoppFont(el.getAttribute("font") || "Sans"),
            color: parseColor(el.getAttribute("color")),
          });
        }
      }
    }
    out.pages.push(page);
  }
  return out;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** pages: [{width,height,pdfPage,items}] */
export function buildXoppXml(pdfName, pages) {
  const o = ['<?xml version="1.0" standalone="no"?>', '<xournal creator="Inkwell PDF" fileversion="4">',
    "<title>Xournal++ document - see https://xournalpp.github.io/</title>"];
  let first = true;
  for (const pg of pages) {
    o.push(`<page width="${fmt(pg.width)}" height="${fmt(pg.height)}">`);
    if (pg.pdfPage != null && pdfName) {
      const src = first ? ` domain="absolute" filename="${esc(pdfName)}"` : "";
      first = false;
      o.push(`<background type="pdf"${src} pageno="${pg.pdfPage + 1}ll"/>`);
    } else {
      o.push('<background type="solid" color="#ffffffff" style="plain"/>');
    }
    o.push("<layer>");
    for (const it of pg.items) {
      if (it.type === "stroke") {
        const n = it.pts.length / 2;
        const pr = it.pr && it.pr.length === n ? ` pressures="${it.pr.map(fmt).join(" ")}"` : "";
        o.push(`<stroke tool="${it.tool}" color="${hexColor(it.color)}" width="${fmt(it.width)}"${pr}>${it.pts.map(fmt).join(" ")}</stroke>`);
      } else if (it.type === "image") {
        const b64 = String(it.src).replace(/^data:[^,]*,/, "");
        o.push(`<image left="${fmt(it.x)}" top="${fmt(it.y)}" right="${fmt(it.x + it.w)}" bottom="${fmt(it.y + it.h)}">${b64}</image>`);
      } else if (it.type === "text") {
        o.push(`<text font="${esc((it.font || "Sans") + (it.bold ? " Bold" : "") + (it.italic ? " Italic" : ""))}" size="${fmt(it.size)}" x="${fmt(it.x)}" y="${fmt(it.y)}" color="${hexColor(it.color)}">${esc(textLines(it).join("\n"))}</text>`);
      }
    }
    o.push("</layer>", "</page>");
  }
  o.push("</xournal>");
  return o.join("\n");
}

/** Xournal++ keeps the style in the font name (Pango style): "Sans Bold Italic". */
function xoppFont(name) {
  const out = { font: name };
  for (;;) {
    const m = /^(.+?)\s+(Bold|Italic|Oblique)$/i.exec(out.font);
    if (!m) break;
    out.font = m[1];
    if (/bold/i.test(m[2])) out.bold = true; else out.italic = true;
  }
  return out;
}

export async function buildXopp(pdfName, pages) {
  return gzip(new TextEncoder().encode(buildXoppXml(pdfName, pages)));
}
