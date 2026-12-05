import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const security = require("../desktop/electron/security.cjs");
const piperMod = require("../desktop/electron/piper.cjs");

// ---------------------------------------------------------------- INK-SEC-001

test("INK-SEC-001: untrusted origins receive no permission grants and never trigger prompts", async () => {
  let prompts = 0;
  const policy = security.createWebPermissionPolicy({
    askConsent: async () => { prompts += 1; return true; },
  });
  const wc = { getURL: () => "https://untrusted.example.invalid/page" };

  for (const perm of ["media", "clipboard-read", "clipboard-sanitized-write", "notifications", "fullscreen", "geolocation"]) {
    assert.equal(policy.checkHandler(wc, perm, "https://untrusted.example.invalid", { isMainFrame: true }), false);
    const allowed = await new Promise((resolve) =>
      policy.requestHandler(wc, perm, resolve, {
        isMainFrame: true,
        requestingUrl: "https://untrusted.example.invalid/page",
        mediaTypes: ["video", "audio"],
      })
    );
    assert.equal(allowed, false, `untrusted origin should not get ${perm}`);
  }
  assert.equal(prompts, 0, "untrusted origin should never prompt the user");
});

test("INK-SEC-001: sign-in redirects and subframes on trusted AI pages are denied sensitive permissions", async () => {
  let prompts = 0;
  const policy = security.createWebPermissionPolicy({
    askConsent: async () => { prompts += 1; return true; },
  });

  // Sign-in page is navigable for OAuth, but never trusted for sensitive permissions
  const authWc = { getURL: () => "https://accounts.google.com/v3/signin" };
  const authAllowed = await new Promise((resolve) =>
    policy.requestHandler(authWc, "media", resolve, {
      isMainFrame: true,
      requestingUrl: "https://accounts.google.com/v3/signin",
      mediaTypes: ["audio"],
    })
  );
  assert.equal(authAllowed, false);

  // Subframe inside Gemini (same-origin or cross-origin) must be denied
  const geminiWc = { getURL: () => "https://gemini.google.com/app" };
  const sameOriginSubframe = await new Promise((resolve) =>
    policy.requestHandler(geminiWc, "clipboard-read", resolve, {
      isMainFrame: false,
      requestingUrl: "https://gemini.google.com/embed",
    })
  );
  const crossOriginSubframe = await new Promise((resolve) =>
    policy.requestHandler(geminiWc, "media", resolve, {
      isMainFrame: true,
      requestingUrl: "https://evil.example.invalid/iframe",
      mediaTypes: ["video"],
    })
  );
  const opaqueSubframe = await new Promise((resolve) =>
    policy.requestHandler(geminiWc, "clipboard-read", resolve, {
      isMainFrame: true,
      requestingUrl: "https://gemini.google.com/app",
      securityOrigin: "null",
    })
  );
  assert.equal(sameOriginSubframe, false);
  assert.equal(crossOriginSubframe, false);
  assert.equal(opaqueSubframe, false);
  assert.equal(prompts, 0);
});

test("INK-SEC-001: trusted AI origin requires explicit user consent and separates audio vs video", async () => {
  const asked = [];
  const policy = security.createWebPermissionPolicy({
    askConsent: async (req) => {
      asked.push(req);
      // Approve microphone only, deny camera and clipboard-read
      return req.permission === "media" && req.mediaTypes.join(",") === "audio";
    },
  });
  const wc = { getURL: () => "https://gemini.google.com/app" };

  // Before consent, checkHandler returns false for sensitive permissions
  assert.equal(policy.checkHandler(wc, "media", "https://gemini.google.com", { isMainFrame: true, mediaType: "audio" }), false);
  assert.equal(policy.checkHandler(wc, "clipboard-read", "https://gemini.google.com", { isMainFrame: true }), false);
  // Copy button (sanitized write) is allowed on trusted AI top-level frame
  assert.equal(policy.checkHandler(wc, "clipboard-sanitized-write", "https://gemini.google.com", { isMainFrame: true }), true);

  // Request microphone -> user approves
  const micOk = await new Promise((resolve) =>
    policy.requestHandler(wc, "media", resolve, {
      isMainFrame: true,
      requestingUrl: "https://gemini.google.com/app",
      mediaTypes: ["audio"],
    })
  );
  assert.equal(micOk, true);
  assert.equal(policy.checkHandler(wc, "media", "https://gemini.google.com", { isMainFrame: true, mediaType: "audio" }), true);
  // Approving microphone must NOT grant camera!
  assert.equal(policy.checkHandler(wc, "media", "https://gemini.google.com", { isMainFrame: true, mediaType: "video" }), false);

  // Request camera -> user denies
  const camOk = await new Promise((resolve) =>
    policy.requestHandler(wc, "media", resolve, {
      isMainFrame: true,
      requestingUrl: "https://gemini.google.com/app",
      mediaTypes: ["video"],
    })
  );
  assert.equal(camOk, false);

  // Request clipboard-read -> user denies, and repeated request uses cached denial without re-prompting
  const clip1 = await new Promise((resolve) =>
    policy.requestHandler(wc, "clipboard-read", resolve, {
      isMainFrame: true,
      requestingUrl: "https://gemini.google.com/app",
    })
  );
  const clip2 = await new Promise((resolve) =>
    policy.requestHandler(wc, "clipboard-read", resolve, {
      isMainFrame: true,
      requestingUrl: "https://gemini.google.com/app",
    })
  );
  assert.equal(clip1, false);
  assert.equal(clip2, false);
  assert.equal(asked.length, 3);
});

test("INK-SEC-001: web navigation guard rejects HTTP/file/javascript main frames and permits HTTPS sign-in", () => {
  assert.equal(security.isAllowedWebNavUrl("https://gemini.google.com/app", true), true);
  assert.equal(security.isAllowedWebNavUrl("https://accounts.google.com/signin", true), true);
  assert.equal(security.isAllowedWebNavUrl("about:blank", true), true);
  assert.equal(security.isAllowedWebNavUrl("http://insecure.example.invalid/", true), false);
  assert.equal(security.isAllowedWebNavUrl("file:///etc/passwd", true), false);
  assert.equal(security.isAllowedWebNavUrl("javascript:alert(1)", true), false);
  assert.equal(security.isAllowedWebNavUrl("data:text/html,<h1>x</h1>", true), false);
  assert.equal(security.isAllowedWebNavUrl("blob:https://gemini.google.com/123", false), true);
  assert.equal(security.isAllowedWebNavUrl("http://insecure.example.invalid/", false), false);
});

test("INK-SEC-001: viewer session denies everything except app://inkwell clipboard-sanitized-write", async () => {
  const vp = security.createViewerPermissionPolicy();
  const viewerWc = { getURL: () => "app://inkwell/viewer.html" };
  assert.equal(vp.checkHandler(viewerWc, "clipboard-sanitized-write", "app://inkwell", { isMainFrame: true }), true);
  assert.equal(vp.checkHandler(viewerWc, "media", "app://inkwell", { isMainFrame: true }), false);
  assert.equal(vp.checkHandler(viewerWc, "clipboard-read", "app://inkwell", { isMainFrame: true }), false);
  const reqDenied = await new Promise((resolve) =>
    vp.requestHandler(viewerWc, "media", resolve, { isMainFrame: true, requestingUrl: "app://inkwell/viewer.html" })
  );
  assert.equal(reqDenied, false);
});

// ---------------------------------------------------------------- INK-SEC-002

test("INK-SEC-002: verifyIpcSender accepts only registered viewer main frame at app://inkwell", () => {
  const mainFrame = { origin: "app://inkwell", url: "app://inkwell/viewer.html", parent: null, isDestroyed: () => false };
  const sender = { id: 10, mainFrame };
  const win = { isDestroyed: () => false, webContents: sender };
  const wins = new Map([[10, { win, grants: security.createFileGrantStore() }]]);

  // Valid trusted viewer main frame
  assert.equal(security.verifyIpcSender({ sender, senderFrame: mainFrame }, wins).win, win);

  // Foreign webContents ID
  assert.throws(() => security.verifyIpcSender({ sender: { id: 99, mainFrame }, senderFrame: mainFrame }, wins));
  // Spoofed sender object sharing ID 10 but not the window's webContents
  assert.throws(() => security.verifyIpcSender({ sender: { id: 10, mainFrame }, senderFrame: mainFrame }, wins));
  // Subframe inside viewer
  const subframe = { origin: "app://inkwell", url: "app://inkwell/frame.html", parent: mainFrame, isDestroyed: () => false };
  assert.throws(() => security.verifyIpcSender({ sender, senderFrame: subframe }, wins));
  // Remote origin
  const remoteFrame = { origin: "https://evil.example.invalid", url: "https://evil.example.invalid/", parent: null, isDestroyed: () => false };
  assert.throws(() => security.verifyIpcSender({ sender: { id: 10, mainFrame: remoteFrame }, senderFrame: remoteFrame }, wins));
  // Destroyed / missing frame
  assert.throws(() => security.verifyIpcSender({ sender, senderFrame: null }, wins));
  const deadFrame = { origin: "app://inkwell", url: "app://inkwell/viewer.html", parent: null, isDestroyed: () => true };
  assert.throws(() => security.verifyIpcSender({ sender, senderFrame: deadFrame }, wins));
});

test("INK-SEC-002: per-window file grants allow only selected files and exact sibling .xopp targets", () => {
  const mockFs = { realpathSync: (p) => p, lstatSync: () => { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; } };
  const store = security.createFileGrantStore({ platform: "win32", fs: mockFs });

  store.grant(String.raw`C:\Users\Hafiz\Notes\Lecture.pdf`);

  // Authorized: exact file (different casing / slashes) and exact two sibling .xopp targets
  assert.equal(store.isGranted("c:/users/hafiz/notes/lecture.pdf"), true);
  assert.equal(store.isGranted(String.raw`C:\Users\Hafiz\Notes\Lecture.xopp`), true);
  assert.equal(store.isGranted(String.raw`C:\Users\Hafiz\Notes\Lecture.pdf.xopp`), true);

  // Denied: unselected PDFs/xopps in the same folder or elsewhere, and traversal
  assert.equal(store.isGranted(String.raw`C:\Users\Hafiz\Notes\Other.pdf`), false);
  assert.equal(store.isGranted(String.raw`C:\Users\Hafiz\Notes\Other.xopp`), false);
  assert.equal(store.isGranted(String.raw`C:\not-selected\canary.pdf`), false);
  assert.equal(store.isGranted(String.raw`C:\Users\Hafiz\Notes\..\Secret\tax.pdf`), false);

  // UNC shares supported too
  store.grant(String.raw`\\server\share\Team\Deck.pdf`);
  assert.equal(store.isGranted("//server/share/team/deck.pdf"), true);
  assert.equal(store.isGranted("//server/share/team/deck.xopp"), true);
  assert.equal(store.isGranted("//server/share/team/secret.pdf"), false);
});

test("INK-SEC-002: symlinks cannot bypass file grants or escape allowed extensions", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "inkwell-sec-002-"));
  try {
    const allowedPdf = path.join(dir, "allowed.pdf");
    const secretPdf = path.join(dir, "secret.pdf");
    const secretTxt = path.join(dir, "secret.txt");
    await fs.writeFile(allowedPdf, "%PDF-1.4\n");
    await fs.writeFile(secretPdf, "%PDF-1.4\n");
    await fs.writeFile(secretTxt, "not a pdf");

    const linkToSecretPdf = path.join(dir, "link-secret.pdf");
    const linkToTxt = path.join(dir, "allowed.xopp");
    const danglingLink = path.join(dir, "allowed.pdf.xopp");
    await fs.symlink(secretPdf, linkToSecretPdf);
    await fs.symlink(secretTxt, linkToTxt);
    await fs.symlink(path.join(dir, "missing-target.xopp"), danglingLink);

    const store = security.createFileGrantStore({ platform: "linux" });
    store.grant(allowedPdf);

    assert.equal(store.isGranted(allowedPdf), true);
    assert.equal(store.isGranted(secretPdf), false);
    assert.equal(store.isGranted(linkToSecretPdf), false);
    // Sibling .xopp that is a symlink to a non-xopp file must be rejected
    assert.equal(store.isGranted(linkToTxt), false);
    // Dangling symlink at sibling .pdf.xopp must be rejected
    assert.equal(store.isGranted(danglingLink), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- INK-SEC-003 & INK-SEC-004

test("INK-SEC-003: secret store encrypts keys on disk and survives simulated restart", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "inkwell-sec-003-"));
  const secretFile = path.join(dir, "ai-secret.json");
  const mockSafeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (s) => Buffer.from("ENC:" + Buffer.from(s, "utf8").toString("hex"), "utf8"),
    decryptString: (b) => {
      const txt = b.toString("utf8");
      assert.ok(txt.startsWith("ENC:"));
      return Buffer.from(txt.slice(4), "hex").toString("utf8");
    },
  };
  try {
    const store1 = security.createSecretStore({ safeStorage: mockSafeStorage, filePath: secretFile, platform: "linux" });
    const saved = store1.setKey("FAKE_SECURITY_TEST_KEY");
    assert.equal(saved.hasKey, true);
    assert.equal(saved.protected, true);
    assert.equal(saved.persisted, true);
    assert.equal(saved.backend, "gnome_libsecret");

    const diskText = await fs.readFile(secretFile, "utf8");
    assert.equal(diskText.includes("FAKE_SECURITY_TEST_KEY"), false, "plaintext key must not appear on disk");

    // Simulated restart: fresh store instance reads & decrypts the saved key
    const store2 = security.createSecretStore({ safeStorage: mockSafeStorage, filePath: secretFile, platform: "linux" });
    assert.equal(store2.status().hasKey, true);
    assert.equal(store2.getKey(), "FAKE_SECURITY_TEST_KEY");

    // Delete removes encrypted file and clears key
    store2.deleteKey();
    assert.equal(store2.status().hasKey, false);
    assert.equal(store2.getKey(), "");
    await assert.rejects(() => fs.stat(secretFile));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("INK-SEC-003: Linux basic_text backend is never treated as protected storage and does not write plaintext", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "inkwell-sec-003-bt-"));
  const secretFile = path.join(dir, "ai-secret.json");
  const weakStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "basic_text",
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString("utf8"),
  };
  try {
    const store = security.createSecretStore({ safeStorage: weakStorage, filePath: secretFile, platform: "linux" });
    assert.equal(store.isProtectedAvailable(), false);
    const res = store.setKey("FAKE_SESSION_ONLY_KEY");
    assert.equal(res.protected, false);
    assert.equal(res.persisted, false);
    assert.equal(res.backend, "basic_text");
    assert.ok(res.note && res.note.includes("basic_text"));
    await assert.rejects(() => fs.stat(secretFile), "must not write plaintext secret to disk");
    assert.equal(store.getKey(), "FAKE_SESSION_ONLY_KEY", "session-only in-memory key still works");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("INK-SEC-004: validateAiBaseUrl requires HTTPS for remote endpoints and allows loopback HTTP", () => {
  assert.equal(security.validateAiBaseUrl("https://openrouter.ai/api/v1/"), "https://openrouter.ai/api/v1");
  assert.equal(security.validateAiBaseUrl("http://localhost:11434/v1/"), "http://localhost:11434/v1");
  assert.equal(security.validateAiBaseUrl("http://127.0.0.1:11434/v1"), "http://127.0.0.1:11434/v1");
  assert.equal(security.validateAiBaseUrl("http://[::1]:11434/v1"), "http://[::1]:11434/v1");

  for (const bad of [
    "http://api.example.invalid/v1",
    "http://192.168.1.50:11434/v1",
    "http://0.0.0.0:11434/v1",
    "http://localhost.evil.example/v1",
    "http://user:pass@localhost:11434/v1",
    "file:///etc/passwd",
    "ftp://openrouter.ai/v1",
  ]) {
    assert.throws(() => security.validateAiBaseUrl(bad), `should reject ${bad}`);
  }
});

test("INK-SEC-003/004: main AI client rejects remote HTTP, uses stored key for HTTPS, and redacts errors", async () => {
  const calls = [];
  const secretStore = { getKey: () => "FAKE_SECRET_BEARER_999" };
  const client = security.createMainAiClient({
    secretStore,
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      if (url.includes("/error-echo")) {
        return { ok: false, status: 401, json: async () => ({ error: { message: "bad key FAKE_SECRET_BEARER_999" } }) };
      }
      if (url.endsWith("/models")) {
        return { ok: true, json: async () => ({ data: [{ id: "m/test", name: "Test" }] }) };
      }
      const enc = new TextEncoder();
      const chunks = [enc.encode('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: [DONE]\n\n')];
      let idx = 0;
      return {
        ok: true,
        body: { getReader: () => ({ read: async () => (idx < chunks.length ? { value: chunks[idx++], done: false } : { done: true }) }) },
      };
    },
  });

  // Remote HTTP rejected before fetch
  await assert.rejects(() => client.listModels("http://api.example.invalid/v1"));
  assert.equal(calls.length, 0);

  // Loopback HTTP (Ollama) works
  const localModels = await client.listModels("http://localhost:11434/v1");
  assert.equal(localModels[0].id, "m/test");

  // HTTPS listModels + streamChat attach stored bearer key
  await client.listModels("https://openrouter.ai/api/v1");
  assert.equal(calls.at(-1).opts.headers.Authorization, "Bearer FAKE_SECRET_BEARER_999");

  let received = "";
  await client.streamChat({
    baseUrl: "https://openrouter.ai/api/v1",
    model: "m/test",
    messages: [{ role: "user", content: "hi" }],
    onChunk: (c) => { received += c; },
  });
  assert.ok(received.includes("Hello"));

  // Upstream error echoing key is redacted
  await assert.rejects(
    () => client.listModels("https://openrouter.ai/error-echo"),
    (err) => !err.message.includes("FAKE_SECRET_BEARER_999") && err.message.includes("[REDACTED]"),
  );
});

test("INK-SEC-004: renderer js/ai.js rejects remote HTTP before calling fetch", async () => {
  const ai = await import("../js/ai.js");
  let fetched = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetched = true; return { ok: true, json: async () => ({ data: [] }) }; };
  try {
    await assert.rejects(() => ai.listModels("http://api.example.invalid/v1", "FAKE_KEY"));
    await assert.rejects(() => ai.streamChat({ baseUrl: "http://api.example.invalid/v1", apiKey: "FAKE_KEY", model: "x", messages: [] }));
    assert.equal(fetched, false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ---------------------------------------------------------------- INK-SEC-005

test("INK-SEC-005: sanitizeNotesPayload drops remote/file/SVG image URLs while preserving valid items", async () => {
  const ink = await import("../js/ink.js");
  const validPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const payload = {
    app: "Inkwell PDF",
    id: "fp-123",
    updated: 1733350000000,
    pages: {
      0: [
        { type: "image", src: "https://tracking.example.invalid/open?document=canary", x: 0, y: 0, w: 30, h: 30 },
        { type: "image", src: "file:///etc/passwd", x: 0, y: 0, w: 30, h: 30 },
        { type: "image", src: "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4=", x: 0, y: 0, w: 30, h: 30 },
        { type: "image", src: validPng, x: 10, y: 20, w: 50, h: 60 },
        { type: "image", src: validPng, x: 10, y: 20, w: 999999, h: 60 }, // out-of-bounds width
        { type: "stroke", tool: "pen", color: [0, 0, 1, 1], width: 2, pts: [1, 2, 3, 4], pr: null },
        { type: "text", x: 12, y: 34, text: "Hello", size: 14, color: [0, 0, 0, 1] },
        { type: "note", x: 50, y: 60, text: "Comment", color: [1, 1, 0, 1] },
        { type: "unknown", evil: true },
      ],
      99: [{ type: "text", x: 0, y: 0, text: "Out of page range", size: 12 }],
      "__proto__": [{ type: "text", x: 0, y: 0, text: "Proto polluter", size: 12 }],
    },
  };

  const clean = ink.sanitizeNotesPayload(payload, 5);
  assert.ok(clean);
  assert.equal(clean.pages[0].length, 4);
  assert.equal(clean.pages[0][0].type, "image");
  assert.equal(clean.pages[0][0].src, validPng);
  assert.equal(clean.pages[0][1].type, "stroke");
  assert.equal(clean.pages[0][2].type, "text");
  assert.equal(clean.pages[0][3].type, "note");
  assert.equal(clean.pages[99], undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(clean.pages, "__proto__"), false);
});

test("INK-SEC-005: drawItem / imageFor never assigns external or file URLs to Image.src", async () => {
  const ink = await import("../js/ink.js");
  const requested = [];
  const origImage = globalThis.Image;
  globalThis.Image = class { set src(v) { requested.push(v); } };
  try {
    const ctx = { save() {}, restore() {}, fillRect() {} };
    ink.drawItem(ctx, { type: "image", src: "https://tracking.example.invalid/open", x: 0, y: 0, w: 30, h: 30 });
    ink.drawItem(ctx, { type: "image", src: "file:///C:/secret.png", x: 0, y: 0, w: 30, h: 30 });
    ink.drawItem(ctx, { type: "image", src: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", x: 0, y: 0, w: 30, h: 30 });
    assert.deepEqual(requested, [], "blocked image URLs must never reach Image.src");

    const validPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    ink.drawItem(ctx, { type: "image", src: validPng, x: 0, y: 0, w: 30, h: 30 });
    assert.deepEqual(requested, [validPng]);
  } finally {
    globalThis.Image = origImage;
  }
});

// ---------------------------------------------------------------- INK-SEC-006

test("INK-SEC-006: Piper pinned SHA-256 digests exist for Linux and Windows builds and catalog", () => {
  const hex64 = /^[0-9a-f]{64}$/;
  assert.match(piperMod.BIN_INFO.win32.x64.sha256, hex64);
  assert.match(piperMod.BIN_INFO.linux.x64.sha256, hex64);
  assert.match(piperMod.BIN_INFO.linux.arm64.sha256, hex64);
  assert.match(piperMod.CATALOG_SHA256, hex64);
});

test("INK-SEC-006: archive listing validator accepts safe Piper entries and rejects traversal/escaping links", () => {
  const safe = [
    "drwxr-xr-x root/root         0 2023-11-14 22:09 piper/",
    "-rwxr-xr-x root/root   4999768 2023-11-14 22:09 piper/piper",
    "lrwxrwxrwx root/root         0 2023-11-14 22:09 piper/libpiper_phonemize.so -> libpiper_phonemize.so.1",
    "-rw-r--r-- root/root     32776 Nov 14  2023 piper/piper.exe",
  ].join("\n");
  assert.equal(piperMod.validateArchiveListing(safe), true);

  // Path traversal
  assert.throws(() => piperMod.validateArchiveListing("-rw-r--r-- root/root 10 2023-11-14 22:09 piper/../evil.sh"));
  // Absolute path
  assert.throws(() => piperMod.validateArchiveListing("-rw-r--r-- root/root 10 2023-11-14 22:09 /etc/cron.d/evil"));
  // Entry outside piper/
  assert.throws(() => piperMod.validateArchiveListing("-rw-r--r-- root/root 10 2023-11-14 22:09 outside.exe"));
  // Symlink escaping piper/
  assert.throws(() => piperMod.validateArchiveListing("lrwxrwxrwx root/root 0 2023-11-14 22:09 piper/bad -> ../../etc/passwd"));
  // Absolute symlink target
  assert.throws(() => piperMod.validateArchiveListing("lrwxrwxrwx root/root 0 2023-11-14 22:09 piper/bad -> /bin/sh"));
  // Hardlink rejected
  assert.throws(() => piperMod.validateArchiveListing("hrw-r--r-- root/root 0 2023-11-14 22:09 piper/a link to piper/b"));
});

test("INK-SEC-006: tampered Piper binary or voice download is rejected and preserves existing installation", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "inkwell-sec-006-"));
  const rootDir = path.join(dir, "piper-root");
  const voicesDir = path.join(rootDir, "voices");
  const binDir = path.join(rootDir, "piper");
  await fs.mkdir(voicesDir, { recursive: true });
  await fs.mkdir(binDir, { recursive: true });

  const voiceId = "en_US-amy-medium";
  const goodModel = Buffer.from("GOOD_ONNX_MODEL_BYTES");
  const goodJson = Buffer.from(JSON.stringify({ audio: { sample_rate: 22050 } }));
  const goodModelMd5 = crypto.createHash("md5").update(goodModel).digest("hex");
  const goodJsonMd5 = crypto.createHash("md5").update(goodJson).digest("hex");
  const catalogObj = {
    [voiceId]: {
      files: {
        [`en/en_US/amy/medium/${voiceId}.onnx`]: { size_bytes: goodModel.length, md5_digest: goodModelMd5 },
        [`en/en_US/amy/medium/${voiceId}.onnx.json`]: { size_bytes: goodJson.length, md5_digest: goodJsonMd5 },
      },
    },
  };
  const catalogBuf = Buffer.from(JSON.stringify(catalogObj));
  const catalogSha = crypto.createHash("sha256").update(catalogBuf).digest("hex");

  const makeRes = (buf) => ({
    ok: true,
    status: 200,
    headers: { get: (h) => (h.toLowerCase() === "content-length" ? String(buf.length) : null) },
    body: (async function* () { yield buf; })(),
  });

  try {
    // 1. Tampered binary archive fails SHA-256 verification before tar extraction
    let tamperedMode = true;
    const piper1 = piperMod.create({
      app: { getPath: () => dir },
      dialog: {},
      rootDir: path.join(dir, "fresh-bin"),
      catalogSha256: catalogSha,
      binInfo: {
        [process.arch]: { url: "https://example.invalid/piper.tar.gz", sha256: "0".repeat(64), bytes: 10 },
      },
      net: { fetch: async () => makeRes(Buffer.from("TAMPERED!!")) },
    });
    await assert.rejects(() => piper1.installProgram(() => {}), /SHA-256 mismatch/);

    // 2. Existing voice survives a tampered voice update
    const existingBin = path.join(binDir, process.platform === "win32" ? "piper.exe" : "piper");
    await fs.writeFile(existingBin, "existing-bin");
    await fs.writeFile(path.join(voicesDir, `${voiceId}.onnx`), "OLD_WORKING_VOICE");
    await fs.writeFile(path.join(voicesDir, `${voiceId}.onnx.json`), goodJson);

    const piper2 = piperMod.create({
      app: { getPath: () => dir },
      dialog: {},
      rootDir,
      catalogSha256: catalogSha,
      net: {
        fetch: async (url) => {
          if (url.endsWith("voices.json")) return makeRes(catalogBuf);
          if (url.endsWith(".onnx.json")) return makeRes(goodJson);
          if (url.endsWith(".onnx")) return makeRes(tamperedMode ? Buffer.from("CORRUPTED_ONNX_BYTES!") : goodModel);
          throw new Error("unexpected url " + url);
        },
      },
    });

    await assert.rejects(() => piper2.install(voiceId, () => {}), /MD5 mismatch/);
    // Existing working voice must remain intact!
    assert.equal(await fs.readFile(path.join(voicesDir, `${voiceId}.onnx`), "utf8"), "OLD_WORKING_VOICE");

    // 3. Valid voice passes MD5 verification and writes actual verified md5 memo
    tamperedMode = false;
    await piper2.install(voiceId, () => {});
    assert.equal(await fs.readFile(path.join(voicesDir, `${voiceId}.onnx`), "utf8"), "GOOD_ONNX_MODEL_BYTES");
    const memo = JSON.parse(await fs.readFile(path.join(voicesDir, `${voiceId}.onnx.md5`), "utf8"));
    assert.equal(memo.md5, goodModelMd5);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- INK-SEC-007

test("INK-SEC-007: desktop CSP restricts scripts, objects, frames, images, connections, and base-uri", async () => {
  const csp = security.DESKTOP_CSP;
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.equal(/script-src[^;]*'unsafe-inline'/.test(csp), false, "script-src must not allow unsafe-inline");
  assert.equal(/script-src[^;]*'unsafe-eval'/.test(csp), false, "script-src must not allow unsafe-eval");
  assert.match(csp, /img-src 'self' data: blob:/);
  assert.equal(/img-src[^;]*https?:/.test(csp), false, "img-src must block remote http/https images");
  assert.match(csp, /connect-src 'self' blob: data:/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /base-uri 'self'/);

  const wrapped = security.withDesktopSecurityHeaders(new Response("<html></html>", { headers: { "Content-Type": "text/html" } }));
  assert.equal(wrapped.headers.get("Content-Security-Policy"), csp);
  assert.equal(wrapped.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(wrapped.headers.get("Content-Type"), "text/html");
  assert.equal(await wrapped.text(), "<html></html>");

  // Confirm viewer.html has no inline scripts or inline event handlers that would conflict with CSP
  const html = await fs.readFile(new URL("../viewer.html", import.meta.url), "utf8");
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, "viewer.html must not contain inline scripts");
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, "viewer.html must not contain inline event handlers");
});
