// OpenRouter (OpenAI-compatible) client + document context building.

import { D } from "./desktop.js";

export const DEFAULTS = {
  baseUrl: "https://openrouter.ai/api/v1",
  model: "google/gemini-2.5-flash",
  budgetChars: 150000,
};

export function isLoopbackHost(hostname) {
  if (typeof hostname !== "string" || !hostname) return false;
  const h = hostname.toLowerCase();
  if (h === "localhost" || h === "::1" || h === "[::1]") return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!ipv4) return false;
  const parts = ipv4.slice(1).map(Number);
  return parts.every((n) => n >= 0 && n <= 255) && parts[0] === 127;
}

/** Require https:// for remote endpoints; permit http:// only for validated loopback hosts (e.g. Ollama). */
export function validateBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) throw new Error("API base URL is required.");
  let u;
  try { u = new URL(rawUrl.trim()); } catch { throw new Error("Invalid API base URL."); }
  if (u.username || u.password) throw new Error("API base URL must not include embedded credentials.");
  if (u.protocol === "https:") {
    if (!u.hostname) throw new Error("Invalid API base URL.");
    return u.href.replace(/\/+$/, "");
  }
  if (u.protocol === "http:") {
    if (!isLoopbackHost(u.hostname)) {
      throw new Error("Remote API endpoints must use https:// (http:// is allowed only for localhost / 127.0.0.1 / [::1]).");
    }
    return u.href.replace(/\/+$/, "");
  }
  throw new Error("API base URL must use https:// (or http:// on localhost).");
}

const STOP = new Set(("a an and are as at be by for from has have in is it its of on or that the this to was were will with " +
  "what which who how why when where does do did can could should would about into than then there their they them " +
  "ve ile bir bu da de için ne nasıl").split(" "));

export function tokenize(s) {
  return (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((t) => t.length > 1 && !STOP.has(t));
}

/** Split page texts into ~size-char chunks that remember their page (1-based). */
export function chunkPages(pageTexts, size = 1200) {
  const chunks = [];
  pageTexts.forEach((text, i) => {
    const t = (text || "").trim();
    if (!t) return;
    for (let s = 0; s < t.length; s += size) {
      let e = Math.min(t.length, s + size);
      if (e < t.length) {
        const sp = t.lastIndexOf(" ", e);
        if (sp > s + size * 0.6) e = sp;
      }
      chunks.push({ page: i + 1, text: t.slice(s, e) });
      s = e - size; // continue right after e
      if (e >= t.length) break;
    }
  });
  return chunks;
}

/** BM25 ranking of chunks against a query. Returns chunks sorted by score (score > 0 only). */
export function rankChunks(chunks, query, k1 = 1.4, b = 0.75) {
  const q = [...new Set(tokenize(query))];
  if (!q.length || !chunks.length) return [];
  const docs = chunks.map((c) => tokenize(c.text));
  const avg = docs.reduce((a, d) => a + d.length, 0) / docs.length || 1;
  const df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) || 0) + 1);
  const N = docs.length;
  const scored = docs.map((d, i) => {
    const tf = new Map();
    for (const t of d) tf.set(t, (tf.get(t) || 0) + 1);
    let s = 0;
    for (const t of q) {
      const f = tf.get(t);
      if (!f) continue;
      const n = df.get(t) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avg));
    }
    return { ...chunks[i], score: s };
  });
  return scored.filter((c) => c.score > 0).sort((a, b2) => b2.score - a.score);
}

/**
 * Build the document context string.
 * Whole document if it fits the budget; otherwise the current page plus the
 * best matching chunks, grouped back by page order.
 */
export function buildContext(pageTexts, query, currentPage, budget = DEFAULTS.budgetChars) {
  const total = pageTexts.reduce((a, t) => a + (t ? t.length + 16 : 0), 0);
  if (total <= budget) {
    return {
      mode: "full",
      text: pageTexts.map((t, i) => (t && t.trim() ? `[Page ${i + 1}]\n${t.trim()}` : "")).filter(Boolean).join("\n\n"),
      pages: pageTexts.length,
    };
  }
  const picked = new Map(); // page -> [texts]
  let used = 0;
  const add = (page, text) => {
    if (used + text.length > budget) return false;
    if (!picked.has(page)) picked.set(page, []);
    picked.get(page).push(text);
    used += text.length + 16;
    return true;
  };
  const cur = pageTexts[currentPage - 1];
  if (cur && cur.trim()) add(currentPage, cur.trim().slice(0, Math.floor(budget / 4)));
  for (const c of rankChunks(chunkPages(pageTexts), query)) {
    if (c.page === currentPage) continue;
    if (!add(c.page, c.text)) break;
  }
  const text = [...picked.keys()].sort((a, b) => a - b)
    .map((p) => `[Page ${p}]\n${picked.get(p).join("\n…\n")}`).join("\n\n");
  return { mode: "excerpts", text, pages: picked.size };
}

export function systemPrompt(docName, pageCount, ctx, extra = "", webUrl = "") {
  if (webUrl) return [
    `You are the AI assistant inside "Inkwell PDF". The user is looking at the web page "${docName}" (${webUrl}).`,
    ctx.mode === "full"
      ? "The full visible text of the page follows."
      : "Only the most relevant excerpts of the page follow (it is too long to send in full).",
    "Rules:",
    "- Answer from the page when the question is about it. Do not cite page numbers; quote a few words when it helps.",
    "- If the page does not contain the answer, say so plainly, then you may answer from general knowledge and mark that part as general knowledge.",
    "- Reply in the language the user writes in. Use short paragraphs, lists and **bold** where they help.",
    extra,
    "",
    "=== WEB PAGE ===",
    ctx.text || "(The page has no text.)",
    "=== END WEB PAGE ===",
  ].join("\n");
  return [
    `You are the AI assistant inside "Inkwell PDF", a PDF reader. The user has "${docName}" open (${pageCount} pages).`,
    ctx.mode === "full"
      ? "The full text of the document follows, split by [Page N] markers."
      : "Only the most relevant excerpts of the document follow (it is too long to send in full), split by [Page N] markers.",
    "Rules:",
    "- Answer from the document when the question is about it. Cite the page after each claim as [p. N] (e.g. [p. 4] or [pp. 4-6]). Only cite pages you were given.",
    "- If the document does not contain the answer, say so plainly, then you may answer from general knowledge and mark that part as general knowledge.",
    "- Reply in the language the user writes in. Use short paragraphs, lists and **bold** where they help.",
    extra,
    "",
    "=== DOCUMENT ===",
    ctx.text || "(The document has no extractable text. It may be scanned; an image of the current page may be attached.)",
    "=== END DOCUMENT ===",
  ].filter((l) => l !== undefined).join("\n");
}

export const SEARCH_INSTRUCTION =
  'Find the places in the document that match the user\'s search. Reply with JSON only, no prose: ' +
  '{"results":[{"page":<number>,"quote":"<exact words copied from that page, 3-12 words>","why":"<one short sentence>"}]}. ' +
  "Best match first, at most 8 results. Use an empty list if nothing matches.";

/** Pull the first JSON object out of a model reply. */
export function parseSearchJson(text) {
  const t = text.replace(/```(?:json)?/gi, "");
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model did not return search results.");
  const obj = JSON.parse(t.slice(start, end + 1));
  const list = Array.isArray(obj) ? obj : obj.results;
  if (!Array.isArray(list)) throw new Error("The model did not return search results.");
  return list
    .map((r) => ({ page: parseInt(r.page, 10), quote: String(r.quote || "").trim(), why: String(r.why || "").trim() }))
    .filter((r) => Number.isFinite(r.page) && r.page > 0);
}

/** Parse an SSE text buffer. Returns { events: [json...], rest, done }. */
export function parseSse(buffer) {
  const events = [];
  let done = false;
  const parts = buffer.split("\n");
  const rest = parts.pop();
  for (const raw of parts) {
    const line = raw.trim();
    if (!line.startsWith("data:")) continue; // comments like ": OPENROUTER PROCESSING"
    const data = line.slice(5).trim();
    if (data === "[DONE]") { done = true; continue; }
    try { events.push(JSON.parse(data)); } catch { /* partial or junk line */ }
  }
  return { events, rest, done };
}

async function errorMessage(res) {
  let msg = `HTTP ${res.status}`;
  try {
    const j = await res.json();
    msg = j?.error?.message || j?.message || msg;
    if (j?.error?.metadata?.raw) msg += ` — ${String(j.error.metadata.raw).slice(0, 200)}`;
  } catch { /* not json */ }
  if (res.status === 401) msg += " (check the API key in AI settings)";
  if (res.status === 402) msg += " (out of OpenRouter credit — pick a :free model or add credit)";
  if (res.status === 429) msg += " (rate limited — wait a bit or pick another model)";
  return msg;
}

/**
 * Stream a chat completion. onDelta(textSoFar) is called as tokens arrive.
 * Returns the full text.
 */
export async function streamChat({ baseUrl, apiKey, model, messages, signal, onDelta, temperature = 0.3 }) {
  const cleanBase = validateBaseUrl(baseUrl);
  let buf = "", text = "", reasoning = false;
  const consume = (chunk) => {
    buf += chunk;
    const r = parseSse(buf);
    buf = r.rest;
    for (const ev of r.events) {
      if (ev.error) throw new Error(ev.error.message || "The model returned an error");
      const d = ev.choices?.[0]?.delta;
      if (d?.content) { text += d.content; onDelta?.(text); }
      else if (d?.reasoning && !text && !reasoning) { reasoning = true; onDelta?.(""); }
    }
    return r.done;
  };
  if (D?.ai) {
    await D.ai.streamChatRaw({
      baseUrl: cleanBase, model, messages, temperature, signal,
      onChunk: (chunk) => { consume(chunk); },
    });
    return text;
  }
  const url = cleanBase + "/chat/completions";
  const headers = { "Content-Type": "application/json", "X-Title": "Inkwell PDF" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetch(url, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({ model, messages, stream: true, temperature }),
  });
  if (!res.ok) throw new Error(await errorMessage(res));
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (consume(dec.decode(value, { stream: true }))) break;
  }
  return text;
}

/** List models from {baseUrl}/models. Works without a key on OpenRouter. */
export async function listModels(baseUrl, apiKey) {
  const cleanBase = validateBaseUrl(baseUrl);
  if (D?.ai) return D.ai.listModels(cleanBase, apiKey || "");
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const res = await fetch(cleanBase + "/models", { headers });
  if (!res.ok) throw new Error(await errorMessage(res));
  const j = await res.json();
  return (j.data || []).map((m) => ({
    id: m.id,
    name: m.name || m.id,
    free: /:free$/.test(m.id) || (m.pricing && +m.pricing.prompt === 0 && +m.pricing.completion === 0),
    vision: (m.architecture?.input_modalities || []).includes("image") || /vision|gemini|gpt-4o|claude/i.test(m.id),
    context: m.context_length || 0,
  })).sort((a, b) => a.id.localeCompare(b.id));
}
