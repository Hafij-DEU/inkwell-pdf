// Tiny, safe markdown -> HTML for AI answers. Everything is escaped first;
// only a fixed set of tags is produced. Page citations like [p. 3] or
// [pp. 4-6] become buttons with data-page.

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const CITE = /\[(?:p|pp|page|pages|s|sayfa)\.?\s*(\d+(?:\s*(?:[-–,]|and|&amp;)\s*\d+)*)\]/gi;

export function pageNumbers(spec) {
  const out = [];
  for (const part of spec.split(/\s*(?:,|and|&amp;)\s*/)) {
    const m = /^(\d+)\s*[-–]\s*(\d+)$/.exec(part.trim());
    if (m) {
      const a = +m[1], b = +m[2];
      if (b >= a && b - a < 50) for (let i = a; i <= b; i++) out.push(i);
      else out.push(a);
    } else if (/^\d+$/.test(part.trim())) out.push(+part.trim());
  }
  return out;
}

function inline(s) {
  // s is already escaped
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  s = s.replace(CITE, (_, spec) =>
    pageNumbers(spec).map((n) => `<button class="cite" data-page="${n}" title="Go to page ${n}">p.&nbsp;${n}</button>`).join(""));
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`);
  return s;
}

export function renderMarkdown(src) {
  const lines = esc(src.replace(/\r/g, "")).split("\n");
  const out = [];
  let i = 0, list = null, para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(" "))}</p>`); para = []; } };
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^```/.exec(line);
    if (fence) {
      flushPara(); closeList();
      const body = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code>${body.join("\n")}</code></pre>`);
      continue;
    }
    let m;
    if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) {
      flushPara(); closeList();
      const lv = Math.min(6, m[1].length + 2);
      out.push(`<h${lv}>${inline(m[2])}</h${lv}>`);
    } else if ((m = /^\s*[-*•]\s+(.*)$/.exec(line))) {
      flushPara();
      if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul"; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      flushPara();
      if (list !== "ol") { closeList(); out.push("<ol>"); list = "ol"; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if (/^\s*&gt;\s?/.test(line)) {
      flushPara(); closeList();
      out.push(`<blockquote>${inline(line.replace(/^\s*&gt;\s?/, ""))}</blockquote>`);
    } else if (!line.trim()) {
      flushPara(); closeList();
    } else {
      closeList();
      para.push(line.trim());
    }
    i++;
  }
  flushPara(); closeList();
  return out.join("");
}
