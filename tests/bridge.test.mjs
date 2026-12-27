import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("js/desktop.js passes on every call of the Electron bridge", () => {
  const read = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
  const wrapper = read("../js/desktop.js");
  const names = [...read("../desktop/electron/preload.cjs").matchAll(/^  (\w+): /gm)].map((m) => m[1]);
  assert.ok(names.length > 30);
  assert.deepEqual(names.filter((n) => !wrapper.includes("E." + n)), []);
});
