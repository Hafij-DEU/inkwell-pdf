import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";

const ink = await import("../js/ink.js");
const appSource = await fs.readFile(new URL("../js/app.js", import.meta.url), "utf8");

test("Stylus pressureWidth keeps zero pressure light instead of jumping to 0.5", () => {
  const zero = ink.pressureWidth(2, 0);
  const low = ink.pressureWidth(2, 0.05);
  const mid = ink.pressureWidth(2, 0.5);
  const missing = ink.pressureWidth(2, undefined);
  assert.equal(zero, low, "pressure 0 should stay at minimum width");
  assert.ok(zero < mid, "pressure 0 must be thinner than nominal 0.5");
  assert.equal(missing, mid, "undefined pressure should default to 0.5");
});

function createInkHarness({ android = true, tool = "pen" } = {}) {
  const listeners = new Map();
  const canvas = {
    width: 600,
    height: 800,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 800 }),
    setPointerCapture: () => {},
    getContext: () => ({
      setTransform() {}, clearRect() {}, drawImage() {},
    }),
    classList: { toggle() {}, contains: () => false },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    emit(type, ev) {
      for (const fn of listeners.get(type) || []) fn(ev);
    },
  };
  const items = [];
  const ops = [];
  const viewer = { scrollLeft: 0, scrollTop: 0 };
  const S = {
    tool,
    scale: 1,
    penSeen: false,
    penActive: 0,
    penUntil: 0,
    color: { pen: "#111111", highlighter: "#fff000", note: "#ffee55", text: "#111111" },
    widthIdx: { pen: 1, highlighter: 1, eraser: 1 },
    pages: [{ ink: canvas, hl: canvas, el: { append() {} } }],
    vp1: [{ width: 600, height: 800 }],
    editing: null,
    sel: null,
  };
  let now = 1000;
  let snapped = false;
  const ctx = vm.createContext({
    S,
    D: android ? { android: true } : null,
    BAKE_HL: false,
    WIDTHS: { pen: [1, 2, 4], highlighter: [8, 14, 22], eraser: [4, 10, 20] },
    viewer,
    performance: { now: () => now },
    document: {
      activeElement: null,
      body: {
        style: { setProperty() {} },
        classList: { add() {}, remove() {}, toggle() {} },
      },
      createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }) }),
    },
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame: () => {},
    dpr: () => 1,
    isHl: (it) => it.tool === "highlighter",
    hlColor: () => [1, 0.94, 0, 1],
    hexToRgb: () => [0.1, 0.1, 0.1],
    drawItem: () => {},
    drawInk: () => {},
    hideSelbar: () => {},
    itemsOf: () => items,
    pushOp: (op) => ops.push(op),
    eraseAt: (_i, e, op) => { op.list.push([0, { type: "stroke", x: e.clientX }]); },
    pressureWidth: ink.pressureWidth,
    simplify: (pts, pr) => ({ pts, pr }),
    snapReset: () => { snapped = true; },
    snapOnText: () => true,
    snapCaret: () => ({ node: {}, offset: 0 }),
    getSelection: () => ({ collapse() {}, removeAllRanges() {}, rangeCount: 0, isCollapsed: true }),
    pdfPoint: (_c, e) => [e.clientX, e.clientY],
    capture: () => {},
    isPenPointer: (e) => e.pointerType === "pen" || e.pointerType === "eraser",
    isPenEraser: (e) => e.pointerType === "eraser" || (e.pointerType === "pen" && (e.button === 5 || e.button === 2 || !!(e.buttons & 32) || !!(e.buttons & 2))),
    palmBlocked: () => S.penActive > 0 || now < S.penUntil,
  });

  const attachCode = appSource.slice(appSource.indexOf("function attachInk("), appSource.indexOf("function eraseAt("));
  vm.runInContext(attachCode, ctx);
  ctx.attachInk(canvas, 0);

  return {
    canvas, items, ops, viewer, S,
    advance: (ms) => { now += ms; },
    wasSnapped: () => snapped,
  };
}

const pe = (overrides) => ({
  pointerId: 1,
  pointerType: "pen",
  button: 0,
  buttons: 1,
  clientX: 100,
  clientY: 100,
  pressure: 0.4,
  ctrlKey: false,
  shiftKey: false,
  cancelable: true,
  preventDefault() {},
  ...overrides,
});

test("Tablet stylus: resting palm during stroke neither scrolls nor cuts off the stroke", () => {
  const h = createInkHarness({ android: true, tool: "pen" });

  // Stylus starts drawing (pointerId 10)
  h.canvas.emit("pointerdown", pe({ pointerId: 10, clientX: 50, clientY: 50, pressure: 0.25 }));
  assert.equal(h.S.penActive, 1);

  // Palm lands (pointerId 20) and moves while stylus is drawing
  h.canvas.emit("pointerdown", pe({ pointerId: 20, pointerType: "touch", clientX: 200, clientY: 300 }));
  h.canvas.emit("pointermove", pe({ pointerId: 20, pointerType: "touch", clientX: 240, clientY: 380 }));
  // Palm must NOT scroll the viewer
  assert.equal(h.viewer.scrollLeft, 0);
  assert.equal(h.viewer.scrollTop, 0);

  // Palm lifts (pointerId 20) — must NOT finish the stylus stroke!
  h.canvas.emit("pointerup", pe({ pointerId: 20, pointerType: "touch", buttons: 0, clientX: 240, clientY: 380 }));
  assert.equal(h.items.length, 0, "palm lift must not commit stylus stroke early");
  assert.equal(h.S.penActive, 1);

  // Second palm contact calling _abortTouch must NOT abort the stylus stroke
  h.canvas._abortTouch();
  assert.equal(h.S.penActive, 1);

  // Stylus continues moving and finishes cleanly
  h.canvas.emit("pointermove", pe({ pointerId: 10, clientX: 90, clientY: 70, pressure: 0.6 }));
  h.canvas.emit("pointermove", pe({ pointerId: 10, clientX: 130, clientY: 90, pressure: 0 })); // stray 0 pressure smoothed
  h.canvas.emit("pointerup", pe({ pointerId: 10, buttons: 0, clientX: 130, clientY: 90, pressure: 0 }));

  assert.equal(h.S.penActive, 0);
  assert.equal(h.items.length, 1);
  assert.deepEqual(Array.from(h.items[0].pts), [50, 50, 90, 70, 130, 90]);
  // Stray 0 pressure at end should stay smooth rather than jumping to nominal 0.5
  assert.equal(h.items[0].pr.length, 3);
  assert.equal(h.items[0].pr[2], h.items[0].pr[1]);
});

test("Tablet stylus: stylus landing cancels an in-progress palm touch pan", () => {
  const h = createInkHarness({ android: true, tool: "pen" });
  h.S.penSeen = true;

  // Palm lands first and starts panning
  h.canvas.emit("pointerdown", pe({ pointerId: 30, pointerType: "touch", clientX: 100, clientY: 100 }));
  h.canvas.emit("pointermove", pe({ pointerId: 30, pointerType: "touch", clientX: 100, clientY: 120 }));
  assert.equal(h.viewer.scrollTop, -20);

  // Stylus nib lands — takes over immediately from palm pan!
  h.canvas.emit("pointerdown", pe({ pointerId: 31, pointerType: "pen", clientX: 60, clientY: 60 }));
  h.canvas.emit("pointermove", pe({ pointerId: 31, pointerType: "pen", clientX: 120, clientY: 80 }));
  h.canvas.emit("pointerup", pe({ pointerId: 31, pointerType: "pen", buttons: 0, clientX: 120, clientY: 80 }));

  assert.equal(h.items.length, 1);
  assert.deepEqual(Array.from(h.items[0].pts), [60, 60, 120, 80]);
});

test("Tablet stylus: eraser end and barrel button erase regardless of active tool", () => {
  const h = createInkHarness({ android: true, tool: "pen" });

  // Flipped eraser end (pointerType === "eraser")
  h.canvas.emit("pointerdown", pe({ pointerId: 40, pointerType: "eraser", buttons: 32, clientX: 40, clientY: 40 }));
  h.canvas.emit("pointerup", pe({ pointerId: 40, pointerType: "eraser", buttons: 0, clientX: 40, clientY: 40 }));
  assert.equal(h.ops.length, 1);
  assert.equal(h.ops[0].t, "remove");

  // Barrel button (button === 5 or buttons & 2)
  h.canvas.emit("pointerdown", pe({ pointerId: 41, pointerType: "pen", button: 5, buttons: 2, clientX: 50, clientY: 50 }));
  h.canvas.emit("pointerup", pe({ pointerId: 41, pointerType: "pen", button: 5, buttons: 0, clientX: 50, clientY: 50 }));
  assert.equal(h.ops.length, 2);
  assert.equal(h.ops[1].t, "remove");
});

test("Tablet stylus: Android stylus highlighter draws freehand without triggering OS text selection", () => {
  const h = createInkHarness({ android: true, tool: "highlighter" });
  h.canvas.emit("pointerdown", pe({ pointerId: 50, pointerType: "pen", clientX: 20, clientY: 30 }));
  h.canvas.emit("pointermove", pe({ pointerId: 50, pointerType: "pen", clientX: 140, clientY: 30 }));
  h.canvas.emit("pointerup", pe({ pointerId: 50, pointerType: "pen", buttons: 0, clientX: 140, clientY: 30 }));

  assert.equal(h.wasSnapped(), false, "Android stylus highlighter must not trigger DOM text selection");
  assert.equal(h.items.length, 1);
  assert.equal(h.items[0].tool, "highlighter");
});
