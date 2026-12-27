// Inkwell PDF desktop app: the extension's viewer in an Electron window, plus file access.
// Chromium (the engine of Chrome and Brave) runs the page, so text selection and the AI
// websites behave as they do in the browser. The page may only read and write .pdf and
// .xopp files, by absolute path.
"use strict";

const { app, BrowserWindow, WebContentsView, Menu, ClipboardItem, clipboard, dialog, ipcMain, nativeTheme, net, protocol, safeStorage, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { execFile, execFileSync } = require("node:child_process");
const { pathToFileURL, fileURLToPath } = require("node:url");
const security = require("./security.cjs");

const DIST = path.join(__dirname, "..", "dist");
const ICON = path.join(__dirname, "icon.png");
const BRIDGE = fs.readFileSync(path.join(__dirname, "web-bridge.js"), "utf8");

// Settings live in ~/.config/inkwell-pdf (the same folder as the open-mode file).
app.setName("inkwell-pdf");
app.setPath("userData", path.join(app.getPath("appData"), "inkwell-pdf"));

// Gemini streams its answers over one long-lived request. Over QUIC (HTTP/3) the answer often
// never arrived on that stream until it reconnected 60 s later ("stuck", then "slow");
// over HTTP/2 it streams at once (tested 2026-11-30 with a signed-in account).
app.commandLine.appendSwitch("disable-quic");

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

// ---------------------------------------------------------------- files

function checked(p) {
  if (typeof p !== "string" || !path.isAbsolute(p)) throw new Error("path must be absolute");
  const ext = path.extname(p).toLowerCase();
  if (ext !== ".pdf" && ext !== ".xopp") throw new Error("only .pdf and .xopp files");
  return p;
}
const isDocPath = (p) => { try { checked(p); return true; } catch { return false; } };

/** Write next to the target, then rename over it, so a crash never leaves half a PDF. */
function writeAtomic(target, data) {
  const tmp = path.join(path.dirname(target), `.inkwell-${process.pid}-${Date.now()}${Math.random().toString(36).slice(2, 8)}.tmp`);
  try {
    const fd = fs.openSync(tmp, "w");
    try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.chmodSync(tmp, fs.statSync(target).mode & 0o7777); } catch {}
    fs.renameSync(tmp, target);
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
    // Some folders (network or FAT/NTFS mounts) refuse the rename: write in place instead.
    const fd = fs.openSync(target, "w");
    try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
}

/** PDFs named on a command line (file manager "Open with"). */
function argFiles(argv, cwd) {
  const out = [];
  for (let a of argv) {
    if (a.startsWith("-")) continue;
    if (a.startsWith("file://")) { try { a = fileURLToPath(a); } catch { continue; } }
    a = path.resolve(cwd || process.cwd(), a);
    try { a = fs.realpathSync(a); } catch {}
    if (isDocPath(a)) out.push(a);
  }
  return out;
}
const ownArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2);

// ---- Several PDFs: tabs in one window, or one window each ("tab", "window" or "replace").
// The choice sits in a small file, as before, so a new launch knows it before any window exists.
const openModeFile = () => path.join(app.getPath("appData"), "inkwell-pdf", "open-mode");
const grantedFilesStore = () => path.join(app.getPath("userData"), "granted-files.json");
function openMode() {
  try {
    const m = fs.readFileSync(openModeFile(), "utf8").trim();
    if (["tab", "window", "replace"].includes(m)) return m;
  } catch {}
  return "tab";
}

// ---------------------------------------------------------------- windows

/** Per window: the files it was opened with, its web views (one per PDF tab) and the one in use. */
const wins = new Map(); // webContents.id → { win, files, views: Map(id → WebContentsView), cur }
let lastFocused = null;

function grantWindowFiles(st, paths, persist = true) {
  if (!st || !Array.isArray(paths) || !paths.length) return [];
  const added = st.grants.grantMany(paths);
  if (persist && added.length) security.savePersistedGrants(grantedFilesStore(), added);
  return added;
}

function createWindow(files = []) {
  const win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 640, minHeight: 420,
    title: "Reefora PDF", icon: ICON, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1f2024" : "#f4f4f6",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false,
    },
  });
  const id = win.webContents.id;
  const grants = security.createFileGrantStore();
  grants.grantMany(security.loadPersistedGrants(grantedFilesStore()));
  const st = { win, files: [], grants, views: new Map(), cur: "web" };
  st.files = grantWindowFiles(st, files, true);
  wins.set(id, st);
  lastFocused = win;
  win.on("focus", () => { lastFocused = win; });
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    for (const [k, ac] of aiStreams) {
      if (k.startsWith(`${id}:`)) { ac.abort(); aiStreams.delete(k); }
    }
    wins.delete(id);
    if (lastFocused === win) lastFocused = null;
  });
  // The viewer itself never navigates away; links go to the browser.
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("app://inkwell/")) { e.preventDefault(); openExternal(url); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: "deny" }; });
  win.webContents.on("context-menu", (_e, p) => editMenu(win.webContents, p, true));
  win.loadURL("app://inkwell/viewer.html");
  return win;
}

const stOf = (e) => wins.get(e.sender.id);

function openExternal(url) {
  if (/^(https?:|mailto:)/i.test(String(url))) shell.openExternal(url).catch(() => {});
}

/** Cut / Copy / Paste for text fields and selected text (Chromium shows no menu by itself). */
function editMenu(wc, p, onlyEditable) {
  const sel = !!p.selectionText?.trim();
  if (!p.isEditable && (onlyEditable || !sel)) return;
  const items = [];
  if (p.isEditable) items.push({ role: "cut", enabled: p.editFlags.canCut });
  if (p.isEditable || sel) items.push({ role: "copy", enabled: p.editFlags.canCopy });
  if (p.isEditable) items.push({ role: "paste", enabled: p.editFlags.canPaste }, { type: "separator" }, { role: "selectAll" });
  if (!onlyEditable && p.linkURL && /^https?:/.test(p.linkURL)) {
    items.push({ type: "separator" }, { label: "Open link in browser", click: () => openExternal(p.linkURL) });
  }
  if (items.length) Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(wc) || undefined });
}

// ---------------------------------------------------------------- Web AI panel
// One web view per PDF tab ("web", "web-2", ...), laid over the sidebar's Web tab, so switching
// tabs never reloads a chat. The page says which one is in use; the others stay alive, hidden.

const webLabelOk = (id) => typeof id === "string" && /^web[A-Za-z0-9-]{0,36}$/.test(id);
let webSession = null;
const chromeUA = () => app.userAgentFallback.replace(/\s(inkwell-pdf|Electron)\/\S+/g, "");
const FIREFOX_UA = `Mozilla/5.0 (${process.platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64"}; rv:140.0) Gecko/20100101 Firefox/140.0`;
const SIGN_IN_URLS = ["https://accounts.google.com/*", "https://accounts.youtube.com/*"];
const isSignIn = (u) => /^https:\/\/accounts\.(google|youtube)\.com\//.test(u);
function chatSession() {
  if (webSession) return webSession;
  webSession = session.fromPartition("persist:web");
  // Chrome's own user agent (without "Electron" and the app name), so sites treat it as Chrome.
  webSession.setUserAgent(chromeUA());
  // Google refuses sign-in from embedded Chromium ("This browser or app may not be secure").
  // Its sign-in pages get a Firefox identity instead: Firefox's user agent and no Chromium
  // client hints. The chat sites themselves still see Chrome.
  webSession.webRequest.onBeforeSendHeaders({ urls: SIGN_IN_URLS }, (d, cb) => {
    const h = d.requestHeaders;
    for (const k of Object.keys(h)) if (/^sec-ch-ua/i.test(k)) delete h[k];
    h["User-Agent"] = FIREFOX_UA;
    cb({ requestHeaders: h });
  });
  const policy = security.createWebPermissionPolicy({
    askConsent: async ({ wc, origin, label }) => {
      const parent = BrowserWindow.fromWebContents(wc) || lastFocused || BrowserWindow.getAllWindows()[0];
      if (!parent || parent.isDestroyed()) return false;
      const res = await dialog.showMessageBox(parent, {
        type: "question",
        buttons: ["Deny", "Allow for this session"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: "Permission request",
        message: `${origin} wants to access ${label}.`,
        detail: "This applies only to the current Reefora PDF session. Click Deny if you did not expect this request.",
      });
      return res.response === 1;
    },
  });
  webSession.setPermissionCheckHandler(policy.checkHandler);
  webSession.setPermissionRequestHandler(policy.requestHandler);
  return webSession;
}

function placeView(view, r, visible) {
  if (!view) return;
  view.setBounds({ x: Math.round(r.x), y: Math.round(r.y), width: Math.max(1, Math.round(r.w)), height: Math.max(1, Math.round(r.h)) });
  view.setVisible(!!visible);
}

function makeView(st, id, url) {
  const view = new WebContentsView({
    webPreferences: { session: chatSession(), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  const wc = view.webContents;
  // window.__inkwell: puts text into the prompt box or attaches the PDF. It never presses Send.
  wc.on("dom-ready", () => {
    if (security.isTrustedAiOrigin(wc.getURL())) wc.executeJavaScript(BRIDGE).catch(() => {});
  });
  const guard = (e, u, isMainFrame) => {
    if (u.startsWith("inkwell:")) {
      e.preventDefault();
      if (/^inkwell:\/\/save/.test(u) && security.isTrustedAiOrigin(wc.getURL()) && !st.win.isDestroyed()) {
        st.win.webContents.send("web-save");
      }
      return;
    }
    if (!security.isAllowedWebNavUrl(u, isMainFrame)) e.preventDefault();
  };
  wc.on("will-navigate", (e, u) => guard(e, u, true));
  // The sign-in page's own scripts see Firefox too (see chatSession).
  wc.on("did-start-navigation", (d) => {
    if (d.isMainFrame && !d.isSameDocument) wc.setUserAgent(isSignIn(d.url) ? FIREFOX_UA : chromeUA());
  });
  wc.on("will-frame-navigate", (e) => guard(e, e.url, !!e.isMainFrame));
  // Links that want a new tab open in the normal browser.
  wc.setWindowOpenHandler(({ url: u }) => { openExternal(u); return { action: "deny" }; });
  wc.on("context-menu", (_e, p) => editMenu(wc, p, false));
  st.win.contentView.addChildView(view);
  st.views.set(id, view);
  wc.loadURL(url).catch(() => {});
  return view;
}

const https = (u) => {
  const x = new URL(u);
  if (x.protocol !== "https:") throw new Error("only https sites");
  if (!security.isTrustedAiOrigin(x.href)) throw new Error("unsupported web AI site");
  return x.href;
};

// ---------------------------------------------------------------- page → app calls

function handle(name, fn) {
  ipcMain.handle(name, (e, ...a) => {
    security.verifyIpcSender(e, wins);
    return fn(e, ...a);
  });
}

ipcMain.on("grant_drop", (e, paths) => {
  try {
    const st = security.verifyIpcSender(e, wins);
    grantWindowFiles(st, Array.isArray(paths) ? paths : [], true);
    e.returnValue = true;
  } catch {
    e.returnValue = false;
  }
});

handle("read_file", (e, p) => fs.promises.readFile(stOf(e).grants.authorize(p)));
handle("request_file_grant", async (e, p) => {
  const st = stOf(e);
  const c = security.canonicalizeDocPath(p);
  if (st.grants.isGranted(c.path)) return true;
  if (!fs.existsSync(c.path)) throw new Error("file not found");
  const r = await dialog.showMessageBox(st.win, {
    type: "question",
    buttons: ["Cancel", "Allow"],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
    title: "Open file",
    message: `Allow Reefora PDF to open "${path.basename(c.path)}"?`,
    detail: c.path,
  });
  if (r.response !== 1) return false;
  grantWindowFiles(st, [c.path], true);
  return true;
});
handle("file_size", (e, p) => { try { return fs.statSync(stOf(e).grants.authorize(p)).size; } catch { return null; } });
handle("write_file", (e, p, bytes, expect) => {
  const target = stOf(e).grants.authorize(p);
  const dir = path.dirname(target);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`folder not found: ${dir}`);
  if (expect != null) {
    try { if (fs.statSync(target).size !== Number(expect)) throw new Error("changed on disk"); }
    catch (err) { if (err.message === "changed on disk") throw err; }
  }
  writeAtomic(target, Buffer.from(bytes));
});
const deviceCount = require("./device-count.cjs").create({ file: path.join(app.getPath("userData"), "device-count.json"), version: app.getVersion() });
handle("count_device", (_e, on) => {
  if (typeof on === "boolean") deviceCount.setEnabled(on);
  return deviceCount.enabled();
});

const updater = require("./update.cjs").create({
  file: path.join(app.getPath("userData"), "update.json"),
  version: process.env.REEFORA_UPDATE_FROM || app.getVersion(), // an old version there shows the pop-up for a test
  canInstall: () => process.platform === "win32" ? app.isPackaged : process.platform === "linux" && app.isPackaged && !process.env.FLATPAK_ID && /^\/(opt|usr)\//.test(process.execPath) && fs.existsSync("/usr/bin/apt-get"),
});
let updateLooked = false; // one window asks at start, not every one
handle("update_check", (_e, asked) => {
  if (asked !== true && updateLooked) return null;
  updateLooked = true;
  return updater.check(asked === true);
});
handle("update_install", async (e) => {
  const result = await updater.install((percent) => { if (!e.sender.isDestroyed()) e.sender.send("update-progress", percent); });
  if (result === "setup") {
    // The setup replaces the app's files, so it starts when the app has closed. A page that still
    // saves a PDF stops the closing once: try again until it is done.
    app.once("quit", () => updater.runSetup());
    setTimeout(() => app.quit(), 1200);
    setInterval(() => app.quit(), 2500);
  }
  return result;
});
handle("update_skip", () => updater.skip());
handle("update_daily", (_e, on) => {
  if (typeof on === "boolean") updater.setEnabled(on);
  return updater.enabled();
});
handle("update_restart", () => { app.relaunch(); app.quit(); });

const shareFile = require("./share.cjs").create({ dir: path.join(app.getPath("userData"), "share"), clipboard, ClipboardItem, shell });
handle("share_file", (_e, name, bytes, how) => shareFile(name, bytes, how));
handle("startup_files", (e) => stOf(e)?.files || []);
handle("set_open_mode", (_e, mode) => {
  if (!["tab", "window", "replace"].includes(mode)) throw new Error("unknown mode");
  fs.mkdirSync(path.dirname(openModeFile()), { recursive: true });
  fs.writeFileSync(openModeFile(), mode);
});
handle("new_window", (e, paths) => {
  const st = stOf(e);
  const allowed = (Array.isArray(paths) ? paths : []).filter((p) => st.grants.isGranted(p));
  createWindow(allowed);
});
handle("open_external", (_e, url) => {
  if (!/^(https?:\/\/|mailto:)/.test(String(url))) throw new Error("only web links");
  return shell.openExternal(url);
});
handle("pick_open", async (e) => {
  const st = stOf(e);
  const r = await dialog.showOpenDialog(st.win, {
    properties: ["openFile", "multiSelections"], filters: [{ name: "PDF or Xournal++ notes", extensions: ["pdf", "xopp"] }],
  });
  return r.canceled ? [] : grantWindowFiles(st, r.filePaths, true);
});
handle("pick_save", async (e, name, ext, startPath) => {
  const st = stOf(e);
  const cleanExt = String(ext || "").toLowerCase();
  if (cleanExt !== "pdf" && cleanExt !== "xopp") throw new Error("only .pdf and .xopp files");
  const dir = startPath && st.grants.isGranted(startPath) ? path.dirname(startPath) : app.getPath("documents");
  const safeName = path.basename(String(name || ""));
  const r = await dialog.showSaveDialog(st.win, {
    defaultPath: path.join(dir, safeName), filters: [{ name: cleanExt.toUpperCase(), extensions: [cleanExt] }],
  });
  if (r.canceled || !r.filePath) return null;
  const out = new RegExp(`\\.${cleanExt}$`, "i").test(r.filePath) ? r.filePath : `${r.filePath}.${cleanExt}`;
  grantWindowFiles(st, [out], true);
  return out;
});

// Fonts: the installed families (fontconfig) and their files, embedded into saved PDFs.
const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { maxBuffer: 8 << 20 }, (err, out) => res(err ? "" : String(out))));
// Windows has no fontconfig: the registry lists each font as "Family Style (TrueType)" -> file.
async function winFonts() {
  const dirs = { HKLM: path.join(process.env.WINDIR || "C:\\Windows", "Fonts"), HKCU: path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Windows", "Fonts") };
  const list = [];
  for (const hive of ["HKLM", "HKCU"]) {
    const out = await run("reg", ["query", `${hive}\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts`]);
    for (const line of out.split(/\r?\n/)) {
      const m = /^\s+(.+?)\s+REG_SZ\s+(.+?)\s*$/.exec(line);
      if (!m) continue;
      const name = m[1].replace(/\s*\((TrueType|OpenType)\)$/i, "");
      const file = path.isAbsolute(m[2]) ? m[2] : path.join(dirs[hive], m[2]);
      for (const face of name.split(" & ")) list.push({ face: face.trim(), file });
    }
  }
  return list;
}
const STYLE = /\s+(Regular|Bold Italic|Bold Oblique|Italic|Oblique|Bold)$/i;
handle("list_fonts", async () => {
  if (process.platform === "win32") {
    const fams = [...new Set((await winFonts()).map((f) => f.face.replace(STYLE, "")))];
    return fams.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }
  const out = await run("fc-list", ["--format", "%{family[0]}\\n", ":"]);
  const v = [...new Set(out.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith(".")))];
  return v.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
});
handle("font_file", async (_e, family, bold, italic) => {
  if (!family || /[\0:\n]/.test(family)) throw new Error("bad font name");
  if (process.platform === "win32") {
    const want = (family + (bold && italic ? " Bold Italic" : bold ? " Bold" : italic ? " Italic" : "")).toLowerCase();
    const all = (await winFonts()).filter((f) => /\.(ttf|otf)$/i.test(f.file));
    const hit = all.find((f) => f.face.toLowerCase() === want)
      || all.find((f) => f.face.replace(STYLE, "").toLowerCase() === family.toLowerCase() && (!bold && !italic ? !STYLE.test(f.face) || /Regular$/i.test(f.face) : false))
      || all.find((f) => f.face.toLowerCase() === family.toLowerCase());
    if (!hit) throw new Error("font not installed");
    return fs.promises.readFile(hit.file);
  }
  const pattern = `${family.replace(/-/g, "\\-")}:weight=${bold ? 200 : 80}:slant=${italic ? 100 : 0}`;
  const [file = "", fams = "", index = "0"] = (await run("fc-match", ["--format", "%{file}\\n%{family}\\n%{index}", pattern])).split("\n");
  if (!fams.split(",").some((f) => f.trim().toLowerCase() === family.toLowerCase())) throw new Error("font not installed");
  const ext = path.extname(file).toLowerCase();
  if (index !== "0" || ![".ttf", ".otf"].includes(ext)) throw new Error("font file type not supported");
  return fs.promises.readFile(file);
});

// Read aloud: Piper offline voices (downloaded when the user asks for one).
const piper = require("./piper.cjs").create({ app, net, dialog });
handle("piper_status", () => piper.status());
const progress = (e) => (p) => { if (!e.sender.isDestroyed()) e.sender.send("piper-progress", p); };
handle("piper_install", (e, id) => piper.install(String(id), progress(e)));
handle("piper_program", (e) => piper.installProgram(progress(e)));
handle("piper_check", (e) => piper.checkUpdates(progress(e)));
handle("piper_import", (e) => piper.importFiles(BrowserWindow.fromWebContents(e.sender)));
handle("piper_remove", (_e, id) => piper.remove(String(id)));
handle("piper_remove_all", () => piper.removeAll());
handle("piper_speak", (_e, id, text, rate) => piper.speak(String(id), String(text), rate));
handle("piper_stop", () => piper.stop());
app.on("will-quit", () => piper.cleanup());

// Encrypted AI API credentials and main-process AI requests (raw key never leaves main process).
const secretStore = security.createSecretStore({
  safeStorage,
  filePath: path.join(app.getPath("userData"), "ai-secret.json"),
});
const aiClient = security.createMainAiClient({ secretStore, fetchImpl: (...a) => net.fetch(...a) });
const aiStreams = new Map(); // `${senderId}:${reqId}` -> AbortController

handle("ai_key_status", () => secretStore.status());
handle("ai_key_set", (_e, key) => secretStore.setKey(typeof key === "string" ? key : ""));
handle("ai_list_models", (_e, baseUrl, overrideKey) => aiClient.listModels(baseUrl, overrideKey));
handle("ai_chat_start", async (e, reqId, opts) => {
  const rid = String(reqId || "");
  if (!rid || rid.length > 64) throw new Error("bad request id");
  const key = `${e.sender.id}:${rid}`;
  const ac = new AbortController();
  aiStreams.set(key, ac);
  const send = (payload) => { if (!e.sender.isDestroyed()) e.sender.send("ai-chat-event", { id: rid, ...payload }); };
  try {
    await aiClient.streamChat({
      baseUrl: opts?.baseUrl,
      model: opts?.model,
      messages: opts?.messages,
      temperature: opts?.temperature,
      signal: ac.signal,
      onChunk: (data) => send({ type: "chunk", data }),
    });
    send({ type: "done" });
  } catch (err) {
    if (err?.name === "AbortError" || ac.signal.aborted) {
      send({ type: "abort" });
    } else {
      send({ type: "error", message: err?.message || String(err) });
      throw err;
    }
  } finally {
    aiStreams.delete(key);
  }
});
handle("ai_chat_abort", (e, reqId) => {
  const key = `${e.sender.id}:${String(reqId || "")}`;
  const ac = aiStreams.get(key);
  if (ac) { ac.abort(); aiStreams.delete(key); }
});

// The app's own glass choice, in the file Reefora Settings edits too. `values`
// changes some of them; null follows the global look.
const LOOK_VALUES = { effect: /^(OFF|SOFT|STRONG)$/, style: /^PLANNER$/, lumina: /^(CALM|COLOURFUL)$/,
  "lumina-colours": /^(AURORA|SUNSET|OCEAN|CANDY|FOREST|BLUSH|ACCENT|CUSTOM)$/, "lumina-colour": /^#[0-9a-f]{6}$/i };
handle("set_look", (e, values) => {
  if (!stOf(e)) throw new Error("bad window");
  const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(app.getPath("home"), ".config"), "harbor");
  const file = path.join(dir, "glass-inkwell-pdf");
  let text = "global\n";
  if (values) {
    const m = new Map();
    let old = ""; try { old = fs.readFileSync(file, "utf8"); } catch { /* first choice */ }
    for (const line of old.split("\n")) { const i = line.indexOf("="); if (i > 0) m.set(line.slice(0, i).trim(), line.slice(i + 1).trim()); }
    for (const [k, v] of Object.entries(values)) {
      if (!Object.hasOwn(LOOK_VALUES, k) || !LOOK_VALUES[k].test(String(v))) throw new Error("bad look value");
      m.set(k, String(v));
    }
    text = [...m].map(([k, v]) => `${k}=${v}\n`).join("");
  }
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
});

// The desktop look: GNOME's light/dark and accent, and Reefora Settings' glass
// (~/.config/harbor/glass-inkwell-pdf, else glass; no key=value lines means glass-global).
handle("look", () => {
  const gs = (key) => { try { return execFileSync("gsettings", ["get", "org.gnome.desktop.interface", key], { encoding: "utf8" }).trim().replace(/^'|'$/g, ""); } catch { return ""; } };
  const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(app.getPath("home"), ".config"), "harbor");
  const read = (n) => { try { return fs.readFileSync(path.join(dir, n), "utf8"); } catch { return null; } };
  const own = read("glass-inkwell-pdf") || "";
  let text = own.includes("=") ? own : read("glass") ?? "";
  if (!text.includes("=")) text = read("glass-global") || "";
  const m = { _own: own.includes("=") ? "1" : "0" };
  for (const line of text.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) m[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const scheme = gs("color-scheme");
  m._dark = (scheme ? scheme.includes("dark") : nativeTheme.shouldUseDarkColors) ? "1" : "0";
  m._accent = gs("accent-color");
  return m;
});

// Web panel
handle("web_use", (e, id) => {
  const st = stOf(e);
  if (!st || !webLabelOk(id)) throw new Error("bad id");
  st.cur = id;
  for (const [vid, v] of st.views) if (vid !== id) v.setVisible(false);
});
handle("web_close", (e, id) => {
  const st = stOf(e);
  if (!st || !webLabelOk(id)) throw new Error("bad id");
  const v = st.views.get(id);
  if (!v) return;
  st.views.delete(id);
  st.win.contentView.removeChildView(v);
  v.webContents.close();
});
handle("web_open", (e, url, r) => {
  const st = stOf(e);
  if (!st) return;
  const u = https(url);
  let v = st.views.get(st.cur);
  if (v) v.webContents.loadURL(u).catch(() => {});
  else v = makeView(st, st.cur, u);
  placeView(v, r, true);
});
handle("web_place", (e, r, visible) => { const st = stOf(e); placeView(st?.views.get(st.cur), r, visible); });
handle("web_url", (e) => { const st = stOf(e); return st?.views.get(st.cur)?.webContents.getURL() || null; });
handle("web_eval", async (e, js) => {
  const st = stOf(e);
  const v = st?.views.get(st.cur);
  if (!v) throw new Error("the web panel is not open");
  const r = await Promise.race([
    v.webContents.executeJavaScript(String(js), true),
    new Promise((_, rej) => setTimeout(() => rej(new Error("the site did not answer")), 10000)),
  ]);
  return JSON.stringify(r ?? null);
});

// ---------------------------------------------------------------- settings from the old WebKit (Tauri) app
// Earlier versions kept settings, notes and the AI sites' logins in WebKit's storage
// (~/.local/share/com.hafij.inkwell). The first start reads them once (migrate-webkit.py,
// run with the system's WebKitGTK) and hands them to the page.
let oldData = null;
const importMark = () => path.join(app.getPath("userData"), "imported-webkit");
function loadOldData() {
  const base = path.join(app.getPath("home"), ".local", "share", "com.hafij.inkwell");
  if (fs.existsSync(importMark()) || !fs.existsSync(base)) return Promise.resolve();
  // Packed apps keep it outside the asar archive, where python3 can read it.
  const script = path.join(__dirname, "migrate-webkit.py").replace(/app\.asar([/\\])/, "app.asar.unpacked$1");
  return new Promise((res) => {
    execFile("python3", ["-I", script, base], { timeout: 25000, maxBuffer: 256 << 20 }, (err, out) => {
      if (!err) { try { oldData = JSON.parse(out); } catch {} }
      if (!oldData) fs.mkdirSync(app.getPath("userData"), { recursive: true }), fs.writeFileSync(importMark(), "failed\n");
      res();
    });
  });
}
async function importCookies() {
  const list = oldData?.cookies || [];
  const s = chatSession();
  for (const c of list) {
    const host = String(c.host || "").replace(/^\./, "");
    if (!host) continue;
    try {
      await s.cookies.set({
        url: `${c.secure ? "https" : "http"}://${host}${c.path || "/"}`,
        name: c.name, value: c.value, path: c.path || "/",
        domain: String(c.host).startsWith(".") ? c.host : undefined,
        secure: !!c.secure, httpOnly: !!c.httpOnly,
        expirationDate: c.expiry > 0 ? c.expiry : undefined,
        sameSite: ["no_restriction", "lax", "strict"][c.sameSite] || "unspecified",
      });
    } catch {}
  }
}
handle("take_import", () => {
  const d = oldData;
  oldData = null;
  if (!d) return null;
  return { ls: d.ls || {}, idb: d.idb || {} };
});
handle("import_done", () => {
  fs.mkdirSync(app.getPath("userData"), { recursive: true });
  fs.writeFileSync(importMark(), new Date().toISOString() + "\n");
});

// ---------------------------------------------------------------- start

const myFiles = argFiles(ownArgs(process.argv));
// Every launch goes to the first one, which decides: "tab" mode opens the files as tabs of its
// window; otherwise (or a launch without files, from the app menu) it opens a new window.
if (!app.requestSingleInstanceLock({ files: myFiles })) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv, cwd, extra) => {
    const files = Array.isArray(extra?.files) ? extra.files.filter(isDocPath) : argFiles(ownArgs(argv), cwd);
    const target = lastFocused && !lastFocused.isDestroyed() ? lastFocused : BrowserWindow.getAllWindows()[0];
    if (files.length && openMode() === "tab" && target) {
      if (target.isMinimized()) target.restore();
      target.focus();
      const granted = grantWindowFiles(wins.get(target.webContents.id), files, true);
      if (granted.length) target.webContents.send("open-paths", granted);
    } else {
      createWindow(files);
    }
  });
  app.on("window-all-closed", () => app.quit());
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    const viewerPolicy = security.createViewerPermissionPolicy();
    session.defaultSession.setPermissionCheckHandler(viewerPolicy.checkHandler);
    session.defaultSession.setPermissionRequestHandler(viewerPolicy.requestHandler);
    protocol.handle("app", async (req) => {
      const u = new URL(req.url);
      const rel = path.normalize(decodeURIComponent(u.pathname)).replace(/^([/\\])+/, "");
      const file = path.join(DIST, rel);
      if (u.host !== "inkwell" || !file.startsWith(DIST + path.sep)) return new Response("not found", { status: 404 });
      const res = await net.fetch(pathToFileURL(file).href);
      return security.withDesktopSecurityHeaders(res);
    });
    await loadOldData();
    await importCookies();
    createWindow(myFiles);
    deviceCount.start();
  });
}
