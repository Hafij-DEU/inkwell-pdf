// The Android app's updater: which release to offer, and when. Java asks the servers, downloads, compares the
// SHA-256 and opens Android's install screen (UpdateInstall.java). The desktop app has desktop/electron/update.cjs.
const REPO = "Hafij-DEU/inkwell-pdf";
const PAGE = `https://github.com/${REPO}/releases/`;
const DAY = 24 * 3600e3;
const TAG = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function newer(latest, current) {
  const a = TAG.exec(latest), b = TAG.exec(current);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) if (+a[i] !== +b[i]) return +a[i] > +b[i];
  return false;
}

/** The parts of GitHub's answer the pop-up needs. Throws when it is not a finished release. */
export function pick(data) {
  const tag = String(data?.tag_name ?? "");
  if (!TAG.test(tag) || data.draft || data.prerelease) throw new Error("The answer is not a release");
  const version = tag.replace(/^v/, "");
  const url = `${PAGE}download/${tag}/inkwell-pdf-${version}.apk`;
  const asset = (Array.isArray(data.assets) ? data.assets : []).find((a) => a?.browser_download_url === url && /^sha256:[0-9a-f]{64}$/i.test(a.digest || ""));
  const notes = String(data.body || "").split("\n").map((l) => /^\s*[-*] (.+)/.exec(l)?.[1].replace(/\*\*|`/g, "").trim()).filter(Boolean).slice(0, 8);
  return { version, notes, page: `${PAGE}tag/${tag}`, url: asset ? url : "", sha256: asset ? asset.digest.slice(7).toLowerCase() : "" };
}

/**
 * ask(0) is the developer's server (it asks GitHub with its own key, so GitHub's 60 checks an hour do not
 * apply), ask(1) GitHub itself; both give the text of the newest release. install(url, sha256) starts the update.
 */
export function create({ version, ask, install, storage, now = Date.now }) {
  const KEY = "inkwell:update";
  const load = () => { try { return JSON.parse(storage.getItem(KEY)) || {}; } catch { return {}; } };
  const save = (data) => storage.setItem(KEY, JSON.stringify({ ...load(), ...data }));
  let found = null;
  async function latest() {
    let error;
    for (const source of [0, 1]) {
      try { return pick(JSON.parse(await ask(source))); } catch (e) { error = e; }
    }
    throw error;
  }
  return {
    /** The newer release, or null. asked: the user pressed the button, so the day and "skip" do not matter. */
    async check(asked) {
      const state = load(), t = now();
      if (!asked && (state.off === true || (t >= state.checked && t - state.checked < DAY))) return null;
      const release = await latest();
      save({ checked: t });
      if (!newer(release.version, version) || (!asked && state.skipped === release.version)) return null;
      found = release;
      return { version: release.version, current: version, notes: release.notes, page: release.page, installable: !!release.url };
    },
    install() {
      if (!found?.url) throw new Error("There is no package to install");
      install(found.url, found.sha256);
    },
    skip() { if (found) save({ skipped: found.version }); },
    daily(on) {
      if (typeof on === "boolean") save({ off: !on });
      return load().off !== true;
    },
  };
}
