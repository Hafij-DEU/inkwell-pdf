// Desktop security policies for Inkwell PDF (Electron main process).
// Kept in a standalone CommonJS module so main.cjs and unit tests share the exact rules.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const VIEWER_ORIGIN = "app://inkwell";

// Supported Web AI provider origins (exact HTTPS origins only).
// Sign-in pages (e.g. accounts.google.com, auth.openai.com, SSO IdPs) may load during
// authentication, but they are NOT granted sensitive browser permissions or bridge access.
const TRUSTED_AI_ORIGINS = new Set([
  "https://gemini.google.com",
  "https://chatgpt.com",
  "https://claude.ai",
  "https://copilot.microsoft.com",
  "https://copilot.com",
  "https://www.copilot.com",
  "https://www.perplexity.ai",
  "https://perplexity.ai",
  "https://chat.deepseek.com",
  "https://grok.com",
  "https://chat.mistral.ai",
]);

const AUTO_ALLOW_WEB_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);
const CONSENT_WEB_PERMISSIONS = new Set(["media", "clipboard-read", "notifications"]);

function parseHttpsOrigin(raw) {
  if (typeof raw !== "string" || !raw || raw === "null") return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || !u.hostname) return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

function isTrustedAiOrigin(urlOrOrigin) {
  const origin = parseHttpsOrigin(urlOrOrigin);
  return !!origin && TRUSTED_AI_ORIGINS.has(origin);
}

/** Validate a WebContentsView navigation URL. Main frames only allow https: and about:blank. */
function isAllowedWebNavUrl(rawUrl, isMainFrame = true) {
  if (typeof rawUrl !== "string" || !rawUrl) return false;
  if (rawUrl === "about:blank") return true;
  try {
    const u = new URL(rawUrl);
    if (u.protocol === "https:") return true;
    if (!isMainFrame && (u.protocol === "about:" || u.protocol === "blob:" || u.protocol === "data:")) return true;
    return false;
  } catch {
    return false;
  }
}

/** Resolve and validate the requesting origin for a permission check or request. */
function resolveTrustedPermissionOrigin(wc, requestingUrlOrOrigin, details = {}) {
  // Never grant sensitive permissions to subframes or opaque origins.
  if (details && details.isMainFrame === false) return null;
  if (details && details.securityOrigin === "null") return null;

  const reqOrigin = parseHttpsOrigin(details?.requestingUrl || requestingUrlOrOrigin || details?.securityOrigin);
  if (!reqOrigin || !TRUSTED_AI_ORIGINS.has(reqOrigin)) return null;

  if (details?.securityOrigin) {
    const secOrigin = parseHttpsOrigin(details.securityOrigin);
    if (!secOrigin || secOrigin !== reqOrigin) return null;
  }
  if (details?.embeddingOrigin) {
    const embOrigin = parseHttpsOrigin(details.embeddingOrigin);
    if (!embOrigin || embOrigin !== reqOrigin) return null;
  }
  if (wc && typeof wc.getURL === "function") {
    const topUrl = wc.getURL();
    if (topUrl) {
      const topOrigin = parseHttpsOrigin(topUrl);
      if (!topOrigin || topOrigin !== reqOrigin) return null;
    }
  }
  return reqOrigin;
}

function normalizeMediaTypes(details) {
  const raw = Array.isArray(details?.mediaTypes) ? details.mediaTypes : (details?.mediaType ? [details.mediaType] : []);
  const set = new Set();
  for (const t of raw) {
    if (t === "audio" || t === "video") set.add(t);
  }
  if (!set.size) return ["audio", "video"];
  return [...set].sort();
}

function permissionGrantKey(origin, permission, details) {
  if (permission === "media") return `${origin}|media:${normalizeMediaTypes(details).join(",")}`;
  return `${origin}|${permission}`;
}

function describePermission(permission, details) {
  if (permission === "media") {
    const types = normalizeMediaTypes(details);
    if (types.length === 2) return "your camera and microphone";
    return types[0] === "video" ? "your camera" : "your microphone";
  }
  if (permission === "clipboard-read") return "read text or images from your clipboard";
  if (permission === "notifications") return "show desktop notifications";
  return permission;
}

/**
 * Create default-deny, origin-aware permission request and check handlers for the Web AI session.
 * `askConsent({ wc, origin, permission, mediaTypes, label })` must resolve to boolean (true = Allow).
 */
function createWebPermissionPolicy({ askConsent }) {
  const decisions = new Map(); // key -> boolean
  const inflight = new Map();  // key -> Promise<boolean>

  function checkHandler(wc, permission, requestingOrigin, details = {}) {
    const origin = resolveTrustedPermissionOrigin(wc, requestingOrigin, details);
    if (!origin) return false;
    if (AUTO_ALLOW_WEB_PERMISSIONS.has(permission)) return true;
    if (!CONSENT_WEB_PERMISSIONS.has(permission)) return false;

    if (permission === "media") {
      const wanted = normalizeMediaTypes(details);
      const exact = decisions.get(`${origin}|media:${wanted.join(",")}`);
      if (exact === true) return true;
      if (wanted.length === 1 && decisions.get(`${origin}|media:audio,video`) === true) return true;
      return false;
    }
    return decisions.get(permissionGrantKey(origin, permission, details)) === true;
  }

  function requestHandler(wc, permission, callback, details = {}) {
    const done = (allow) => { try { callback(!!allow); } catch {} };
    const origin = resolveTrustedPermissionOrigin(wc, details?.requestingUrl || details?.securityOrigin || wc?.getURL?.(), details);
    if (!origin) return done(false);
    if (AUTO_ALLOW_WEB_PERMISSIONS.has(permission)) return done(true);
    if (!CONSENT_WEB_PERMISSIONS.has(permission)) return done(false);

    const key = permissionGrantKey(origin, permission, details);
    if (decisions.has(key)) return done(decisions.get(key));
    if (permission === "media") {
      const types = normalizeMediaTypes(details);
      if (types.length === 1 && decisions.get(`${origin}|media:audio,video`) === true) return done(true);
    }
    if (typeof askConsent !== "function") return done(false);

    let pending = inflight.get(key);
    if (!pending) {
      const mediaTypes = permission === "media" ? normalizeMediaTypes(details) : [];
      pending = Promise.resolve()
        .then(() => askConsent({ wc, origin, permission, mediaTypes, label: describePermission(permission, details) }))
        .then((allow) => {
          const granted = allow === true;
          decisions.set(key, granted);
          return granted;
        })
        .catch(() => false)
        .finally(() => { inflight.delete(key); });
      inflight.set(key, pending);
    }
    pending.then(done);
  }

  return { checkHandler, requestHandler, decisions };
}

/** Default-deny permission policy for the viewer's own session (app://inkwell). */
function createViewerPermissionPolicy() {
  const isViewerOrigin = (raw) => {
    if (typeof raw !== "string") return false;
    try { const u = new URL(raw); return u.protocol === "app:" && u.hostname === "inkwell"; } catch { return false; }
  };
  const checkHandler = (wc, permission, requestingOrigin, details = {}) => {
    if (details?.isMainFrame === false) return false;
    if (permission !== "clipboard-sanitized-write") return false;
    return isViewerOrigin(requestingOrigin || details?.securityOrigin || wc?.getURL?.());
  };
  const requestHandler = (wc, permission, callback, details = {}) => {
    const ok = details?.isMainFrame !== false
      && permission === "clipboard-sanitized-write"
      && isViewerOrigin(details?.requestingUrl || details?.securityOrigin || wc?.getURL?.());
    callback(ok);
  };
  return { checkHandler, requestHandler };
}

// ---------------------------------------------------------------- INK-SEC-002: IPC sender & file grants

/** Verify that an IPC event came from a registered Inkwell viewer window's main frame at app://inkwell. */
function verifyIpcSender(event, wins) {
  if (!event || !event.sender || typeof event.sender.id !== "number") {
    throw new Error("unauthorized IPC sender");
  }
  const st = wins.get(event.sender.id);
  if (!st || !st.win || st.win.isDestroyed?.() || st.win.webContents !== event.sender) {
    throw new Error("unauthorized IPC sender");
  }
  const frame = event.senderFrame;
  if (!frame || frame.isDestroyed?.()) {
    throw new Error("unauthorized IPC frame");
  }
  if (frame.parent != null) {
    throw new Error("subframe IPC denied");
  }
  if (event.sender.mainFrame && frame !== event.sender.mainFrame) {
    throw new Error("non-main-frame IPC denied");
  }
  if (frame.origin != null && frame.origin !== VIEWER_ORIGIN) {
    throw new Error("unauthorized IPC origin");
  }
  if (typeof frame.url !== "string") {
    throw new Error("unauthorized IPC URL");
  }
  let parsed;
  try { parsed = new URL(frame.url); } catch { throw new Error("unauthorized IPC URL"); }
  if (parsed.protocol !== "app:" || parsed.hostname !== "inkwell") {
    throw new Error("unauthorized IPC origin");
  }
  return st;
}

function isAbsoluteForPlatform(rawPath, platform) {
  if (typeof rawPath !== "string" || !rawPath || rawPath.includes("\0")) return false;
  if (platform === "win32") {
    return /^[A-Za-z]:[/\\]/.test(rawPath) || /^(?:\\\\|\/\/)[^/\\]+[/\\][^/\\]+/.test(rawPath);
  }
  return path.posix.isAbsolute(rawPath);
}

/**
 * Canonicalize a .pdf/.xopp path, resolving symlinks on the target or its nearest existing ancestor.
 * Returns { path, key, ext } where `key` is lowercased on Windows for case-insensitive matching.
 */
function canonicalizeDocPath(rawPath, opts = {}) {
  const platform = opts.platform || process.platform;
  const fsImpl = opts.fs || fs;
  const pathMod = platform === "win32" ? path.win32 : path.posix;

  if (!isAbsoluteForPlatform(rawPath, platform)) {
    throw new Error("path must be absolute");
  }
  const resolved = pathMod.resolve(rawPath);
  const rawExt = pathMod.extname(resolved).toLowerCase();
  if (rawExt !== ".pdf" && rawExt !== ".xopp") {
    throw new Error("only .pdf and .xopp files");
  }

  let canonical = resolved;
  if (fsImpl && typeof fsImpl.realpathSync === "function") {
    try {
      canonical = fsImpl.realpathSync(resolved);
    } catch (err) {
      if (err && err.code !== "ENOENT") {
        // If lstat says it's a dangling symlink, reject rather than following blindly on write.
        if (typeof fsImpl.lstatSync === "function") {
          try {
            if (fsImpl.lstatSync(resolved).isSymbolicLink()) throw new Error("symlink target not allowed");
          } catch (lerr) {
            if (lerr.message === "symlink target not allowed") throw lerr;
          }
        }
        throw err;
      }
      // Target does not exist yet (e.g. Save As or creating sibling .xopp): check for dangling symlink.
      if (typeof fsImpl.lstatSync === "function") {
        try {
          if (fsImpl.lstatSync(resolved).isSymbolicLink()) throw new Error("symlink target not allowed");
        } catch (lerr) {
          if (lerr.message === "symlink target not allowed") throw lerr;
        }
      }
      // Resolve the nearest existing parent directory to defeat directory symlink escapes.
      const tail = [];
      let cur = resolved;
      while (true) {
        const parent = pathMod.dirname(cur);
        if (parent === cur) break;
        tail.unshift(pathMod.basename(cur));
        cur = parent;
        try {
          const realParent = fsImpl.realpathSync(cur);
          canonical = pathMod.join(realParent, ...tail);
          break;
        } catch (perr) {
          if (!perr || perr.code !== "ENOENT") break;
        }
      }
    }
  }

  const ext = pathMod.extname(canonical).toLowerCase();
  if (ext !== ".pdf" && ext !== ".xopp") {
    throw new Error("only .pdf and .xopp files");
  }
  return {
    path: canonical,
    key: platform === "win32" ? canonical.toLowerCase() : canonical,
    ext,
  };
}

/** Per-window store of authorized document paths and their exact supported sibling .xopp targets. */
function createFileGrantStore(opts = {}) {
  const grants = new Set();

  function addKey(rawPath) {
    const c = canonicalizeDocPath(rawPath, opts);
    grants.add(c.key);
    return c;
  }

  function grant(rawPath) {
    const c = addKey(rawPath);
    if (c.ext === ".pdf") {
      // Explicitly authorize only the two supported sibling .xopp files for this PDF.
      const baseXopp = c.path.replace(/\.pdf$/i, ".xopp");
      const fullXopp = c.path + ".xopp";
      try { addKey(baseXopp); } catch {}
      try { addKey(fullXopp); } catch {}
    }
    return c.path;
  }

  function grantMany(list) {
    const out = [];
    if (!Array.isArray(list)) return out;
    for (const p of list) {
      try { out.push(grant(p)); } catch {}
    }
    return out;
  }

  function authorize(rawPath) {
    const c = canonicalizeDocPath(rawPath, opts);
    if (!grants.has(c.key)) {
      throw new Error("file access not granted");
    }
    return c.path;
  }

  function isGranted(rawPath) {
    try { authorize(rawPath); return true; } catch { return false; }
  }

  return { grant, grantMany, authorize, isGranted, grants };
}

function loadPersistedGrants(filePath, fsImpl = fs) {
  try {
    const parsed = JSON.parse(fsImpl.readFileSync(filePath, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function savePersistedGrants(filePath, newPaths, fsImpl = fs, maxItems = 200) {
  if (!Array.isArray(newPaths) || !newPaths.length) return;
  const existing = loadPersistedGrants(filePath, fsImpl);
  const merged = [...existing];
  const seen = new Set(existing);
  for (const p of newPaths) {
    if (typeof p !== "string" || !p || seen.has(p)) continue;
    seen.add(p);
    merged.push(p);
  }
  const trimmed = merged.slice(-maxItems);
  try {
    fsImpl.mkdirSync(path.dirname(filePath), { recursive: true });
    fsImpl.writeFileSync(filePath, JSON.stringify(trimmed, null, 2));
  } catch {}
}

// ---------------------------------------------------------------- INK-SEC-003 & INK-SEC-004: AI credentials & transport

function isLoopbackHost(hostname) {
  if (typeof hostname !== "string" || !hostname) return false;
  const h = hostname.toLowerCase();
  if (h === "localhost" || h === "::1" || h === "[::1]") return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!ipv4) return false;
  const parts = ipv4.slice(1).map(Number);
  return parts.every((n) => n >= 0 && n <= 255) && parts[0] === 127;
}

/**
 * Validate an OpenAI-compatible API base URL.
 * Requires https:// for remote servers; permits http:// ONLY for validated loopback addresses.
 */
function validateAiBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("API base URL is required");
  }
  let u;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid API base URL");
  }
  if (u.username || u.password) {
    throw new Error("API base URL must not include embedded credentials");
  }
  if (u.protocol === "https:") {
    if (!u.hostname) throw new Error("Invalid API base URL");
    return u.href.replace(/\/+$/, "");
  }
  if (u.protocol === "http:") {
    if (!isLoopbackHost(u.hostname)) {
      throw new Error("Remote API endpoints must use https:// (http:// is allowed only for localhost / 127.0.0.1 / [::1])");
    }
    return u.href.replace(/\/+$/, "");
  }
  throw new Error("API base URL must use https:// (or http:// on localhost)");
}

/**
 * OS-backed encrypted secret store for desktop API keys.
 * Checks Linux secret-store backend so basic_text/unknown is never treated as protected storage.
 */
function createSecretStore({ safeStorage, filePath, platform = process.platform, fsImpl = fs }) {
  let memoryKey = "";

  function backendName() {
    if (!safeStorage) return "unavailable";
    if (platform === "linux" && typeof safeStorage.getSelectedStorageBackend === "function") {
      try { return String(safeStorage.getSelectedStorageBackend() || "unknown"); } catch { return "unknown"; }
    }
    return safeStorage.isEncryptionAvailable?.() ? (platform === "win32" ? "dpapi" : platform === "darwin" ? "keychain" : "os") : "unavailable";
  }

  function isProtectedAvailable() {
    if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== "function") return false;
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (platform === "linux") {
      const b = backendName();
      if (b === "basic_text" || b === "unknown" || b === "unavailable") return false;
    }
    return true;
  }

  function readEncryptedFile() {
    try {
      const raw = JSON.parse(fsImpl.readFileSync(filePath, "utf8"));
      if (!raw || typeof raw.enc !== "string" || !raw.enc) return "";
      if (!isProtectedAvailable()) return "";
      return safeStorage.decryptString(Buffer.from(raw.enc, "base64"));
    } catch {
      return "";
    }
  }

  function getKey() {
    if (memoryKey) return memoryKey;
    const disk = readEncryptedFile();
    if (disk) memoryKey = disk;
    return disk;
  }

  function status() {
    const prot = isProtectedAvailable();
    const backend = backendName();
    let hasKey = !!memoryKey;
    let persisted = false;
    if (!hasKey && prot) {
      const disk = readEncryptedFile();
      if (disk) { memoryKey = disk; hasKey = true; persisted = true; }
    } else if (hasKey && prot) {
      persisted = fsImpl.existsSync ? fsImpl.existsSync(filePath) : false;
    }
    return { hasKey, protected: prot, persisted, backend };
  }

  function setKey(rawKey) {
    const key = typeof rawKey === "string" ? rawKey.trim() : "";
    const prot = isProtectedAvailable();
    const backend = backendName();
    if (!key) {
      memoryKey = "";
      try { fsImpl.unlinkSync(filePath); } catch {}
      return { hasKey: false, protected: prot, persisted: false, backend };
    }
    if (!prot) {
      // Never silently write plaintext to disk or falsely claim OS protection.
      memoryKey = key;
      return {
        hasKey: true,
        protected: false,
        persisted: false,
        backend,
        note: `OS encrypted storage is unavailable (backend: ${backend}). Key kept in memory for this session only.`,
      };
    }
    const enc = safeStorage.encryptString(key).toString("base64");
    fsImpl.mkdirSync(path.dirname(filePath), { recursive: true });
    fsImpl.writeFileSync(filePath, JSON.stringify({ v: 1, backend, enc }), { mode: 0o600 });
    try { fsImpl.chmodSync?.(filePath, 0o600); } catch {}
    memoryKey = key;
    return { hasKey: true, protected: true, persisted: true, backend };
  }

  function deleteKey() {
    return setKey("");
  }

  return { status, setKey, deleteKey, getKey, isProtectedAvailable, backendName };
}

function redactSecret(msg, secret) {
  const s = String(msg || "");
  if (!secret || secret.length < 4) return s;
  return s.split(secret).join("[REDACTED]");
}

async function aiErrorMessage(res, secret) {
  let msg = `HTTP ${res.status}`;
  try {
    const j = await res.json();
    msg = j?.error?.message || j?.message || msg;
    if (j?.error?.metadata?.raw) msg += ` — ${String(j.error.metadata.raw).slice(0, 200)}`;
  } catch {}
  if (res.status === 401) msg += " (check the API key in AI settings)";
  if (res.status === 402) msg += " (out of OpenRouter credit — pick a :free model or add credit)";
  if (res.status === 429) msg += " (rate limited — wait a bit or pick another model)";
  return redactSecret(msg, secret);
}

/** Main-process AI provider client: validates transport and attaches stored key without exposing it to the renderer. */
function createMainAiClient({ secretStore, fetchImpl }) {
  const doFetch = (...a) => (fetchImpl || globalThis.fetch)(...a);

  async function listModels(baseUrl, overrideKey = "") {
    const cleanBase = validateAiBaseUrl(baseUrl);
    const key = typeof overrideKey === "string" && overrideKey.trim() ? overrideKey.trim() : secretStore.getKey();
    const headers = key ? { Authorization: `Bearer ${key}` } : {};
    const res = await doFetch(cleanBase + "/models", { headers });
    if (!res.ok) throw new Error(await aiErrorMessage(res, key));
    const j = await res.json();
    return (j.data || []).map((m) => ({
      id: m.id,
      name: m.name || m.id,
      free: /:free$/.test(m.id) || (m.pricing && +m.pricing.prompt === 0 && +m.pricing.completion === 0),
      vision: (m.architecture?.input_modalities || []).includes("image") || /vision|gemini|gpt-4o|claude/i.test(m.id),
      context: m.context_length || 0,
    })).sort((a, b) => a.id.localeCompare(b.id));
  }

  async function streamChat({ baseUrl, model, messages, temperature = 0.3, signal, onChunk }) {
    const cleanBase = validateAiBaseUrl(baseUrl);
    if (typeof model !== "string" || !model.trim()) throw new Error("model is required");
    if (!Array.isArray(messages)) throw new Error("messages must be an array");
    const key = secretStore.getKey();
    const headers = { "Content-Type": "application/json", "X-Title": "Inkwell PDF" };
    if (key) headers.Authorization = `Bearer ${key}`;
    const res = await doFetch(cleanBase + "/chat/completions", {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({ model: model.trim(), messages, stream: true, temperature: Number(temperature) || 0 }),
    });
    if (!res.ok) throw new Error(await aiErrorMessage(res, key));
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = dec.decode(value, { stream: true });
      if (chunk) onChunk?.(chunk);
    }
    const tail = dec.decode();
    if (tail) onChunk?.(tail);
  }

  return { listModels, streamChat };
}

// ---------------------------------------------------------------- INK-SEC-007: Restrictive desktop CSP

const DESKTOP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: data:",
  "font-src 'self' data: blob:",
  "connect-src 'self' blob: data:",
  "object-src 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

/** Attach restrictive CSP and nosniff headers to Electron app:// protocol responses. */
function withDesktopSecurityHeaders(res) {
  const headers = new Headers(res.headers);
  headers.set("Content-Security-Policy", DESKTOP_CSP);
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

module.exports = {
  VIEWER_ORIGIN,
  TRUSTED_AI_ORIGINS,
  DESKTOP_CSP,
  parseHttpsOrigin,
  isTrustedAiOrigin,
  isAllowedWebNavUrl,
  resolveTrustedPermissionOrigin,
  normalizeMediaTypes,
  describePermission,
  createWebPermissionPolicy,
  createViewerPermissionPolicy,
  verifyIpcSender,
  canonicalizeDocPath,
  createFileGrantStore,
  loadPersistedGrants,
  savePersistedGrants,
  isLoopbackHost,
  validateAiBaseUrl,
  createSecretStore,
  createMainAiClient,
  withDesktopSecurityHeaders,
};
