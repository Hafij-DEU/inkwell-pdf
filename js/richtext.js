// Rich text for comments: pasted HTML is cleaned to a small safe subset that keeps the
// formatting (bold, italic, lists, headings, tables, links, colours) and drops the rest.

const KEEP = new Set(["b", "strong", "i", "em", "u", "s", "strike", "del", "sub", "sup", "mark", "code", "pre", "kbd",
  "p", "div", "br", "span", "font", "blockquote", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "hr",
  "table", "thead", "tbody", "tr", "th", "td", "a"]);
const DROP = new Set(["script", "style", "head", "title", "meta", "link", "iframe", "object", "embed", "svg", "math",
  "img", "video", "audio", "canvas", "form", "input", "button", "select", "textarea", "template", "noscript"]);
const STYLES = ["font-family", "font-weight", "font-style", "text-decoration", "text-decoration-line", "color", "background-color", "text-align", "vertical-align"];
const BLOCK = new Set(["p", "div", "blockquote", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "table", "tr", "hr"]);

const escHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Plain text -> HTML that shows the same lines. */
export function textToHtml(t) {
  return escHtml(t).replace(/\r\n?/g, "\n").replace(/\n/g, "<br>");
}

function cleanStyle(src) {
  const out = [];
  for (const prop of STYLES) {
    const v = src.getPropertyValue(prop).trim();
    if (!v || /url\(|expression|var\(/i.test(v)) continue;
    // Pasted text is often black/white for its own background; keep real colours only.
    if ((prop === "color" || prop === "background-color") && /^(transparent|inherit|initial|rgba?\(0, 0, 0(, 0)?\)|#000(000)?|black|rgb\(255, 255, 255\)|#fff(fff)?|white)$/i.test(v)) continue;
    if (prop === "font-weight" && /^(normal|400)$/.test(v)) continue;
    if (prop === "font-style" && v === "normal") continue;
    if (prop.startsWith("text-decoration") && /^none/.test(v)) continue;
    if ((prop === "text-align" && /^(start|left)$/.test(v)) || (prop === "vertical-align" && v === "baseline")) continue;
    out.push(`${prop}: ${v}`);
  }
  return out.join("; ");
}

function cleanNode(node, doc) {
  if (node.nodeType === 3) return doc.createTextNode(node.nodeValue);
  if (node.nodeType !== 1) return null;
  const tag = node.localName;
  if (DROP.has(tag)) return null;
  const kids = () => {
    const f = doc.createDocumentFragment();
    for (const c of node.childNodes) { const k = cleanNode(c, doc); if (k) f.append(k); }
    return f;
  };
  if (!KEEP.has(tag)) return kids(); // unknown wrapper: keep its content
  const el = doc.createElement(tag === "font" ? "span" : tag);
  if (tag === "a") {
    const href = node.getAttribute("href") || "";
    if (/^(https?:|mailto:)/i.test(href)) { el.setAttribute("href", href); el.setAttribute("target", "_blank"); el.setAttribute("rel", "noopener noreferrer"); }
  }
  if (tag === "font" && node.getAttribute("color")) el.style.color = node.getAttribute("color");
  if ((tag === "td" || tag === "th") && +node.getAttribute("colspan") > 1) el.setAttribute("colspan", String(Math.min(20, +node.getAttribute("colspan"))));
  if (node.style?.length) { const s = cleanStyle(node.style); if (s) el.setAttribute("style", s); }
  el.append(kids());
  // Spans that carry nothing are noise.
  if (el.localName === "span" && !el.getAttribute("style")) { const f = doc.createDocumentFragment(); f.append(...el.childNodes); return f; }
  return el;
}

/** Untrusted HTML (clipboard, file) -> safe HTML with the formatting kept. */
export function sanitizeHtml(html) {
  const src = new DOMParser().parseFromString(String(html), "text/html");
  const out = document.implementation.createHTMLDocument("");
  const wrap = out.createElement("div");
  for (const c of src.body.childNodes) { const k = cleanNode(c, out); if (k) wrap.append(k); }
  // Word/Docs paste: drop leading/trailing empty paragraphs.
  while (wrap.firstChild && wrap.firstChild.nodeType === 1 && !wrap.firstChild.textContent.trim() && wrap.firstChild.localName !== "hr") wrap.firstChild.remove();
  while (wrap.lastChild && ((wrap.lastChild.nodeType === 3 && !wrap.lastChild.nodeValue.trim()) || (wrap.lastChild.nodeType === 1 && wrap.lastChild.localName !== "hr" && !wrap.lastChild.textContent.trim()))) wrap.lastChild.remove();
  return wrap.innerHTML;
}

/** The text of rich HTML with line breaks and list bullets, for PDF Contents and screen readers. */
export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(String(html), "text/html");
  let out = "";
  const nl = () => { if (out && !out.endsWith("\n")) out += "\n"; };
  const walk = (n) => {
    if (n.nodeType === 3) { out += n.nodeValue.replace(/\s+/g, " "); return; }
    if (n.nodeType !== 1) return;
    const tag = n.localName;
    if (tag === "br") { out += "\n"; return; }
    if (tag === "pre") { nl(); out += n.textContent; nl(); return; }
    if (BLOCK.has(tag)) nl();
    if (tag === "li") {
      const ol = n.parentElement?.localName === "ol";
      out += ol ? `${[...n.parentElement.children].indexOf(n) + 1}. ` : "• ";
    }
    if (tag === "td" || tag === "th") { if (n.previousElementSibling) out += "\t"; }
    for (const c of n.childNodes) walk(c);
    if (BLOCK.has(tag)) nl();
  };
  for (const c of doc.body.childNodes) walk(c);
  return out.split("\n").map((l) => l.replace(/^ +| +$/g, "")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** HTML of a comment item (older notes only have plain text). */
export const noteHtml = (it) => (it.html ? it.html : textToHtml(it.text || ""));
