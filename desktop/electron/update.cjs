// The in-app updater: looks for a newer Reefora PDF once a day and installs it when the user presses Update.
// The developer's server is asked first: it asks GitHub with its own key, so GitHub's 60 checks per hour and
// network do not apply. GitHub is the fallback. The package always comes from this app's own release page and
// must match the SHA-256 in the release list. On Windows the setup starts when the app has closed. Settings › "Check for new versions" turns the daily check off.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFile, spawn } = require("node:child_process");

const REPO = "Hafij-DEU/inkwell-pdf";
const PAGE = `https://github.com/${REPO}/releases/`;
const SOURCES = ["https://app-counter.hafijbd.workers.dev/v1/github", "https://api.github.com"];
const DAY = 24 * 3600e3;

const numbers = (v) => (String(v).match(/\d+/g) || []).slice(0, 3).map(Number);
function newer(latest, current) {
  const a = numbers(latest), b = numbers(current);
  if (!a.length) return false;
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return false;
}

/** The package for each system. Others get the release page. */
const PACKAGES = {
  linux: (v) => `inkwell-pdf_${v}_amd64.deb`,
  win32: (v) => `inkwell-pdf-${v}-setup.exe`,
};

/** The parts of GitHub's answer the pop-up needs. */
function pick(data, platform = "linux") {
  const version = String(data?.tag_name || "").replace(/^v/, "");
  const wanted = PACKAGES[platform] && `${PAGE}download/${data?.tag_name}/${PACKAGES[platform](version)}`;
  const asset = (Array.isArray(data?.assets) ? data.assets : []).find((a) => wanted && a?.browser_download_url === wanted
    && /^sha256:[0-9a-f]{64}$/i.test(a.digest || ""));
  const notes = String(data?.body || "").split("\n").map((l) => /^\s*[-*] (.+)/.exec(l)?.[1].replace(/\*\*|`/g, "").trim()).filter(Boolean).slice(0, 8);
  return { version, notes, page: `${PAGE}tag/v${version}`, file: asset?.browser_download_url || "", sha256: asset ? asset.digest.slice(7).toLowerCase() : "" };
}

function create({ file, version, canInstall, platform = process.platform, tmp = os.tmpdir(), fetch = globalThis.fetch, now = Date.now }) {
  const load = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch { return {}; } };
  const save = (data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + ".tmp", JSON.stringify({ ...load(), ...data })); fs.renameSync(file + ".tmp", file); };
  let found = null;
  let setup = ""; // Windows: the checked setup, which starts when the app has closed

  async function latest() {
    let error;
    for (const source of SOURCES) {
      try {
        const r = await fetch(`${source}/repos/${REPO}/releases/latest`, { headers: { accept: "application/vnd.github+json", "user-agent": "reefora-update" }, signal: AbortSignal.timeout(15_000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return pick(await r.json(), platform);
      } catch (e) { error = e; }
    }
    throw error;
  }
  /** The newer release for the pop-up, or null. asked: the user pressed the button, so the day and "skip" do not matter. */
  async function check(asked) {
    const state = load(), t = now();
    if (!asked && (state.off === true || (t >= state.checked && t - state.checked < DAY))) return null;
    const release = await latest();
    save({ checked: t });
    if (!newer(release.version, version) || (!asked && state.skipped === release.version)) return null;
    found = release;
    return { version: release.version, current: version, notes: release.notes, page: release.page, installable: !!release.file && canInstall() };
  }
  /**
   * Downloads the release that was found and compares its checksum. Linux: installs it (asks for the password).
   * Windows: keeps the setup for runSetup and returns "setup". progress gets the percent, or -1 when it is unknown.
   */
  async function install(progress = () => {}) {
    if (!found?.file || !canInstall()) throw new Error("There is no package to install");
    const r = await fetch(found.file, { headers: { "user-agent": "reefora-update" }, signal: AbortSignal.timeout(900_000) });
    if (!r.ok) throw new Error(`Download failed: HTTP ${r.status}`);
    const total = Number(r.headers.get("content-length")) || 0;
    const parts = [];
    let done = 0, shown = null;
    for await (const part of r.body) {
      parts.push(part);
      done += part.length;
      const percent = total ? Math.min(100, Math.floor(done * 100 / total)) : -1;
      if (percent !== shown) progress(shown = percent);
    }
    const data = Buffer.concat(parts);
    if (createHash("sha256").update(data).digest("hex") !== found.sha256) throw new Error("The download does not match its checksum, so it was not installed");
    if (platform === "win32") {
      // The setup of an earlier update could not be deleted while it ran.
      for (const old of fs.readdirSync(tmp)) if (old.startsWith("reefora-pdf-setup-")) fs.rmSync(path.join(tmp, old), { recursive: true, force: true });
      setup = path.join(fs.mkdtempSync(path.join(tmp, "reefora-pdf-setup-")), path.posix.basename(found.file));
      fs.writeFileSync(setup, data);
      return "setup";
    }
    const dir = fs.mkdtempSync(path.join(tmp, "reefora-update-"));
    try {
      const deb = path.join(dir, "update.deb");
      fs.writeFileSync(deb, data);
      await new Promise((ok, fail) => execFile("pkexec", ["apt-get", "install", "-y", deb], { maxBuffer: 16 << 20 }, (err, _out, stderr) => {
        if (!err) return ok();
        fail(new Error([126, 127].includes(err.code) ? "Cancelled" : String(stderr).trim().split("\n").pop() || err.message));
      }));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    return true;
  }
  /** Starts the setup that install left ready. "--updated": it keeps the folder the app is in. */
  function runSetup(start = spawn) {
    if (!setup) return;
    start(setup, ["--updated"], { detached: true, stdio: "ignore" }).unref();
    setup = "";
  }
  return {
    check, install, runSetup,
    skip: () => { if (found) save({ skipped: found.version }); },
    enabled: () => load().off !== true,
    setEnabled: (on) => save({ off: !on }),
  };
}
module.exports = { create, pick, newer };
