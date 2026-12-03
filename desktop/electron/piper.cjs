// Read aloud with Piper (offline neural voices, https://github.com/rhasspy/piper).
// The program and the voices are downloaded on request into ~/.local/share/inkwell-pdf/piper;
// voices can also be imported from .onnx files (with their .onnx.json next to them).
// One piper process per voice and speed stays running; each sentence is one line on its
// stdin, and piper answers with the path of the WAV file it wrote for that line.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFile } = require("node:child_process");

const WIN = process.platform === "win32";
const BIN_URL = WIN ? {
  x64: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip",
} : {
  x64: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz",
  arm64: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_aarch64.tar.gz",
};
const BIN_MB = 26;
// v1.0.0, not main: newer voices on main use multi-character phonemes that this Piper
// program (2023.11.14-2, the last standalone build) cannot read ("Phonemes must be one codepoint").
const VOICE_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/";
/** Voices known before the full list was fetched: id → [folder under VOICE_BASE, MB, language].
 *  All checked to work with this Piper program (single-character phonemes), 2026-12-01. */
const STARTER = {
  "ar_JO-kareem-medium": ["ar/ar_JO/kareem/medium/", 60, "Arabic (Jordan)"],
  "ca_ES-upc_ona-medium": ["ca/ca_ES/upc_ona/medium/", 60, "Catalan (Spain)"],
  "cs_CZ-jirka-medium": ["cs/cs_CZ/jirka/medium/", 60, "Czech (Czech Republic)"],
  "cy_GB-gwryw_gogleddol-medium": ["cy/cy_GB/gwryw_gogleddol/medium/", 61, "Welsh (Great Britain)"],
  "da_DK-talesyntese-medium": ["da/da_DK/talesyntese/medium/", 60, "Danish (Denmark)"],
  "de_DE-thorsten-medium": ["de/de_DE/thorsten/medium/", 60, "German (Germany)"],
  "de_DE-thorsten-high": ["de/de_DE/thorsten/high/", 109, "German (Germany)"],
  "el_GR-rapunzelina-low": ["el/el_GR/rapunzelina/low/", 60, "Greek (Greece)"],
  "en_GB-jenny_dioco-medium": ["en/en_GB/jenny_dioco/medium/", 60, "English (Great Britain)"],
  "en_GB-alan-medium": ["en/en_GB/alan/medium/", 60, "English (Great Britain)"],
  "en_GB-cori-high": ["en/en_GB/cori/high/", 109, "English (Great Britain)"],
  "en_US-amy-medium": ["en/en_US/amy/medium/", 60, "English (United States)"],
  "en_US-lessac-medium": ["en/en_US/lessac/medium/", 60, "English (United States)"],
  "en_US-ryan-high": ["en/en_US/ryan/high/", 115, "English (United States)"],
  "en_US-lessac-high": ["en/en_US/lessac/high/", 109, "English (United States)"],
  "es_AR-daniela-high": ["es/es_AR/daniela/high/", 109, "Spanish (Argentina)"],
  "es_ES-davefx-medium": ["es/es_ES/davefx/medium/", 60, "Spanish (Spain)"],
  "es_MX-claude-high": ["es/es_MX/claude/high/", 60, "Spanish (Mexico)"],
  "fa_IR-gyro-medium": ["fa/fa_IR/gyro/medium/", 60, "Farsi (Iran)"],
  "fi_FI-harri-medium": ["fi/fi_FI/harri/medium/", 60, "Finnish (Finland)"],
  "fr_FR-siwis-medium": ["fr/fr_FR/siwis/medium/", 60, "French (France)"],
  "hi_IN-priyamvada-medium": ["hi/hi_IN/priyamvada/medium/", 61, "Hindi (India)"],
  "hu_HU-anna-medium": ["hu/hu_HU/anna/medium/", 60, "Hungarian (Hungary)"],
  "is_IS-ugla-medium": ["is/is_IS/ugla/medium/", 73, "Icelandic (Iceland)"],
  "it_IT-paola-medium": ["it/it_IT/paola/medium/", 61, "Italian (Italy)"],
  "ka_GE-natia-medium": ["ka/ka_GE/natia/medium/", 60, "Georgian (Georgia)"],
  "kk_KZ-issai-high": ["kk/kk_KZ/issai/high/", 122, "Kazakh (Kazakhstan)"],
  "lb_LU-marylux-medium": ["lb/lb_LU/marylux/medium/", 60, "Luxembourgish (Luxembourg)"],
  "lv_LV-aivars-medium": ["lv/lv_LV/aivars/medium/", 61, "Latvian (Latvia)"],
  "ml_IN-meera-medium": ["ml/ml_IN/meera/medium/", 60, "Malayalam (India)"],
  "ne_NP-chitwan-medium": ["ne/ne_NP/chitwan/medium/", 60, "Nepali (Nepal)"],
  "nl_BE-nathalie-medium": ["nl/nl_BE/nathalie/medium/", 60, "Dutch (Belgium)"],
  "nl_NL-pim-medium": ["nl/nl_NL/pim/medium/", 61, "Dutch (Netherlands)"],
  "no_NO-talesyntese-medium": ["no/no_NO/talesyntese/medium/", 60, "Norwegian (Norway)"],
  "pl_PL-gosia-medium": ["pl/pl_PL/gosia/medium/", 60, "Polish (Poland)"],
  "pt_BR-faber-medium": ["pt/pt_BR/faber/medium/", 60, "Portuguese (Brazil)"],
  "pt_PT-tugão-medium": ["pt/pt_PT/tugão/medium/", 60, "Portuguese (Portugal)"],
  "ro_RO-mihai-medium": ["ro/ro_RO/mihai/medium/", 60, "Romanian (Romania)"],
  "ru_RU-irina-medium": ["ru/ru_RU/irina/medium/", 60, "Russian (Russia)"],
  "sk_SK-lili-medium": ["sk/sk_SK/lili/medium/", 60, "Slovak (Slovakia)"],
  "sl_SI-artur-medium": ["sl/sl_SI/artur/medium/", 60, "Slovenian (Slovenia)"],
  "sr_RS-serbski_institut-medium": ["sr/sr_RS/serbski_institut/medium/", 73, "Serbian (Serbia)"],
  "sv_SE-nst-medium": ["sv/sv_SE/nst/medium/", 60, "Swedish (Sweden)"],
  "sw_CD-lanfrica-medium": ["sw/sw_CD/lanfrica/medium/", 60, "Swahili (Democratic Republic of the Congo)"],
  "tr_TR-dfki-medium": ["tr/tr_TR/dfki/medium/", 60, "Turkish (Turkey)"],
  "tr_TR-fahrettin-medium": ["tr/tr_TR/fahrettin/medium/", 60, "Turkish (Turkey)"],
  "uk_UA-ukrainian_tts-medium": ["uk/uk_UA/ukrainian_tts/medium/", 73, "Ukrainian (Ukraine)"],
  "vi_VN-vais1000-medium": ["vi/vi_VN/vais1000/medium/", 60, "Vietnamese (Vietnam)"],
  "zh_CN-huayan-medium": ["zh/zh_CN/huayan/medium/", 60, "Chinese (China)"],
  "en_GB-alba-medium": ["en/en_GB/alba/medium/", 60, "English (Great Britain)"],
};
/** Offered for download: the best voice of each language (medium is ~10× quicker than high and
 *  sounds nearly as good: Ryan high needed 11 s for 17 s of speech on a 12-core laptop, Amy 1 s). */
const OFFER = new Set(Object.keys(STARTER).filter((id) => id !== "en_GB-alba-medium"));
const ID = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,120}$/u; // pt_PT-tugão-medium
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function create({ app, net, dialog }) {
  // Linux: ~/.local/share/inkwell-pdf/piper; Windows: %LOCALAPPDATA%\\Inkwell PDF\\piper.
  const root = WIN
    ? path.join(process.env.LOCALAPPDATA || path.join(app.getPath("home"), "AppData", "Local"), "Inkwell PDF", "piper")
    : path.join(app.getPath("home"), ".local", "share", "inkwell-pdf", "piper");
  const bin = path.join(root, "piper", WIN ? "piper.exe" : "piper");
  const voicesDir = path.join(root, "voices");
  const catalogFile = path.join(root, "voices-v1.0.0.json");

  /** Delete what no voice uses: half downloads, an update's temporary files, a voice's files
   *  left without its model, the old voice list, and sound files of earlier runs. */
  function tidy() {
    if (busy) return; // a download is writing its .part and .new- files
    const rm = (f) => { try { fs.rmSync(f, { recursive: true, force: true }); } catch {} };
    rm(path.join(root, "voices.json")); // the list from main (0.8.2 test builds)
    rm(path.join(root, "piper.tar.gz"));
    rm(path.join(root, "piper.zip"));
    let names = [];
    try { names = fs.readdirSync(root); } catch {}
    for (const n of names) if (n.endsWith(".part")) rm(path.join(root, n));
    try { names = fs.readdirSync(voicesDir); } catch { names = []; }
    const models = new Set(names.filter((n) => n.endsWith(".onnx") && !n.startsWith(".")).map((n) => n.slice(0, -5)));
    for (const n of names) {
      const id = n.replace(/\.onnx(\.json|\.md5)?(\.part)?$/, "");
      const keep = !n.startsWith(".") && !n.endsWith(".part") && models.has(id) && names.includes(`${id}.onnx.json`);
      if (!keep) rm(path.join(voicesDir, n));
    }
    try { if (!fs.readdirSync(voicesDir).length) rm(voicesDir); } catch {}
    // Sound files of an Inkwell that crashed (their process is gone).
    const tmp = app.getPath("temp");
    try {
      for (const n of fs.readdirSync(tmp)) {
        const m = /^inkwell-piper-(\d+)$/.exec(n);
        if (!m || +m[1] === process.pid) continue;
        try { process.kill(+m[1], 0); } catch { rm(path.join(tmp, n)); }
      }
    } catch {}
  }
  setTimeout(tidy, 3000);
  const voiceFile = (id) => path.join(voicesDir, `${id}.onnx`);
  const outDir = path.join(app.getPath("temp"), `inkwell-piper-${process.pid}`);
  const okId = (id) => typeof id === "string" && ID.test(id);
  const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };

  /** The full voice list (from "Check for updates"), else the starter list. */
  function catalog() {
    const full = readJson(catalogFile);
    if (full && typeof full === "object") {
      const out = {};
      for (const [id, v] of Object.entries(full)) {
        const onnx = Object.entries(v.files || {}).find(([p]) => p.endsWith(".onnx"));
        if (!okId(id) || !onnx) continue;
        out[id] = { dir: onnx[0].slice(0, onnx[0].lastIndexOf("/") + 1), mb: Math.round(onnx[1].size_bytes / 1048576), md5: onnx[1].md5_digest, v };
      }
      return out;
    }
    return Object.fromEntries(Object.entries(STARTER).map(([id, [dir, mb]]) => [id, { dir, mb, md5: "", v: null }]));
  }

  /** "English (United States) · Lessac, medium" from a voice's .onnx.json or catalog entry. */
  function label(id, meta) {
    const l = meta?.language || {};
    const code = id.split("-")[0];
    const lang = l.name_english ? `${l.name_english}${l.country_english ? ` (${l.country_english})` : ""}` : STARTER[id]?.[2] || code;
    const raw = meta?.name || meta?.dataset || id.split("-")[1] || id;
    const UPPER = { ljspeech: "LJSpeech", dfki: "DFKI", nst: "NST", issai: "ISSAI", upc: "UPC", tts: "TTS" };
    const name = raw.split("_").map((w) => UPPER[w] || cap(w)).join(" ");
    const q = meta?.quality || meta?.audio?.quality || id.split("-")[2] || "";
    return `${lang} · ${name}${q === "high" ? ", high quality (slower)" : q ? `, ${q}` : ""}`;
  }

  function installedIds() {
    let names = [];
    try { names = fs.readdirSync(voicesDir); } catch {}
    return names.filter((n) => n.endsWith(".onnx")).map((n) => n.slice(0, -5))
      .filter((id) => okId(id) && names.includes(`${id}.onnx.json`));
  }

  /** md5 of an installed voice, remembered next to it (computing it reads ~60 MB). */
  async function localMd5(id) {
    const f = voiceFile(id), memo = `${f}.md5`;
    const st = fs.statSync(f);
    const m = readJson(memo);
    if (m && m.size === st.size && m.mtime === st.mtimeMs) return m.md5;
    const h = crypto.createHash("md5");
    await new Promise((res, rej) => fs.createReadStream(f).on("data", (d) => h.update(d)).on("end", res).on("error", rej));
    const md5 = h.digest("hex");
    try { fs.writeFileSync(memo, JSON.stringify({ size: st.size, mtime: st.mtimeMs, md5 })); } catch {}
    return md5;
  }

  async function status({ checkUpdates = false } = {}) {
    const cat = catalog();
    const mine = installedIds();
    const installed = [];
    for (const id of mine) {
      const c = cat[id];
      let update = false;
      if (checkUpdates && c?.md5) { try { update = (await localMd5(id)) !== c.md5; } catch {} }
      else if (c?.md5) { const m = readJson(`${voiceFile(id)}.md5`); update = !!m && m.md5 !== c.md5; }
      const meta = readJson(`${voiceFile(id)}.json`);
      // Made for a newer Piper: phonemes of more than one character. Re-downloading fixes it.
      const broken = !!meta?.phoneme_id_map && Object.keys(meta.phoneme_id_map).some((k) => [...k].length > 1);
      installed.push({ id, label: label(id, meta), imported: !c, update: update || (broken && !!c), broken, mb: c?.mb || 0 });
    }
    const available = Object.entries(cat).filter(([id]) => OFFER.has(id) && !mine.includes(id))
      .map(([id, c]) => ({ id, label: label(id, c.v), mb: c.mb }))
      .sort((a, b) => a.label.localeCompare(b.label));
    let catalogDate = null;
    try { catalogDate = fs.statSync(catalogFile).mtimeMs; } catch {}
    return {
      arch: Object.hasOwn(BIN_URL, process.arch),
      program: fs.existsSync(bin), programMb: BIN_MB,
      installed: installed.sort((a, b) => a.label.localeCompare(b.label)),
      available, fullList: !!catalogDate, catalogDate,
    };
  }

  /** Download url to file (via a .part file), reporting progress to onProgress(got, total). */
  async function download(url, file, onProgress) {
    const res = await net.fetch(url);
    if (!res.ok) throw new Error(`download failed (${res.status})`);
    const total = Number(res.headers.get("content-length")) || 0;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const part = file + ".part";
    const out = fs.createWriteStream(part);
    let got = 0, last = 0;
    try {
      for await (const chunk of res.body) {
        got += chunk.length;
        if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
        if (Date.now() - last > 200) { last = Date.now(); onProgress(got, total); }
      }
      await new Promise((res2, rej) => out.end((e) => (e ? rej(e) : res2())));
    } catch (e) {
      out.destroy();
      try { fs.unlinkSync(part); } catch {}
      throw e;
    }
    if (total && got !== total) { try { fs.unlinkSync(part); } catch {} throw new Error("download incomplete"); }
    fs.renameSync(part, file);
    onProgress(got, total);
  }

  let busy = null;
  const once = (fn) => {
    if (busy) throw new Error("another download is running");
    busy = fn().finally(() => { busy = null; });
    return busy;
  };

  async function ensureProgram(send) {
    if (fs.existsSync(bin)) return;
    const url = BIN_URL[process.arch];
    if (!url) throw new Error("Piper has no build for this processor");
    const tgz = path.join(root, WIN ? "piper.zip" : "piper.tar.gz");
    await download(url, tgz, (got, total) => send({ label: "Piper program", got, total }));
    // Windows 10+ ships bsdtar as tar.exe, which also unpacks zip files.
    const tar = WIN ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
    await new Promise((res, rej) => execFile(tar, [WIN ? "-xf" : "-xzf", tgz, "-C", root], (e) => (e ? rej(new Error("could not unpack Piper")) : res())));
    fs.unlinkSync(tgz);
    if (!fs.existsSync(bin)) throw new Error("Piper program missing after unpacking");
  }

  /** Download (or re-download, for an update) a voice from the list; the program too if missing. */
  function install(id, send) {
    if (!okId(id)) throw new Error("bad voice name");
    const c = catalog()[id];
    if (!c) throw new Error("voice not in the list");
    return once(async () => {
      await ensureProgram(send);
      const name = label(id, c.v);
      // Into temporary names first: a failed update keeps the old voice.
      const tmp = path.join(voicesDir, `.new-${id}`);
      try {
        await download(`${VOICE_BASE}${c.dir}${id}.onnx.json`, `${tmp}.onnx.json`, () => {});
        await download(`${VOICE_BASE}${c.dir}${id}.onnx`, `${tmp}.onnx`, (got, total) => send({ label: name, got, total }));
      } catch (e) {
        for (const f of [`${tmp}.onnx`, `${tmp}.onnx.json`]) { try { fs.unlinkSync(f); } catch {} }
        throw e;
      }
      if (id === proc?.key.split("@")[0]) stop();
      fs.renameSync(`${tmp}.onnx`, voiceFile(id));
      fs.renameSync(`${tmp}.onnx.json`, `${voiceFile(id)}.json`);
      try { fs.unlinkSync(`${voiceFile(id)}.md5`); } catch {}
      if (c.md5) { const st = fs.statSync(voiceFile(id)); fs.writeFileSync(`${voiceFile(id)}.md5`, JSON.stringify({ size: st.size, mtime: st.mtimeMs, md5: c.md5 })); }
      busy = null; // done writing: let tidy() clear what the update replaced
      tidy();
      return status();
    });
  }

  /** Fetch the full, current voice list, then compare the installed voices with it. */
  function checkUpdates(send) {
    return once(async () => {
      await download(`${VOICE_BASE}voices.json`, catalogFile, (got, total) => send({ label: "Voice list", got, total }));
      send({ label: "Checking installed voices", got: 0, total: 0 });
      return status({ checkUpdates: true });
    });
  }

  /** Voice files picked by the user: each .onnx needs its .onnx.json next to it. */
  async function importFiles(win) {
    const r = await dialog.showOpenDialog(win, {
      title: "Import Piper voices", properties: ["openFile", "multiSelections"],
      filters: [{ name: "Piper voice (.onnx)", extensions: ["onnx"] }],
    });
    if (r.canceled) return { status: await status(), added: [], skipped: [] };
    const added = [], skipped = [];
    fs.mkdirSync(voicesDir, { recursive: true });
    for (const f of r.filePaths) {
      const id = path.basename(f, ".onnx");
      const meta = readJson(`${f}.json`);
      if (!okId(id)) { skipped.push(`${path.basename(f)} (name)`); continue; }
      if (!meta?.audio?.sample_rate && !meta?.phoneme_id_map) { skipped.push(`${path.basename(f)} (no ${id}.onnx.json next to it)`); continue; }
      if (id === proc?.key.split("@")[0]) stop();
      await fs.promises.copyFile(f, voiceFile(id));
      await fs.promises.copyFile(`${f}.json`, `${voiceFile(id)}.json`);
      try { fs.unlinkSync(`${voiceFile(id)}.md5`); } catch {}
      added.push(id);
    }
    return { status: await status(), added, skipped };
  }

  function remove(id) {
    if (!okId(id)) throw new Error("bad voice name");
    if (id === proc?.key.split("@")[0]) stop();
    for (const f of [voiceFile(id), `${voiceFile(id)}.json`, `${voiceFile(id)}.md5`]) { try { fs.unlinkSync(f); } catch {} }
    // The last voice gone: the program and the list have no use either, so nothing is left.
    if (!installedIds().length && !busy) return removeAll();
    tidy();
    return status();
  }

  /** Everything: the program, all voices and the voice list. */
  function removeAll() {
    if (busy) throw new Error("a download is running");
    stop();
    fs.rmSync(root, { recursive: true, force: true });
    return status();
  }

  // ---- the running piper process
  let proc = null; // { key, child, waiting: [{res, rej}], buf }
  function stop() {
    if (!proc) return;
    for (const w of proc.waiting) w.rej(new Error("stopped"));
    try { proc.child.kill(); } catch {}
    proc = null;
  }

  function start(id, rate) {
    const key = `${id}@${rate}`;
    if (proc?.key === key && proc.child.exitCode === null) return proc;
    stop();
    fs.mkdirSync(outDir, { recursive: true });
    const child = spawn(bin, ["--model", voiceFile(id), "--output_dir", outDir, "--length_scale", String(+(1 / rate).toFixed(3)), "--sentence_silence", "0.1"], {
      cwd: path.dirname(bin), stdio: ["pipe", "pipe", "pipe"],
    });
    const p = { key, child, waiting: [], buf: "", err: "" };
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { p.err = (p.err + d).slice(-2000); });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      p.buf += d;
      let i;
      while ((i = p.buf.indexOf("\n")) >= 0) {
        const line = p.buf.slice(0, i).trim();
        p.buf = p.buf.slice(i + 1);
        if (line.endsWith(".wav")) p.waiting.shift()?.res(line);
      }
    });
    const fail = () => {
      const last = p.err.split("\n").map((l) => l.trim()).filter(Boolean).pop() || "";
      const msg = /one codepoint/.test(p.err) ? "this voice is made for a newer Piper: re-download it in Settings → Read aloud (Fix)"
        : `Piper stopped${last ? ` (${last.replace(/^\[[^\]]*\]\s*/, "").slice(0, 160)})` : ""}`;
      for (const w of p.waiting) w.rej(new Error(msg));
      p.waiting = [];
      if (proc === p) proc = null;
    };
    child.on("exit", fail);
    child.on("error", fail);
    child.stdin.on("error", () => {});
    proc = p;
    return p;
  }

  /** WAV bytes of text spoken by voice id at rate (0.5–2.5). */
  async function speak(id, text, rate) {
    if (!okId(id) || !fs.existsSync(voiceFile(id))) throw new Error("voice not installed");
    if (!fs.existsSync(bin)) throw new Error("Piper program not installed: download a voice in Settings → Read aloud");
    const r = Math.min(2.5, Math.max(0.5, Number(rate) || 1));
    const line = String(text).replace(/\s+/g, " ").trim().slice(0, 4000);
    if (!line) return null;
    const p = start(id, r);
    const wav = await new Promise((res, rej) => { p.waiting.push({ res, rej }); p.child.stdin.write(line + "\n"); });
    if (!wav.startsWith(outDir)) throw new Error("unexpected Piper output");
    try { return await fs.promises.readFile(wav); } finally { fs.promises.unlink(wav).catch(() => {}); }
  }

  function cleanup() { stop(); try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} }

  const installProgram = (send) => once(async () => { await ensureProgram(send); return status(); });

  return { status, install, installProgram, checkUpdates, importFiles, remove, removeAll, speak, stop, cleanup };
}

module.exports = { create };
