// Read aloud, like Edge's: reads the PDF sentence by sentence from the selection or the top
// of the visible page, highlights the sentence and the word being read, and scrolls along.
// Voices: Piper (offline neural voices, desktop app, downloaded on request) and the
// system/browser voices (speechSynthesis; in the desktop app through speech-dispatcher).

const SENT_MAX = 220; // longer sentences are read in parts, so playback starts quickly
const AHEAD = 3;      // sentences Piper prepares ahead of the one being read

/** Text of one page's text layer, with a map from text offsets back to the DOM text nodes. */
function pageMap(div) {
  let text = "";
  const segs = [];
  let prev = null, prevFont = "";
  const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 1) {
      // pdf.js ends each line with <br>. A word split by a hyphen at the line end is joined.
      if (n.tagName === "BR") text += /\p{L}-$/u.test(text) ? "\u200b" : /\s$/.test(text) || !text ? "" : " ";
      continue;
    }
    if (!n.data || n.parentElement?.closest(".endOfContent")) continue;
    // A new line after a gap, or in another font size (headings, titles), starts a new sentence:
    // headings have no full stop, and would run on into the next paragraph.
    const r = n.parentElement.getBoundingClientRect();
    const font = n.parentElement.style.fontFamily;
    if (prev && r.height && r.top > prev.top + prev.height * 0.6) {
      if (Math.abs(r.height - prev.height) > 0.25 * prev.height || r.top - prev.bottom > 0.65 * Math.max(r.height, prev.height) ||
          (font !== prevFont && !/[,;-]$/.test(text.trimEnd()))) text = text.replace(/ $/, "") + "\n";
      else if (!/[\s\u200b]$/.test(text)) text += " "; // a new line without pdf.js's <br>
    }
    if (r.height) { prev = r; prevFont = font; }
    segs.push({ node: n, start: text.length, len: n.data.length });
    text += n.data;
  }
  return { div, text, segs };
}

/** DOM range for text offsets [a, b) of a page map (null if they map to nothing). */
function rangeOf(map, a, b) {
  const { segs } = map;
  let i = segs.findIndex((s) => s.start + s.len > a);
  if (i < 0) return null;
  let j = i;
  while (j + 1 < segs.length && segs[j + 1].start < b) j++;
  const r = document.createRange();
  try {
    r.setStart(segs[i].node, Math.max(0, a - segs[i].start));
    r.setEnd(segs[j].node, Math.min(segs[j].len, Math.max(0, b - segs[j].start)));
  } catch { return null; }
  return r;
}

const segmenter = (g) => { try { return new Intl.Segmenter(undefined, { granularity: g }); } catch { return null; } };
const SENT = segmenter("sentence");
const WORD = segmenter("word");

/** Sentences of a page: [{a, b, say, words: [{a, b, w}]}], offsets into map.text. */
function sentences(text) {
  const out = [];
  const add = (a, b) => {
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    const s = text.slice(a, b);
    if (!/[\p{L}\p{N}]/u.test(s)) return;
    // What is spoken: hyphenated line breaks joined, whitespace collapsed (same length kept for offsets).
    const say = s.replace(/-\u200b(?=\p{Ll})/gu, "\u200b\u200b").replace(/\s/g, " ");
    const words = [];
    if (WORD) for (const w of WORD.segment(s)) if (w.isWordLike) words.push({ a: a + w.index, b: a + w.index + w.segment.length });
    out.push({ a, b, say, words });
  };
  const parts = SENT ? [...SENT.segment(text)].map((x) => [x.index, x.index + x.segment.length]) : [[0, text.length]];
  for (let [a, b] of parts) {
    while (b - a > SENT_MAX) {
      const chunk = text.slice(a, a + SENT_MAX);
      let cut = Math.max(chunk.lastIndexOf(", "), chunk.lastIndexOf("; "), chunk.lastIndexOf(": "));
      if (cut < SENT_MAX / 3) cut = chunk.lastIndexOf(" ");
      if (cut < SENT_MAX / 3) cut = SENT_MAX - 1;
      add(a, a + cut + 1);
      a += cut + 1;
    }
    add(a, b);
  }
  return out;
}

/** Where each word falls in time when only the sentence length is known: by characters. */
function wordAtFraction(s, f) {
  if (!s.words.length) return null;
  const pos = s.a + f * (s.b - s.a);
  let w = s.words[0];
  for (const x of s.words) { if (x.a <= pos) w = x; else break; }
  return w;
}

export function initReadAloud(ctx) {
  const { S, $, renderPage, viewer, toast, getSetting, setSetting, D } = ctx;
  const piper = D?.piper || null;
  const androidTts = D?.tts || null;
  // The desktop app reads with Piper only: the system voices there are espeak-ng, too robotic.
  // The Android app uses native Android TextToSpeech; the browser extension uses speechSynthesis.
  const sys = D?.electron || androidTts ? null : globalThis.speechSynthesis || null;
  const bar = $("#readbar");
  const btn = $("#btn-read");
  const voiceSel = $("#ra-voice");
  const rateIn = $("#ra-rate");
  const rateOut = $("#ra-rate-val");
  const playBtn = $("#ra-play");
  const hasHL = typeof Highlight === "function" && globalThis.CSS?.highlights;

  if (!piper && !sys && !androidTts) {
    btn.hidden = true;
    $("#sel-read")?.remove();
    $("#set-read-piper")?.setAttribute("hidden", "");
    return { start() {}, stop() {}, toggle() {}, fillSettings() {}, get on() { return false; } };
  }

  const R = {
    on: false, paused: false, gen: 0,
    page: 0, map: null, sents: [], idx: 0, pdf: null,
    voice: "", rate: 1, piperVoices: [], sysVoices: [], andVoices: [],
  };

  // ---------------------------------------------------------------- highlight + scroll
  function mark(name, range) {
    if (!hasHL) return;
    if (range) CSS.highlights.set(name, new Highlight(range)); else CSS.highlights.delete(name);
  }
  let lastWord = null;
  function markWord(w) {
    if (w === lastWord) return;
    lastWord = w;
    mark("ra-word", w && R.map ? rangeOf(R.map, w.a, w.b) : null);
  }
  function clearMarks() { lastWord = null; mark("ra-sent", null); mark("ra-word", null); }

  function showSentence(s) {
    const r = rangeOf(R.map, s.a, s.b);
    mark("ra-sent", r);
    markWord(null);
    if (!r) return;
    const box = r.getBoundingClientRect();
    const v = viewer.getBoundingClientRect();
    if (box.height && (box.top < v.top + 40 || box.bottom > v.bottom - 40)) {
      viewer.scrollBy({ top: box.top - v.top - v.height / 3, behavior: "smooth" });
    }
  }

  // ---------------------------------------------------------------- pages
  async function textDiv(i) {
    const st = S.pages[i];
    if (!st) return null;
    if (st.textDiv && st.rendered === S.scale) return st.textDiv;
    await new Promise((res) => {
      const prev = st.onRendered;
      st.onRendered = () => { prev?.(); res(); };
      renderPage(i);
      setTimeout(res, 10000);
    });
    return st.textDiv;
  }

  /** Load page i; true if it has something to read. */
  async function loadPage(i) {
    const div = await textDiv(i);
    R.page = i;
    const pre = R.peek?.i === i && R.peek.map.div === div && div?.isConnected ? R.peek : null;
    R.map = pre ? pre.map : div ? pageMap(div) : null;
    R.sents = pre ? pre.sents : R.map ? sentences(R.map.text) : [];
    return R.sents.length > 0;
  }

  /** Read the next page's sentences early, so Piper can prepare them before the page turns. */
  async function peekPage(i) {
    if (R.peek?.i === i || R.peeking === i || !S.pages[i]) return;
    R.peeking = i;
    try {
      const div = await textDiv(i);
      if (div && R.on) { const map = pageMap(div); R.peek = { i, map, sents: sentences(map.text) }; }
    } finally { R.peeking = -1; }
  }

  /** The sentences after the current one, into the next page when it was read early. */
  function upcoming(n) {
    const out = R.sents.slice(R.idx + 1, R.idx + 1 + n);
    if (out.length < n && R.peek?.i === R.page + 1) out.push(...R.peek.sents.slice(0, n - out.length));
    return out;
  }

  /** The page's text layer was rebuilt (zoom, memory): map the same offsets onto the new one. */
  async function refreshMap() {
    const st = S.pages[R.page];
    if (st?.textDiv && st.textDiv === R.map?.div && st.textDiv.isConnected) return;
    const div = await textDiv(R.page);
    if (div) R.map = pageMap(div);
  }

  // ---------------------------------------------------------------- engines
  let audio = null; // { ctx, src }
  const cache = new Map();
  const piperKey = (s) => `${R.voice}|${R.rate}|${s.say}`;
  function piperFetch(s) {
    const k = piperKey(s);
    if (!cache.has(k)) {
      const id = R.voice.slice(6);
      const p = piper.speak(id, s.say.replace(/\u200b/g, ""), R.rate);
      // A failed one (Piper restarted for another voice or speed) is asked again next time.
      p.catch(() => { if (cache.get(k) === p) cache.delete(k); });
      cache.set(k, p);
      while (cache.size > 16) cache.delete(cache.keys().next().value);
    }
    return cache.get(k);
  }
  async function sayPiper(s, gen) {
    // Queue this sentence first, then the next few: Piper makes them one after another, so
    // short sentences (headings) give it time to get ahead of long ones.
    const now = piperFetch(s);
    for (const x of upcoming(AHEAD)) piperFetch(x).catch(() => {});
    if (R.idx >= R.sents.length - AHEAD) peekPage(R.page + 1).catch(() => {});
    const wav = await now;
    if (gen !== R.gen || !wav) return;
    if (!audio) audio = { ctx: new AudioContext(), src: null };
    const buf = await audio.ctx.decodeAudioData(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength));
    if (gen !== R.gen) return;
    await audio.ctx.resume();
    await new Promise((res) => {
      const src = audio.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(audio.ctx.destination);
      const t0 = audio.ctx.currentTime;
      const tick = () => {
        if (audio?.src !== src) return;
        const f = Math.min(1, (audio.ctx.currentTime - t0) / Math.max(0.1, buf.duration - 0.1));
        markWord(wordAtFraction(s, f));
        requestAnimationFrame(tick);
      };
      src.onended = () => { if (audio?.src === src) audio.src = null; res(); };
      audio.src = src;
      src.start();
      requestAnimationFrame(tick);
    });
  }

  function saySys(s, gen) {
    return new Promise((res, rej) => {
      // Spoken text without the joining marks; idx maps its offsets back to the sentence's.
      const idx = [];
      let said = "";
      for (let k = 0; k < s.say.length; k++) if (s.say[k] !== "\u200b") { idx.push(k); said += s.say[k]; }
      const u = new SpeechSynthesisUtterance(said);
      const v = R.sysVoices.find((x) => x.voiceURI === R.voice.slice(4));
      if (v) { u.voice = v; u.lang = v.lang; }
      u.rate = R.rate;
      let bounded = false;
      // System voices give each word's place in the sentence when they can; else time-based.
      const t0 = performance.now();
      const est = Math.max(0.6, s.say.length / (14 * R.rate));
      const tick = () => {
        if (gen !== R.gen || done) return;
        if (!bounded) markWord(wordAtFraction(s, Math.min(1, (performance.now() - t0) / 1000 / est)));
        requestAnimationFrame(tick);
      };
      let done = false;
      u.onboundary = (e) => {
        if (e.name !== "word" || gen !== R.gen) return;
        bounded = true;
        const at = s.a + (idx[e.charIndex] ?? s.say.length);
        markWord(s.words.find((w) => w.a <= at && at < w.b) || null);
      };
      u.onstart = () => requestAnimationFrame(tick);
      u.onend = () => { done = true; res(); };
      u.onerror = (e) => { done = true; if (e.error === "interrupted" || e.error === "canceled") res(); else rej(new Error(e.error || "speech failed")); };
      sys.speak(u);
    });
  }

  async function sayAndroid(s, gen) {
    const idx = [];
    let said = "";
    for (let k = 0; k < s.say.length; k++) if (s.say[k] !== "\u200b") { idx.push(k); said += s.say[k]; }
    let bounded = false, done = false;
    const t0 = performance.now();
    const est = Math.max(0.6, s.say.length / (14 * R.rate));
    const tick = () => {
      if (gen !== R.gen || done) return;
      if (!bounded) markWord(wordAtFraction(s, Math.min(1, (performance.now() - t0) / 1000 / est)));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    try {
      await androidTts.speak(said, R.voice.slice(4), R.rate, (start) => {
        if (gen !== R.gen) return;
        bounded = true;
        const at = s.a + (idx[start] ?? s.say.length);
        markWord(s.words.find((w) => w.a <= at && at < w.b) || null);
      });
    } finally {
      done = true;
    }
  }

  function hush() {
    if (audio?.src) { const src = audio.src; audio.src = null; try { src.stop(); } catch {} }
    if (sys?.speaking || sys?.pending) sys.cancel();
    androidTts?.stop();
  }

  // ---------------------------------------------------------------- reading loop
  async function run(gen) {
    let read = 0;
    for (;;) {
      if (gen !== R.gen) return;
      if (S.pdf !== R.pdf) { stop(); return; }
      const s = R.sents[R.idx];
      if (!s) {
        let i = R.page + 1;
        while (i < S.pages.length && !(await loadPage(i))) { if (gen !== R.gen) return; i++; }
        if (gen !== R.gen) return;
        if (i >= S.pages.length) { if (!read) toast("Nothing more to read on these pages."); stop(); return; }
        R.idx = 0;
        continue;
      }
      await refreshMap();
      if (gen !== R.gen) return;
      showSentence(s);
      try {
        await (R.voice.startsWith("piper:") ? sayPiper(s, gen) : R.voice.startsWith("and:") ? sayAndroid(s, gen) : saySys(s, gen));
      } catch (e) {
        if (gen !== R.gen) return;
        toast("Read aloud stopped: " + (e.message || e), 6000);
        stop();
        return;
      }
      if (gen !== R.gen) return;
      read++;
      R.idx++;
    }
  }

  function setUi() {
    bar.hidden = !R.on;
    btn.classList.toggle("active", R.on);
    playBtn.classList.toggle("paused", R.paused);
    playBtn.title = R.paused ? "Play (Space)" : "Pause (Space)";
    playBtn.setAttribute("aria-label", R.paused ? "Play" : "Pause");
    place();
  }
  function place() {
    if (bar.hidden) return;
    const v = viewer.getBoundingClientRect();
    bar.style.left = `${v.left + v.width / 2}px`;
    bar.style.top = `${v.top + 10}px`;
  }
  addEventListener("resize", place);
  new ResizeObserver(place).observe(viewer);

  /** Where to start: the selection, else the first sentence visible on the current page. */
  async function startPoint(fromSel) {
    const sel = getSelection();
    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    const layer = range?.startContainer?.parentElement?.closest?.(".textLayer");
    if (fromSel !== false && range && !range.collapsed && layer) {
      const i = S.pages.findIndex((p) => p.textDiv === layer);
      if (i >= 0 && (await loadPage(i))) {
        // The first text node in the selection (its start can be an element, e.g. a whole span).
        const seg = R.map.segs.find((x) => range.intersectsNode(x.node));
        const at = seg ? seg.start + (seg.node === range.startContainer ? range.startOffset : 0) : 0;
        const k = R.sents.findIndex((x) => x.b > at);
        R.idx = Math.max(0, k);
        sel.removeAllRanges();
        return true;
      }
    }
    const top = viewer.getBoundingClientRect().top;
    for (let i = S.cur; i < S.pages.length; i++) {
      if (!(await loadPage(i))) continue;
      R.idx = 0;
      if (i === S.cur) {
        const k = R.sents.findIndex((x) => { const r = rangeOf(R.map, x.a, x.b)?.getBoundingClientRect(); return r && r.bottom > top + 4; });
        R.idx = Math.max(0, k);
      }
      return true;
    }
    return false;
  }

  async function start(fromSel) {
    if (!S.pdf) return;
    stopNow();
    await loadVoices();
    if (!R.voice) {
      toast(piper ? "Download a voice first (once): pick one here and click Download." : "No voice to read with.", 7000);
      if (piper) ctx.openSettings?.("read");
      return;
    }
    R.pdf = S.pdf;
    R.peek = null; R.peeking = -1;
    if (!(await startPoint(fromSel))) { toast("This PDF has no text to read (scanned pages need OCR first).", 6000); return; }
    R.on = true; R.paused = false;
    setUi();
    run(++R.gen);
  }

  function stopNow() { R.gen++; hush(); clearMarks(); }
  function stop() {
    stopNow();
    R.on = false; R.paused = false;
    cache.clear();
    piper?.stop();
    setUi();
  }

  function pause() {
    if (!R.on || R.paused) return;
    R.paused = true;
    if (audio?.src) audio.ctx.suspend(); // Piper picks up mid-sentence
    else { R.gen++; hush(); }
    setUi();
  }
  function resume() {
    if (!R.on || !R.paused) return;
    R.paused = false;
    setUi();
    if (audio?.src) { audio.ctx.resume(); return; }
    run(++R.gen);
  }
  function skip(d) {
    if (!R.on) return;
    stopNow();
    R.paused = false;
    (async () => {
      const gen = R.gen;
      if (d < 0 && R.idx === 0 && R.page > 0) {
        let i = R.page - 1;
        while (i >= 0 && !(await loadPage(i))) i--;
        if (gen !== R.gen) return;
        if (i < 0) await loadPage(0); else R.idx = R.sents.length - 1;
      } else R.idx = Math.max(0, R.idx + d);
      setUi();
      run(++R.gen);
    })();
  }

  // ---------------------------------------------------------------- voices
  const lang = (navigator.language || "en").toLowerCase();
  async function loadVoices() {
    if (piper) {
      try { const st = await piper.status(); R.piperVoices = st.program ? st.installed.filter((v) => !v.broken) : []; } catch { R.piperVoices = []; }
    }
    if (androidTts) {
      try { R.andVoices = (await androidTts.voices()) || []; } catch { R.andVoices = []; }
    }
    if (sys) {
      let v = sys.getVoices();
      if (!v.length) {
        await new Promise((res) => { sys.addEventListener("voiceschanged", res, { once: true }); setTimeout(res, 1500); });
        v = sys.getVoices();
      }
      // espeak-ng lists each language again with ~100 "+Name" variants (14 000 voices): keep the plain ones.
      R.sysVoices = v.filter((x) => !x.name.includes("+"));
    }
    const ids = [
      ...R.piperVoices.map((v) => "piper:" + v.id),
      ...R.andVoices.map((v) => "and:" + v.id),
      ...R.sysVoices.map((v) => "sys:" + v.voiceURI),
    ];
    const saved = await getSetting("read.voice", "");
    if (ids.includes(saved)) R.voice = saved;
    else if (!ids.includes(R.voice)) {
      const bestAnd = R.andVoices.find((v) => v.def) || R.andVoices.find((v) => (v.lang || "").toLowerCase().startsWith(lang.slice(0, 2))) || R.andVoices[0];
      // The page's language first: espeak-ng marks its first voice (Afrikaans) as the default.
      const best = R.sysVoices.find((v) => v.lang.toLowerCase() === lang) || R.sysVoices.find((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2))) || R.sysVoices.find((v) => v.default);
      R.voice = R.piperVoices.length ? "piper:" + R.piperVoices[0].id
        : bestAnd ? "and:" + bestAnd.id
        : best ? "sys:" + best.voiceURI : ids[0] || "";
    }
    fillVoices();
  }

  function fillVoices() {
    voiceSel.textContent = "";
    const group = (label, items) => {
      if (!items.length) return;
      const g = document.createElement("optgroup");
      g.label = label;
      for (const [value, text] of items) g.append(new Option(text, value));
      voiceSel.append(g);
    };
    group("Natural, offline (Piper)", R.piperVoices.map((v) => ["piper:" + v.id, v.label]));
    group("Android voices", R.andVoices.map((v) => ["and:" + v.id, v.name || v.id || "Device default"]));
    const mine = (v) => (v.lang.toLowerCase().startsWith(lang.slice(0, 2)) ? 0 : 1);
    const sv = [...R.sysVoices].sort((a, b) => mine(a) - mine(b) || a.name.localeCompare(b.name));
    group(D ? "System voices" : "Browser voices", sv.map((v) => ["sys:" + v.voiceURI, `${v.name}${v.lang ? ` (${v.lang})` : ""}`]));
    if (piper) {
      const g = document.createElement("optgroup");
      g.label = "More";
      g.append(new Option("Download natural voices…", "more"));
      voiceSel.append(g);
    }
    voiceSel.value = R.voice;
  }

  voiceSel.onchange = () => {
    if (voiceSel.value === "more") { voiceSel.value = R.voice; pause(); ctx.openSettings?.("read"); return; }
    R.voice = voiceSel.value;
    setSetting("read.voice", R.voice);
    if (R.on && !R.paused) { stopNow(); run(++R.gen); }
  };
  const showRate = () => { rateOut.textContent = R.rate.toFixed(1) + "×"; };
  rateIn.oninput = () => { R.rate = +rateIn.value; showRate(); };
  rateIn.onchange = () => {
    setSetting("read.rate", R.rate);
    if (R.on && !R.paused) { stopNow(); cache.clear(); run(++R.gen); }
  };
  getSetting("read.rate", 1).then((v) => { R.rate = Math.min(2.5, Math.max(0.5, +v || 1)); rateIn.value = R.rate; showRate(); });

  playBtn.onclick = () => (R.paused ? resume() : pause());
  $("#ra-prev").onclick = () => skip(-1);
  $("#ra-next").onclick = () => skip(1);
  $("#ra-close").onclick = stop;
  btn.onclick = () => (R.on ? stop() : start());
  // Buttons give the focus back at once, so Space keeps pausing. The voice list and the speed
  // slider only after a choice: blurring them on mousedown closed the list before it opened.
  for (const b of bar.querySelectorAll("button")) b.addEventListener("mousedown", () => setTimeout(() => b.blur(), 0));
  voiceSel.addEventListener("change", () => voiceSel.blur());
  rateIn.addEventListener("change", () => rateIn.blur());
  document.addEventListener("keydown", (e) => {
    if (!R.on || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
    if (e.key === " " || e.key === "k") { e.preventDefault(); playBtn.click(); }
    else if (e.key === "Escape") stop();
  }, true);

  // ---------------------------------------------------------------- Settings: Piper voices
  const btnEl = (text, cls, fn) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = cls; b.textContent = text; b.onclick = fn;
    return b;
  };
  let busy = false;
  /** Run a voice action with the section's buttons disabled, then show the new state. */
  async function act(fn, failMsg) {
    if (busy) return;
    busy = true;
    $$all("#set-read-piper button, #set-read-piper select").forEach((x) => (x.disabled = true));
    try { const st = await fn(); if (st) paint(st); }
    catch (e) { toast(`${failMsg}: ${e.message || e}`, 7000); }
    busy = false;
    $$all("#set-read-piper button, #set-read-piper select").forEach((x) => (x.disabled = false));
    $("#set-read-progress").textContent = "";
    await fillSettings();
    await loadVoices();
  }

  function paint(st) {
    const list = $("#set-read-voices");
    list.textContent = "";
    if (!st.installed.length) {
      const p = document.createElement("p");
      p.className = "note";
      p.textContent = "No offline voices yet.";
      list.append(p);
    }
    for (const v of st.installed) {
      const row = document.createElement("div");
      row.className = "ra-voice-row";
      const name = document.createElement("span");
      name.textContent = v.label + (v.imported ? " (imported)" : "") + (v.broken ? " — needs a re-download to work" : "");
      const btns = document.createElement("span");
      btns.className = "ra-voice-btns";
      if (v.update) btns.append(btnEl(`${v.broken ? "Fix" : "Update"} (${v.mb} MB)`, "chip primary-chip", () => act(() => piper.install(v.id), "Download failed")));
      btns.append(btnEl("Delete", "chip", () => {
        if (confirm(`Delete the voice "${v.label}"?`)) act(() => piper.remove(v.id), "Delete failed");
      }));
      row.append(name, btns);
      list.append(row);
    }
    if (st.installed.length && !st.program) {
      list.append(btnEl(`Download the Piper program (${st.programMb} MB), needed to use these voices`, "chip", () => act(() => piper.installProgram(), "Download failed")));
    }
    const sel = $("#set-read-avail");
    sel.textContent = "";
    for (const v of st.available) sel.append(new Option(`${v.label} — ${v.mb} MB`, v.id));
    if (!st.available.length) sel.append(new Option("All voices in the list are installed", ""));
    sel.disabled = !st.available.length;
    $("#set-read-dl").disabled = !st.available.length;
    $("#set-read-dl").textContent = st.program ? "Download" : `Download (+${st.programMb} MB Piper program)`;
    $("#set-read-list-note").textContent = st.fullList
      ? `Medium voices are quick on any PC; high-quality ones need a fast processor. Updates checked ${new Date(st.catalogDate).toLocaleDateString()}.`
      : "Medium voices are quick on any PC; high-quality ones sound a little better but need a fast processor.";
    $("#set-read-delall").disabled = !st.installed.length && !st.program;
  }

  async function fillSettings() {
    if (!piper || !$("#set-read-voices")) return;
    if (busy) return;
    try { paint(await piper.status()); } catch {}
  }

  if (piper) {
    $("#set-read-dl").onclick = () => {
      const id = $("#set-read-avail").value;
      if (!id) return;
      const name = $("#set-read-avail").selectedOptions[0]?.textContent.split(" — ")[0] || id;
      $("#set-read-progress").textContent = "Starting download…";
      act(async () => { const st = await piper.install(id); toast(`${name} is ready to read aloud.`); return st; }, "Download failed");
    };
    $("#set-read-check").onclick = () => {
      $("#set-read-progress").textContent = "Fetching the voice list…";
      act(async () => {
        const st = await piper.checkUpdates();
        const n = st.installed.filter((v) => v.update).length;
        toast(n ? `${n} voice${n > 1 ? "s have" : " has"} an update.` : "Your voices are up to date.");
        return st;
      }, "Check failed");
    };
    $("#set-read-import").onclick = () => act(async () => {
      const r = await piper.importFiles();
      if (r.added.length) toast(`Imported ${r.added.length} voice${r.added.length > 1 ? "s" : ""}.`);
      if (r.skipped.length) toast(`Not imported: ${r.skipped.join(", ")}`, 8000);
      return r.status;
    }, "Import failed");
    $("#set-read-delall").onclick = () => {
      if (confirm("Delete the Piper program and all offline voices? You can download them again later.")) act(() => piper.removeAll(), "Delete failed");
    };
  }
  const $$all = (q) => document.querySelectorAll(q);
  piper?.onProgress((p) => {
    const prog = $("#set-read-progress");
    if (!prog) return;
    const mb = (n) => (n / 1048576).toFixed(1);
    prog.textContent = `${p.label}: ${mb(p.got)}${p.total ? ` of ${mb(p.total)}` : ""} MB`;
  });
  if (!piper) $("#set-read-piper")?.setAttribute("hidden", "");

  return {
    start, stop,
    toggle: () => (R.on ? stop() : start()),
    fillSettings,
    get on() { return R.on; },
  };
}

// For tests.
export { pageMap, sentences };
