// The in-app updater: looks for a newer Reefora PDF once a day and installs it when the user presses Update.
// The developer's server is asked first: it asks GitHub with its own key, so GitHub's 60 checks per hour and
// network do not apply. GitHub is the fallback. The package always comes from this app's own release page and
// must match the SHA-256 in the release list. Settings › "Check for new versions" turns the daily check off.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");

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

/** The parts of GitHub's answer the pop-up needs. */
function pick(data) {
  const version = String(data?.tag_name || "").replace(/^v/, "");
  const asset = (Array.isArray(data?.assets) ? data.assets : []).find((a) =>
    String(a?.browser_download_url).startsWith(PAGE + "download/") && /_amd64\.deb$/.test(a.browser_download_url)
    && /^sha256:[0-9a-f]{64}$/i.test(a.digest || ""));
  const notes = String(data?.body || "").split("\n").map((l) => /^\s*[-*] (.+)/.exec(l)?.[1].replace(/\*\*|`/g, "").trim()).filter(Boolean).slice(0, 8);
  return { version, notes, page: `${PAGE}tag/v${version}`, deb: asset?.browser_download_url || "", sha256: asset ? asset.digest.slice(7).toLowerCase() : "" };
}

function create({ file, version, canInstall, fetch = globalThis.fetch, now = Date.now }) {
  const load = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch { return {}; } };
  const save = (data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + ".tmp", JSON.stringify({ ...load(), ...data })); fs.renameSync(file + ".tmp", file); };
  let found = null;

  async function latest() {
    let error;
    for (const source of SOURCES) {
      try {
        const r = await fetch(`${source}/repos/${REPO}/releases/latest`, { headers: { accept: "application/vnd.github+json", "user-agent": "reefora-update" }, signal: AbortSignal.timeout(15_000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return pick(await r.json());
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
    return { version: release.version, current: version, notes: release.notes, page: release.page, installable: !!release.deb && canInstall() };
  }
  /** Downloads the release that was found, compares its checksum and installs it (asks for the password). */
  async function install() {
    if (!found?.deb || !canInstall()) throw new Error("There is no package to install");
    const r = await fetch(found.deb, { headers: { "user-agent": "reefora-update" }, signal: AbortSignal.timeout(900_000) });
    if (!r.ok) throw new Error(`Download failed: HTTP ${r.status}`);
    const data = Buffer.from(await r.arrayBuffer());
    if (createHash("sha256").update(data).digest("hex") !== found.sha256) throw new Error("The download does not match its checksum, so it was not installed");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reefora-update-"));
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
  return {
    check, install,
    skip: () => { if (found) save({ skipped: found.version }); },
    enabled: () => load().off !== true,
    setEnabled: (on) => save({ off: !on }),
  };
}
module.exports = { create, pick, newer };
