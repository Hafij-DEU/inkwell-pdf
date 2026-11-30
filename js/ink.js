// Drawing and hit-testing of ink items on a canvas. Coordinates: PDF points, top-left origin.

export const rgba = (c, aMul = 1) =>
  `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${(c[3] ?? 1) * aMul})`;

export const FONT_STACK = '"Noto Sans", "DejaVu Sans", Arial, sans-serif';

/** "Sans" is the default font (Xournal++ uses that name too). */
export const DEFAULT_FONT = "Sans";
const GENERIC = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui"]);
/** CSS font-family list for a text box font name; unknown names fall back to the default stack. */
export function fontStack(name) {
  if (!name || name === DEFAULT_FONT) return FONT_STACK;
  const n = String(name).replace(/["\\]/g, "");
  return `${GENERIC.has(n) ? n : `"${n}"`}, ${FONT_STACK}`;
}

export function textFont(it, scale = 1) {
  return `${it.italic ? "italic " : ""}${it.bold ? "bold " : ""}${it.size * scale}px ${fontStack(it.font)}`;
}

/** Underline / strikethrough of a text box's lines (ctx in the box's units times k, baseline offset off). */
export function drawTextDeco(ctx, it, lines, x, y, k = 1) {
  if (!it.underline && !it.strike) return;
  const lh = it.size * 1.25 * k, off = textBaselineOffset(it) * k, t = Math.max(0.5, it.size * 0.06) * k;
  lines.forEach((l, i) => {
    const w = ctx.measureText(l.replace(/\s+$/, "")).width;
    if (!w) return;
    const base = y + i * lh + off;
    if (it.underline) ctx.fillRect(x, base + it.size * 0.12 * k, w, t);
    if (it.strike) ctx.fillRect(x, base - it.size * 0.3 * k, w, t);
  });
}

/** Draw one item. ctx is already scaled so 1 unit = 1 PDF point. */
export function drawItem(ctx, it) {
  if (it.type === "stroke") drawStroke(ctx, it);
  else if (it.type === "text") drawText(ctx, it);
  else if (it.type === "image") drawImageItem(ctx, it);
  else if (it.type === "note") drawNote(ctx, it);
}

/** Comment (sticky note) icon size in PDF points. */
export const NOTE_SIZE = 20;

/** Outline of the note icon: a speech bubble, in units of the icon size (0..1). */
export const NOTE_PATH = [[0.06, 0.06], [0.94, 0.06], [0.94, 0.7], [0.48, 0.7], [0.24, 0.95], [0.28, 0.7], [0.06, 0.7]];
export const NOTE_LINES = [[0.2, 0.25, 0.8], [0.2, 0.39, 0.8], [0.2, 0.53, 0.6]];

export function drawNote(ctx, it) {
  const s = NOTE_SIZE;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.beginPath();
  NOTE_PATH.forEach(([u, v], k) => (k ? ctx.lineTo : ctx.moveTo).call(ctx, it.x + u * s, it.y + v * s));
  ctx.closePath();
  ctx.fillStyle = rgba(it.color);
  ctx.fill();
  ctx.lineWidth = s * 0.05;
  ctx.strokeStyle = "rgba(0,0,0,.55)";
  ctx.stroke();
  ctx.beginPath();
  for (const [u0, v, u1] of NOTE_LINES) { ctx.moveTo(it.x + u0 * s, it.y + v * s); ctx.lineTo(it.x + u1 * s, it.y + v * s); }
  ctx.lineWidth = s * 0.06;
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(0,0,0,.6)";
  ctx.stroke();
  ctx.restore();
}

// Decoded images, keyed by data URL. onImageLoad(fn) lets the app redraw when one finishes.
const imgCache = new Map();
let imgListener = null;
export function onImageLoad(fn) { imgListener = fn; }
export function imageFor(src) {
  let e = imgCache.get(src);
  if (!e) {
    e = { img: new Image(), ready: false };
    e.img.onload = () => { e.ready = true; imgListener?.(); };
    e.img.src = src;
    imgCache.set(src, e);
  }
  return e.ready ? e.img : null;
}

export function drawImageItem(ctx, it) {
  const img = imageFor(it.src);
  if (img) ctx.drawImage(img, it.x, it.y, it.w, it.h);
  else {
    ctx.save();
    ctx.fillStyle = "rgba(128,128,128,.15)";
    ctx.fillRect(it.x, it.y, it.w, it.h);
    ctx.restore();
  }
}

/** Move an item by dx, dy (PDF points). */
export function translateItem(it, dx, dy) {
  if (it.type === "stroke") for (let i = 0; i < it.pts.length; i += 2) { it.pts[i] += dx; it.pts[i + 1] += dy; }
  else { it.x += dx; it.y += dy; }
}

/** Copy of the fields a move/resize changes, for undo. */
export function geometry(it) {
  return it.type === "stroke" ? { pts: it.pts.slice() } : it.type === "note" ? { x: it.x, y: it.y } : it.type === "image" ? { x: it.x, y: it.y, w: it.w, h: it.h }
    : { x: it.x, y: it.y, size: it.size, w: it.w };
}

export function drawStroke(ctx, s) {
  const p = s.pts;
  const n = p.length / 2;
  if (n === 0) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (s.tool === "highlighter") {
    // One path at constant width so overlaps inside one stroke don't darken.
    ctx.globalCompositeOperation = "multiply";
    ctx.strokeStyle = rgba(s.color);
    ctx.lineWidth = s.width;
    ctx.lineCap = "butt";
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    for (let i = 1; i < n; i++) ctx.lineTo(p[2 * i], p[2 * i + 1]);
    if (n === 1) ctx.lineTo(p[0] + 0.01, p[1]);
    ctx.stroke();
  } else if (!s.pr) {
    ctx.strokeStyle = rgba(s.color);
    ctx.lineWidth = s.width;
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    if (n === 1) ctx.lineTo(p[0] + 0.01, p[1]);
    // Quadratic smoothing through midpoints.
    for (let i = 1; i < n - 1; i++) {
      const mx = (p[2 * i] + p[2 * i + 2]) / 2, my = (p[2 * i + 1] + p[2 * i + 3]) / 2;
      ctx.quadraticCurveTo(p[2 * i], p[2 * i + 1], mx, my);
    }
    if (n > 1) ctx.lineTo(p[2 * n - 2], p[2 * n - 1]);
    ctx.stroke();
  } else {
    // Variable width: one segment per point pair.
    ctx.strokeStyle = rgba(s.color);
    if (n === 1) {
      ctx.fillStyle = rgba(s.color);
      ctx.beginPath();
      ctx.arc(p[0], p[1], s.pr[0] / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 1; i < n; i++) {
      ctx.lineWidth = (s.pr[i - 1] + s.pr[i]) / 2;
      ctx.beginPath();
      ctx.moveTo(p[2 * i - 2], p[2 * i - 1]);
      ctx.lineTo(p[2 * i], p[2 * i + 1]);
      ctx.stroke();
    }
  }
  ctx.restore();
}

let measureCtx = null;
const mctx = (it) => { measureCtx ||= new OffscreenCanvas(1, 1).getContext("2d"); measureCtx.font = textFont(it); return measureCtx; };

/** Lines as shown: the typed lines, word-wrapped to the box width it.w (PDF points) when the box has one. */
export function textLines(it) {
  const raw = String(it.text).split("\n");
  if (!(it.w > 0)) return raw;
  const ctx = mctx(it);
  const fits = (t) => ctx.measureText(t).width <= it.w;
  const out = [];
  for (const line of raw) {
    let cur = "";
    for (const word of line.split(/(?<= )/)) { // keep the space with the word before it
      if (fits(cur + word) || (!cur && fits(word.trimEnd()))) { cur += word; continue; }
      if (cur) out.push(cur.trimEnd()), (cur = "");
      if (fits(word.trimEnd())) { cur = word; continue; }
      for (const ch of word) { // one word wider than the box: break it
        if (cur && !fits(cur + ch)) out.push(cur), (cur = "");
        cur += ch;
      }
    }
    out.push(cur.trimEnd());
  }
  return out;
}

/** Distance from a line's top to its baseline, the way a CSS line box with line-height 1.25 places it,
 *  so text looks the same while typing (textarea) and after (canvas, PDF). */
export function textBaselineOffset(it) {
  const m = mctx(it).measureText("Hg");
  const a = m.fontBoundingBoxAscent ?? it.size * 0.8, d = m.fontBoundingBoxDescent ?? it.size * 0.2;
  return (it.size * 1.25 - (a + d)) / 2 + a;
}

export function drawText(ctx, it) {
  ctx.save();
  ctx.fillStyle = rgba(it.color);
  ctx.font = textFont(it);
  ctx.textBaseline = "alphabetic";
  const lh = it.size * 1.25, off = textBaselineOffset(it);
  const lines = textLines(it);
  lines.forEach((line, i) => ctx.fillText(line, it.x, it.y + i * lh + off));
  drawTextDeco(ctx, it, lines, it.x, it.y);
  ctx.restore();
}

export function itemBounds(it) {
  if (it.type === "note") return [it.x, it.y, it.x + NOTE_SIZE, it.y + NOTE_SIZE];
  if (it.type === "image") return [it.x, it.y, it.x + it.w, it.y + it.h];
  if (it.type === "stroke") {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < it.pts.length; i += 2) {
      x0 = Math.min(x0, it.pts[i]); x1 = Math.max(x1, it.pts[i]);
      y0 = Math.min(y0, it.pts[i + 1]); y1 = Math.max(y1, it.pts[i + 1]);
    }
    const pad = Math.max(it.width, ...(it.pr || [0])) / 2;
    return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  }
  const lines = textLines(it);
  const ctx = mctx(it);
  const w = it.w > 0 ? it.w : Math.max(4, ...lines.map((l) => ctx.measureText(l).width));
  return [it.x, it.y, it.x + w, it.y + lines.length * it.size * 1.25];
}

function segDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx - px, cy = ay + t * dy - py;
  return cx * cx + cy * cy;
}

/** Does a circle at (x,y) with radius r touch the item? */
export function hitItem(it, x, y, r) {
  const b = itemBounds(it);
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  if (it.type !== "stroke") return true;
  const p = it.pts;
  const n = p.length / 2;
  for (let i = 0; i < n; i++) {
    const w = (it.pr ? it.pr[i] : it.width) / 2 + r;
    const j = Math.max(0, i - 1);
    if (segDist2(x, y, p[2 * j], p[2 * j + 1], p[2 * i], p[2 * i + 1]) <= w * w) return true;
  }
  return false;
}

/** Width from pen pressure (0..1). Mouse reports 0.5 -> nominal width. */
export function pressureWidth(base, pressure) {
  const p = Math.max(0.05, Math.min(1, pressure || 0.5));
  return base * (0.35 + 1.3 * p);
}

/** Drop points closer than minDist (in points) to the previous one. */
export function simplify(pts, pr, minDist = 0.3) {
  if (pts.length <= 4) return { pts, pr };
  const op = [pts[0], pts[1]], or = pr ? [pr[0]] : null;
  for (let i = 2; i < pts.length; i += 2) {
    const dx = pts[i] - op[op.length - 2], dy = pts[i + 1] - op[op.length - 1];
    const last = i === pts.length - 2;
    if (dx * dx + dy * dy >= minDist * minDist || last) {
      op.push(pts[i], pts[i + 1]);
      if (or) or.push(pr[i / 2]);
    }
  }
  return { pts: op, pr: or };
}
