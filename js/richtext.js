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

// ---- math pasted from AI chats
// Gemini, ChatGPT and others copy formulas as LaTeX between $ signs ("$5\text{ kcal mol}^{-1}$").
// Pasted into a comment or text box that shows as code, so it becomes plain readable text:
// "5 kcal mol⁻¹". Only $…$ that looks like math is touched ("costs $5 and $10" stays).
const TEX_SYMBOLS = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ",
  iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", upsilon: "υ",
  phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω", Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
  Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω", times: "×", cdot: "·", pm: "±", mp: "∓", div: "÷", approx: "≈", sim: "∼",
  simeq: "≃", propto: "∝", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", ll: "≪", gg: "≫", equiv: "≡",
  to: "→", rightarrow: "→", leftarrow: "←", Rightarrow: "⇒", Leftarrow: "⇐", leftrightarrow: "↔", Leftrightarrow: "⇔",
  uparrow: "↑", downarrow: "↓", infty: "∞", circ: "°", degree: "°", partial: "∂", nabla: "∇", sum: "∑", prod: "∏", int: "∫",
  in: "∈", notin: "∉", subset: "⊂", cup: "∪", cap: "∩", forall: "∀", exists: "∃", neg: "¬", land: "∧", lor: "∨",
  ldots: "…", cdots: "⋯", dots: "…", langle: "⟨", rangle: "⟩", mid: "|", vert: "|", lvert: "|", rvert: "|", AA: "Å",
  ell: "ℓ", hbar: "ħ", star: "⋆", bullet: "•", prime: "′", percent: "%", "%": "%", "$": "$", "&": "&", "#": "#", "_": "_",
  "{": "{", "}": "}", ",": " ", ";": " ", ":": " ", "!": "", " ": " ", quad: " ", qquad: "  ", left: "", right: "",
  displaystyle: "", textstyle: "", big: "", Big: "", bigg: "", Bigg: "", log: "log", ln: "ln", exp: "exp", sin: "sin", cos: "cos",
  tan: "tan", max: "max", min: "min", lim: "lim",
};
const SUP = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "+": "⁺", "-": "⁻", "−": "⁻",
  "=": "⁼", "(": "⁽", ")": "⁾", n: "ⁿ", i: "ⁱ", a: "ᵃ", b: "ᵇ", c: "ᶜ", d: "ᵈ", e: "ᵉ", f: "ᶠ", g: "ᵍ", h: "ʰ", j: "ʲ", k: "ᵏ",
  l: "ˡ", m: "ᵐ", o: "ᵒ", p: "ᵖ", r: "ʳ", s: "ˢ", t: "ᵗ", u: "ᵘ", v: "ᵛ", w: "ʷ", x: "ˣ", y: "ʸ", z: "ᶻ", "°": "°", "′": "′", " ": " " };
const SUB = { "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉", "+": "₊", "-": "₋", "−": "₋",
  "=": "₌", "(": "₍", ")": "₎", a: "ₐ", e: "ₑ", h: "ₕ", i: "ᵢ", j: "ⱼ", k: "ₖ", l: "ₗ", m: "ₘ", n: "ₙ", o: "ₒ", p: "ₚ", r: "ᵣ",
  s: "ₛ", t: "ₜ", u: "ᵤ", v: "ᵥ", x: "ₓ", " ": " " };

/** Text in a {group} at i (i at "{"), or the next single character/command; returns [text, next index]. */
function texArg(s, i) {
  while (s[i] === " ") i++;
  if (s[i] === "{") {
    let depth = 0, j = i;
    for (; j < s.length; j++) {
      if (s[j] === "\\") { j++; continue; }
      if (s[j] === "{") depth++;
      else if (s[j] === "}" && --depth === 0) break;
    }
    return [s.slice(i + 1, j), j + 1];
  }
  if (s[i] === "\\") { const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i)); return [m ? m[0] : "", i + (m ? m[0].length : 1)]; }
  return [s[i] ?? "", i + 1];
}
const script = (t, map, mark) => ([...t].every((c) => map[c]) ? [...t].map((c) => map[c]).join("") : t.length === 1 ? mark + t : `${mark}(${t})`);

/** A LaTeX formula as readable plain text. */
export function texToText(src) {
  let s = String(src), out = "";
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === "\\") {
      const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i));
      const name = m ? m[1] : "";
      i += m ? m[0].length : 1;
      if (/^[A-Za-z]+$/.test(name)) while (s[i] === " ") i++; // TeX drops the space after a command word
      if (/^(text|textrm|textit|textbf|mathrm|mathit|mathbf|mathsf|mathtt|operatorname|mathbb|mathcal|boldsymbol|bm|emph|mbox|hbox)$/.test(name)) {
        const [a, n] = texArg(s, i); out += texToText(a); i = n;
      } else if (/^[dt]?frac$/.test(name)) {
        const [a, n1] = texArg(s, i), [b, n2] = texArg(s, n1); i = n2;
        const wrap = (t) => (/^[\w.′]+$/u.test(t) ? t : `(${t})`);
        out += `${wrap(texToText(a))}/${wrap(texToText(b))}`;
      } else if (name === "sqrt") {
        const [a, n] = texArg(s, i); i = n;
        const t = texToText(a); out += /^[\w.]+$/u.test(t) ? `√${t}` : `√(${t})`;
      } else if (/^(hat|bar|vec|tilde|dot|overline|underline)$/.test(name)) {
        const [a, n] = texArg(s, i); i = n;
        out += texToText(a) + ({ hat: "̂", bar: "̄", vec: "⃗", tilde: "̃", dot: "̇", overline: "̅" }[name] || "");
      } else if (name in TEX_SYMBOLS) out += TEX_SYMBOLS[name];
      else out += name;
    } else if (c === "^" || c === "_") {
      const [a, n] = texArg(s, i + 1); i = n;
      out += script(texToText(a), c === "^" ? SUP : SUB, c);
    } else if (c === "{" || c === "}") i++;
    else if (c === "~") { out += " "; i++; }
    else { out += c === "-" ? "−" : c; i++; }
  }
  return out.replace(/ {2,}/g, " ");
}

const MATH = /\$\$([\s\S]+?)\$\$|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|(?<![\\\w$])\$(?=\S)([^$\n]{1,300}?)(?<=\S)\$(?![\w$])/g;
/** Plain text with its $…$ formulas turned into readable text. */
export function untex(text) {
  return String(text).replace(MATH, (all, d, p, b, inl) => {
    const f = d ?? p ?? b ?? inl;
    // A lone $…$ must look like math: a TeX command, ^ or _, or only a number/letters (Gemini wraps 4.9 as $4.9$).
    if (inl != null && !/[\\^_{}]/.test(f) && !/^[-+]?[\d.,]+%?$|^[A-Za-z]$/.test(f.trim())) return all;
    return texToText(f.trim());
  });
}
/** The same for pasted HTML: every text piece. */
export function untexHtml(html) {
  const doc = new DOMParser().parseFromString(String(html), "text/html");
  const walk = (n) => { for (const c of [...n.childNodes]) { if (c.nodeType === 3) { if (c.nodeValue.includes("$") || c.nodeValue.includes("\\")) c.nodeValue = untex(c.nodeValue); } else walk(c); } };
  walk(doc.body);
  return doc.body.innerHTML;
}
