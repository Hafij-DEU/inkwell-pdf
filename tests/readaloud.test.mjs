import test from "node:test";
import assert from "node:assert/strict";

function makeStubDom() {
  const mkEl = (tag = "div") => {
    const attrs = new Map();
    const classes = new Set();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      hidden: false,
      value: "",
      textContent: "",
      title: "",
      label: "",
      style: {},
      children,
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : f ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => { attrs.set(k, String(v)); if (k === "hidden") el.hidden = true; },
      removeAttribute: (k) => { attrs.delete(k); if (k === "hidden") el.hidden = false; },
      getAttribute: (k) => attrs.get(k) ?? null,
      append: (...nodes) => children.push(...nodes),
      remove: () => {},
      querySelectorAll: () => [],
      addEventListener: () => {},
      blur: () => {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 412, height: 800, bottom: 800 }),
      scrollBy: () => {},
    };
    return el;
  };

  const els = new Map();
  const $ = (sel) => {
    if (!els.has(sel)) els.set(sel, mkEl());
    return els.get(sel);
  };
  return { $, els, mkEl };
}

test("initReadAloud without any speech engine still exposes fillSettings and hides Piper UI", async () => {
  const prevSpeech = globalThis.speechSynthesis;
  const prevDoc = globalThis.document;
  const prevAdd = globalThis.addEventListener;
  const prevRO = globalThis.ResizeObserver;
  try {
    delete globalThis.speechSynthesis;
    const { $, mkEl } = makeStubDom();
    globalThis.document = {
      createElement: (t) => mkEl(t),
      addEventListener: () => {},
    };
    globalThis.addEventListener = () => {};
    globalThis.ResizeObserver = class { observe() {} };

    const { initReadAloud } = await import("../js/readaloud.js");
    const ra = initReadAloud({
      S: { pages: [], pdf: null },
      $,
      renderPage: () => {},
      viewer: mkEl("main"),
      toast: () => {},
      getSetting: async (_k, d) => d,
      setSetting: () => {},
      D: { android: true }, // no piper, no tts, no speechSynthesis
    });

    assert.equal(typeof ra.fillSettings, "function", "fillSettings must exist so openSettings() never throws");
    assert.equal(typeof ra.start, "function");
    assert.equal(typeof ra.stop, "function");
    assert.equal(typeof ra.toggle, "function");
    assert.equal(ra.on, false);
    assert.doesNotThrow(() => ra.fillSettings());
    assert.equal($("#btn-read").hidden, true);
    assert.equal($("#set-read-piper").hidden, true);
  } finally {
    if (prevSpeech !== undefined) globalThis.speechSynthesis = prevSpeech;
    if (prevDoc !== undefined) globalThis.document = prevDoc; else delete globalThis.document;
    if (prevAdd !== undefined) globalThis.addEventListener = prevAdd; else delete globalThis.addEventListener;
    if (prevRO !== undefined) globalThis.ResizeObserver = prevRO; else delete globalThis.ResizeObserver;
  }
});

test("initReadAloud uses Android D.tts bridge and loads Android voices", async () => {
  const prevSpeech = globalThis.speechSynthesis;
  const prevDoc = globalThis.document;
  const prevAdd = globalThis.addEventListener;
  const prevRO = globalThis.ResizeObserver;
  const prevOption = globalThis.Option;
  const prevNav = globalThis.navigator;
  const prevSel = globalThis.getSelection;
  const prevRaf = globalThis.requestAnimationFrame;
  try {
    delete globalThis.speechSynthesis;
    const { $, mkEl } = makeStubDom();
    globalThis.document = {
      createElement: (t) => mkEl(t),
      addEventListener: () => {},
    };
    globalThis.Option = function Option(text, value) {
      return { tagName: "OPTION", text, value };
    };
    globalThis.addEventListener = () => {};
    globalThis.ResizeObserver = class { observe() {} };
    globalThis.getSelection = () => ({ rangeCount: 0 });
    globalThis.requestAnimationFrame = () => 1;

    const spoken = [];
    let stopped = 0;
    const D = {
      android: true,
      tts: {
        async voices() {
          return [
            { id: "en-us-local", name: "English (US) (Default)", lang: "en-US", def: true },
            { id: "tr-tr-local", name: "Turkish (TR)", lang: "tr-TR", def: false },
          ];
        },
        async speak(text, voiceId, rate, onRange) {
          spoken.push({ text, voiceId, rate });
          onRange?.(0, 5);
        },
        stop() { stopped++; },
      },
    };

    const { initReadAloud } = await import("../js/readaloud.js");
    const ra = initReadAloud({
      S: { pages: [], pdf: null },
      $,
      renderPage: () => {},
      viewer: mkEl("main"),
      toast: () => {},
      getSetting: async (_k, d) => d,
      setSetting: () => {},
      D,
    });

    assert.equal(typeof ra.fillSettings, "function");
    assert.equal($("#btn-read").hidden, false);
    // Let initial getSetting settle, then call fillSettings and verify no throw
    ra.fillSettings();
    assert.equal($("#set-read-piper").hidden, true);
    ra.stop();
    assert.ok(stopped >= 1, "stop() must delegate to Android D.tts.stop()");
    assert.equal(spoken.length, 0);
  } finally {
    if (prevSpeech !== undefined) globalThis.speechSynthesis = prevSpeech;
    if (prevDoc !== undefined) globalThis.document = prevDoc; else delete globalThis.document;
    if (prevAdd !== undefined) globalThis.addEventListener = prevAdd; else delete globalThis.addEventListener;
    if (prevRO !== undefined) globalThis.ResizeObserver = prevRO; else delete globalThis.ResizeObserver;
    if (prevOption !== undefined) globalThis.Option = prevOption; else delete globalThis.Option;
    if (prevSel !== undefined) globalThis.getSelection = prevSel; else delete globalThis.getSelection;
    if (prevRaf !== undefined) globalThis.requestAnimationFrame = prevRaf; else delete globalThis.requestAnimationFrame;
    void prevNav;
  }
});

test("desktop.js Android bridge exposes D.tts and stop() resolves pending speech calls", async () => {
  const prevA = globalThis.InkwellAndroid;
  const prevHook = globalThis.__inkwellA;
  let stopCalled = 0;
  let lastSpeakArgs = null;
  try {
    globalThis.InkwellAndroid = {
      ttsVoices(id) {
        queueMicrotask(() => globalThis.__inkwellA.done(id, true, JSON.stringify([{ id: "v1", name: "Voice 1", lang: "en-US", def: true }])));
      },
      ttsSpeak(id, text, voiceId, rate) {
        lastSpeakArgs = { id, text, voiceId, rate };
        queueMicrotask(() => globalThis.__inkwellA.ttsRange(id, 0, 5));
        // Deliberately do NOT invoke done() — simulate an OEM engine that ignores onStop after ttsStop().
      },
      ttsStop() { stopCalled++; },
    };
    const { D } = await import(`../js/desktop.js?test=${Date.now()}`);
    assert.ok(D?.tts, "Android D.tts must be exposed when InkwellAndroid.ttsSpeak exists");
    const voices = await D.tts.voices();
    assert.equal(voices.length, 1);
    assert.equal(voices[0].id, "v1");

    const ranges = [];
    const speaking = D.tts.speak("Hello world.", "v1", 1.25, (a, b) => ranges.push([a, b]));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(lastSpeakArgs.text, "Hello world.");
    assert.equal(lastSpeakArgs.voiceId, "v1");
    assert.equal(lastSpeakArgs.rate, 1.25);
    assert.deepEqual(ranges, [[0, 5]]);

    D.tts.stop();
    await speaking; // Must resolve cleanly rather than hanging forever
    assert.equal(stopCalled, 1);
  } finally {
    if (prevA !== undefined) globalThis.InkwellAndroid = prevA; else delete globalThis.InkwellAndroid;
    if (prevHook !== undefined) globalThis.__inkwellA = prevHook; else delete globalThis.__inkwellA;
  }
});
