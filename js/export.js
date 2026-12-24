// Writing ink into PDFs with pdf-lib.
//  - exportFlattened(): ink burned into the page content (a separate copy).
//  - writeAnnotated(): Edge-style save. Each item becomes a standard PDF
//    annotation (Ink / FreeText / Stamp with an appearance stream) so other
//    viewers show it, and the editable items are attached as
//    "inkwell-notes.json" so Inkwell can load them back exactly.
//  - stripInkwell(): removes what writeAnnotated added (for display/editing).
import {
  PDFDocument, StandardFonts, pushGraphicsState, popGraphicsState,
  concatTransformationMatrix, setLineWidth, setStrokingRgbColor, setFillingRgbColor,
  setLineCap, setLineJoin, LineCapStyle, LineJoinStyle, moveTo, lineTo, stroke, closePath, fillAndStroke,
  setGraphicsState, beginText, endText, setFontAndSize, showText, drawObject,
  PDFName, PDFNumber, PDFArray, PDFDict, PDFString, PDFHexString, AFRelationship,
} from "../vendor/pdf-lib.esm.min.js";
import { textLines, textBaselineOffset, itemBounds, textFont, drawTextDeco, DEFAULT_FONT, NOTE_SIZE, NOTE_PATH, NOTE_LINES } from "./ink.js";
import { fontBytes } from "./fonts.js";

export const NOTES_FILE = "inkwell-notes.json";
const NM_PREFIX = "inkwell:";

function invert([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}
const apply = ([a, b, c, d, e, f], x, y) => [a * x + c * y + e, b * x + d * y + f];

async function textPng(it) {
  const scale = 4;
  const lines = textLines(it);
  const c = new OffscreenCanvas(1, 1);
  let ctx = c.getContext("2d");
  ctx.font = textFont(it, scale);
  const w = it.w > 0 ? it.w * scale : Math.max(...lines.map((l) => ctx.measureText(l).width), 1);
  const lh = it.size * 1.25 * scale;
  c.width = Math.ceil(w) + 2;
  c.height = Math.ceil(lh * lines.length) + 2;
  ctx = c.getContext("2d");
  ctx.font = textFont(it, scale);
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = `rgba(${it.color.slice(0, 3).map((v) => Math.round(v * 255)).join(",")},${it.color[3] ?? 1})`;
  const off = textBaselineOffset(it) * scale;
  lines.forEach((l, i) => ctx.fillText(l, 0, i * lh + off));
  drawTextDeco(ctx, it, lines, 0, 0, scale);
  const blob = await c.convertToBlob({ type: "image/png" });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), w: c.width / scale, h: c.height / scale };
}

const dataUrlBytes = (src) => Uint8Array.from(atob(String(src).replace(/^data:[^,]*,/, "")), (c) => c.charCodeAt(0));

// ---- Fonts of text boxes ----
// Fonts that look like a PDF standard font use it (nothing embedded). Other fonts are embedded
// (only the letters used) when their file can be had; else the text is saved as a picture.
let fontSource = fontBytes;
/** fn(name) -> Promise<Uint8Array|null>: the TrueType/OpenType file of an installed font. */
export function setFontSource(fn) { fontSource = fn; }
let fontkitP = null;
const fontkit = () => (fontkitP ||= import("../vendor/fontkit.esm.min.js").then((m) => m.default));
function standardFont(name, bold = false, italic = false) {
  const n = String(name || DEFAULT_FONT).toLowerCase();
  const pick = (base, b, i, bi) => (bold && italic ? StandardFonts[bi] : bold ? StandardFonts[b] : italic ? StandardFonts[i] : StandardFonts[base]);
  if (/^(sans|sans-serif|system-ui|helvetica|arial|liberation sans|nimbus sans( l)?|arimo)$/.test(n)) return pick("Helvetica", "HelveticaBold", "HelveticaOblique", "HelveticaBoldOblique");
  if (/^(serif|times|times new roman|liberation serif|nimbus roman( no9 l)?|tinos)$/.test(n)) return pick("TimesRoman", "TimesRomanBold", "TimesRomanItalic", "TimesRomanBoldItalic");
  if (/^(monospace|courier|courier new|liberation mono|nimbus mono( ps| l)?|cousine)$/.test(n)) return pick("Courier", "CourierBold", "CourierOblique", "CourierBoldOblique");
  return null;
}

/** Shared objects (fonts, transparency states, images) for one save. */
class Shared {
  constructor(pdf) { this.pdf = pdf; this.gs = new Map(); this.imgs = new Map(); this.fonts = new Map(); }
  /** The PDF font for a text box font name, or null (then the text is drawn as a picture). */
  font(name, bold = false, italic = false) {
    const key = `${name || DEFAULT_FONT}|${!!bold}|${!!italic}`;
    if (!this.fonts.has(key)) this.fonts.set(key, this.loadFont(name || DEFAULT_FONT, !!bold, !!italic).catch(() => null));
    return this.fonts.get(key);
  }
  async loadFont(name, bold, italic) {
    const std = standardFont(name, bold, italic);
    if (std) return this.pdf.embedFont(std);
    const bytes = fontSource ? await fontSource(name, bold, italic) : null;
    if (!bytes?.length) return null;
    const cff = bytes[0] === 0x4f && bytes[1] === 0x54 && bytes[2] === 0x54 && bytes[3] === 0x4f; // "OTTO"
    if (cff && bytes.length > 3e6) return null; // CFF fonts are embedded whole: too big
    this.pdf.registerFontkit(await fontkit());
    return this.pdf.embedFont(bytes, { subset: !cff });
  }
  gstate(alpha, multiply) {
    const k = `${alpha.toFixed(3)}|${multiply}`;
    if (!this.gs.has(k)) {
      const dict = { Type: "ExtGState", CA: PDFNumber.of(alpha), ca: PDFNumber.of(alpha) };
      if (multiply) dict.BM = PDFName.of("Multiply");
      this.gs.set(k, this.pdf.context.register(this.pdf.context.obj(dict)));
    }
    return this.gs.get(k);
  }
  async image(key, bytes) {
    if (!this.imgs.has(key)) {
      const jpg = bytes[0] === 0xff && bytes[1] === 0xd8;
      this.imgs.set(key, jpg ? await this.pdf.embedJpg(bytes) : await this.pdf.embedPng(bytes));
    }
    return this.imgs.get(key);
  }
}

/** Resource names either on a page or in a private dictionary (appearance streams). */
function pageRes(page) {
  return {
    gs: (ref) => page.node.newExtGState("GS", ref),
    font: (ref) => page.node.newFontDictionary("F", ref),
    xo: (ref) => page.node.newXObject("X", ref),
  };
}
function localRes() {
  const d = { ExtGState: {}, Font: {}, XObject: {} };
  let n = 0;
  const add = (kind, tag) => (ref) => {
    for (const [k, v] of Object.entries(d[kind])) if (v === ref) return k;
    const k = `${tag}${++n}`;
    d[kind][k] = ref;
    return k;
  };
  return { gs: add("ExtGState", "GS"), font: add("Font", "F"), xo: add("XObject", "X"), dict: d };
}

/** Operators that draw one item in PDF user space (inv maps viewport -> user space). */
async function itemOps(it, inv, shared, res) {
  const ops = [];
  if (it.type === "stroke") {
    const p = it.pts, n = p.length / 2;
    const alpha = it.color[3] ?? 1;
    const hl = it.tool === "highlighter";
    ops.push(pushGraphicsState(), concatTransformationMatrix(...inv));
    if (alpha < 0.999 || hl) ops.push(setGraphicsState(res.gs(shared.gstate(alpha, hl))));
    ops.push(setStrokingRgbColor(it.color[0], it.color[1], it.color[2]),
      setLineCap(hl ? LineCapStyle.Butt : LineCapStyle.Round), setLineJoin(LineJoinStyle.Round));
    if (!it.pr || hl) {
      ops.push(setLineWidth(it.width), moveTo(p[0], p[1]));
      if (n === 1) ops.push(lineTo(p[0] + 0.01, p[1]));
      for (let i = 1; i < n; i++) ops.push(lineTo(p[2 * i], p[2 * i + 1]));
      ops.push(stroke());
    } else {
      if (n === 1) ops.push(setLineWidth(it.pr[0]), moveTo(p[0], p[1]), lineTo(p[0] + 0.01, p[1]), stroke());
      for (let i = 1; i < n; i++) {
        ops.push(setLineWidth((it.pr[i - 1] + it.pr[i]) / 2), moveTo(p[2 * i - 2], p[2 * i - 1]), lineTo(p[2 * i], p[2 * i + 1]), stroke());
      }
    }
    ops.push(popGraphicsState());
  } else if (it.type === "text") {
    const font = await shared.font(it.font, it.bold, it.italic);
    const lines = textLines(it);
    let vector = !!font;
    try {
      const fk = font?.embedder?.font; // embedded fonts: every letter must be in the font
      if (fk?.hasGlyphForCodePoint) vector = lines.every((l) => [...l].every((ch) => /\s/.test(ch) || fk.hasGlyphForCodePoint(ch.codePointAt(0))));
      if (vector) lines.forEach((l) => font.encodeText(l));
    } catch { vector = false; }
    if (vector) {
      const fname = res.font(font.ref);
      const lh = it.size * 1.25, off = textBaselineOffset(it);
      const alpha = it.color[3] ?? 1;
      lines.forEach((line, i) => {
        ops.push(pushGraphicsState(), concatTransformationMatrix(...inv),
          // flip back so glyphs stand upright; baseline ~0.8em below the top
          concatTransformationMatrix(1, 0, 0, -1, it.x, it.y + i * lh + off));
        if (alpha < 0.999) ops.push(setGraphicsState(res.gs(shared.gstate(alpha, false))));
        ops.push(setFillingRgbColor(it.color[0], it.color[1], it.color[2]), beginText(),
          setFontAndSize(fname, it.size), showText(font.encodeText(line)), endText());
        const w = (it.underline || it.strike) && line.trim() ? font.widthOfTextAtSize(line.replace(/\s+$/, ""), it.size) : 0;
        if (w) {
          // Glyph space here: y up from the baseline.
          ops.push(setStrokingRgbColor(it.color[0], it.color[1], it.color[2]), setLineWidth(Math.max(0.5, it.size * 0.06)), setLineCap(LineCapStyle.Butt));
          const t = Math.max(0.5, it.size * 0.06) / 2;
          if (it.underline) ops.push(moveTo(0, -it.size * 0.12 - t), lineTo(w, -it.size * 0.12 - t), stroke());
          if (it.strike) ops.push(moveTo(0, it.size * 0.3 - t), lineTo(w, it.size * 0.3 - t), stroke());
        }
        ops.push(popGraphicsState());
      });
    } else {
      const png = await textPng(it);
      const img = await shared.image(`text:${it.text}:${it.size}:${it.w}:${it.color}:${it.font}:${textFont(it)}:${!!it.underline}:${!!it.strike}`, png.bytes);
      ops.push(pushGraphicsState(), concatTransformationMatrix(...inv),
        concatTransformationMatrix(png.w, 0, 0, -png.h, it.x, it.y + png.h), drawObject(res.xo(img.ref)), popGraphicsState());
    }
  } else if (it.type === "note") {
    const s = NOTE_SIZE, P = (u, v) => [it.x + u * s, it.y + v * s];
    ops.push(pushGraphicsState(), concatTransformationMatrix(...inv), setLineJoin(LineJoinStyle.Round), setLineCap(LineCapStyle.Round),
      setFillingRgbColor(it.color[0], it.color[1], it.color[2]), setStrokingRgbColor(0.3, 0.3, 0.3), setLineWidth(s * 0.05));
    NOTE_PATH.forEach(([u, v], k) => ops.push((k ? lineTo : moveTo)(...P(u, v))));
    ops.push(closePath(), fillAndStroke(), setLineWidth(s * 0.06));
    for (const [u0, v, u1] of NOTE_LINES) ops.push(moveTo(...P(u0, v)), lineTo(...P(u1, v)));
    ops.push(stroke(), popGraphicsState());
  } else if (it.type === "image") {
    const img = await shared.image(it.src, dataUrlBytes(it.src));
    ops.push(pushGraphicsState(), concatTransformationMatrix(...inv),
      concatTransformationMatrix(it.w, 0, 0, -it.h, it.x, it.y + it.h), drawObject(res.xo(img.ref)), popGraphicsState());
  }
  return ops;
}

/**
 * pdfBytes: original PDF. pagesItems: Map<pageIndex, items[]>.
 * transforms: pdf.js viewport.transform at scale 1 (rotation applied), per page.
 */
export async function exportFlattened(pdfBytes, pagesItems, transforms) {
  const pdf = await PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
  const pages = pdf.getPages();
  const shared = new Shared(pdf);
  for (const [index, items] of pagesItems) {
    const page = pages[index];
    if (!page || !items?.length) continue;
    const inv = invert(transforms[index]);
    const res = pageRes(page);
    for (const it of items) {
      if (it.type === "note") await addNoteAnnot(pdf, page, it, inv, shared, `${NM_PREFIX}flat:${index}:${items.indexOf(it)}`);
      else page.pushOperators(...(await itemOps(it, inv, shared, res)));
    }
  }
  return pdf.save();
}

/** A standard comment (Text annotation, "sticky note") with our icon as its appearance. */
async function addNoteAnnot(pdf, page, it, inv, shared, nm) {
  const ctx = pdf.context;
  let annots = page.node.Annots();
  if (!annots) { annots = ctx.obj([]); page.node.set(PDFName.of("Annots"), annots); }
  const res = localRes();
  const rect = userRect(it, inv);
  const ap = ctx.register(ctx.formXObject(await itemOps(it, inv, shared, res), { BBox: rect, Resources: res.dict }));
  const ref = ctx.register(ctx.obj({
    Type: "Annot", Subtype: "Text", Rect: rect, F: 4 | 8 | 16, P: page.ref, NM: PDFString.of(nm),
    T: PDFHexString.fromText(it.author || "Reefora PDF"), M: PDFString.fromDate(new Date()),
    Contents: PDFHexString.fromText(it.text || ""), Name: PDFName.of("Comment"), Open: false,
    C: it.color.slice(0, 3), AP: { N: ap },
  }));
  annots.push(ref);
  return ref;
}

/** Insert an empty page after page `after` (0-based), the same size and rotation as that page. */
export async function insertBlankPage(bytes, after) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const src = pdf.getPage(after);
  const box = src.getMediaBox();
  const page = pdf.insertPage(after + 1, [box.width, box.height]);
  page.setMediaBox(box.x, box.y, box.width, box.height);
  const rot = src.getRotation();
  if (rot?.angle) page.setRotation(rot);
  return pdf.save();
}

// ------------------------------------------------------------------ Edge-style save

function userRect(it, inv) {
  const [x0, y0, x1, y1] = itemBounds(it);
  const pts = [apply(inv, x0, y0), apply(inv, x1, y0), apply(inv, x0, y1), apply(inv, x1, y1)];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1];
}

/** Is this an encrypted PDF that pdf-lib can't safely rewrite? */
export async function canRewrite(pdfBytes) {
  try {
    const pdf = await PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
    return !pdf.isEncrypted;
  } catch {
    return false;
  }
}

/** Clean PDF + items -> PDF with annotations and the notes attachment. */
/** meta.id: Inkwell's id for this document, kept in the file so the browser copy is found again
 *  (rewriting the PDF changes pdf.js's fingerprint). */
export async function writeAnnotated(cleanBytes, pagesItems, transforms, meta = {}) {
  const pdf = await PDFDocument.load(cleanBytes, { updateMetadata: false });
  const ctx = pdf.context;
  const pages = pdf.getPages();
  const shared = new Shared(pdf);
  const notes = { app: "Inkwell PDF", version: 1, updated: Date.now(), ...(meta.id ? { id: String(meta.id) } : {}), pages: {} };
  let n = 0;
  for (const [index, items] of pagesItems) {
    const page = pages[index];
    if (!page || !items?.length) continue;
    notes.pages[index] = items;
    const inv = invert(transforms[index]);
    let annots = page.node.Annots();
    if (!annots) { annots = ctx.obj([]); page.node.set(PDFName.of("Annots"), annots); }
    for (const it of items) {
      if (it.type === "note") { await addNoteAnnot(pdf, page, it, inv, shared, `${NM_PREFIX}${index}:${++n}`); continue; }
      const res = localRes();
      const ops = await itemOps(it, inv, shared, res);
      const rect = userRect(it, inv);
      const ap = ctx.register(ctx.formXObject(ops, { BBox: rect, Resources: res.dict }));
      const base = {
        Type: "Annot", Rect: rect, F: 4, P: page.ref,
        NM: PDFString.of(`${NM_PREFIX}${index}:${++n}`),
        T: PDFHexString.fromText("Reefora PDF"),
        M: PDFString.fromDate(new Date()),
        AP: { N: ap },
      };
      let dict;
      if (it.type === "stroke") {
        const list = [];
        for (let i = 0; i < it.pts.length; i += 2) list.push(...apply(inv, it.pts[i], it.pts[i + 1]));
        dict = {
          ...base, Subtype: "Ink", InkList: [list], C: it.color.slice(0, 3),
          CA: it.color[3] ?? 1, BS: { W: it.width, S: PDFName.of("S") },
          ...(it.tool === "highlighter" ? { IT: PDFName.of("InkHighlight") } : {}),
        };
      } else if (it.type === "text") {
        const [r, g, b] = it.color;
        dict = {
          ...base, Subtype: "FreeText", Contents: PDFHexString.fromText(it.text),
          DA: PDFString.of(`/Helv ${it.size} Tf ${r} ${g} ${b} rg`), Q: 0,
        };
      } else if (it.type === "image") {
        dict = { ...base, Subtype: "Stamp", Name: PDFName.of("Image"), Contents: PDFHexString.fromText("Image") };
      } else continue;
      annots.push(ctx.register(ctx.obj(dict)));
    }
  }
  if (n) {
    await pdf.attach(new TextEncoder().encode(JSON.stringify(notes)), NOTES_FILE, {
      mimeType: "application/json",
      description: "Reefora PDF ink (editable copy of the annotations)",
      modificationDate: new Date(),
      afRelationship: AFRelationship.Supplement,
    });
  }
  return pdf.save();
}

const decode = (o) => { try { return o?.decodeText?.() ?? ""; } catch { return ""; } };

function deleteTree(ctx, ref, seen = new Set()) {
  // Delete an object and the streams/dicts it alone owns (our appearance streams, images, file streams).
  if (!ref || seen.has(String(ref))) return;
  seen.add(String(ref));
  const obj = ctx.lookup(ref);
  ctx.delete(ref);
  const dict = obj instanceof PDFDict ? obj : obj?.dict;
  if (!dict) return;
  for (const key of ["AP", "N", "Resources", "XObject", "EF", "F", "UF"]) {
    const v = dict.get(PDFName.of(key));
    if (!v) continue;
    if (v.constructor?.name === "PDFRef" || typeof v.objectNumber === "number") deleteTree(ctx, v, seen);
    else if (v instanceof PDFDict) for (const [, sub] of v.entries()) {
      if (typeof sub?.objectNumber === "number") deleteTree(ctx, sub, seen);
      else if (sub instanceof PDFDict) for (const [, s2] of sub.entries()) if (typeof s2?.objectNumber === "number") deleteTree(ctx, s2, seen);
    }
  }
}

/** Remove Inkwell annotations and the notes attachment. Returns { bytes, removed }. */
export async function stripInkwell(bytes) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = pdf.context;
  let removed = 0;
  for (const page of pdf.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const ref = annots.get(i);
      const a = annots.lookup(i);
      if (a instanceof PDFDict && decode(a.lookup(PDFName.of("NM"))).startsWith(NM_PREFIX)) {
        annots.remove(i);
        if (typeof ref?.objectNumber === "number") deleteTree(ctx, ref);
        removed++;
      }
    }
    if (annots.size() === 0) page.node.delete(PDFName.of("Annots"));
  }
  const names = pdf.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const ef = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const arr = ef?.lookupMaybe(PDFName.of("Names"), PDFArray);
  const af = pdf.catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
  if (arr) {
    for (let i = arr.size() - 2; i >= 0; i -= 2) {
      if (decode(arr.lookup(i)) !== NOTES_FILE) continue;
      const spec = arr.get(i + 1);
      arr.remove(i + 1);
      arr.remove(i);
      if (af) for (let k = af.size() - 1; k >= 0; k--) if (String(af.get(k)) === String(spec)) af.remove(k);
      if (typeof spec?.objectNumber === "number") deleteTree(ctx, spec);
      removed++;
    }
    if (arr.size() === 0) names.delete(PDFName.of("EmbeddedFiles"));
    if (names && names.entries().length === 0) pdf.catalog.delete(PDFName.of("Names"));
    if (af && af.size() === 0) pdf.catalog.delete(PDFName.of("AF"));
  }
  return { bytes: removed ? await pdf.save() : bytes, removed };
}
