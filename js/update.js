// The pop-up for a new version (desktop: desktop/electron/update.cjs, Android: update-android.js and
// UpdateInstall.java do the work).
const LATEST = "https://github.com/Hafij-DEU/inkwell-pdf/releases/latest";

export async function initUpdate({ $, D, toast, onToggle }) {
  if (!D?.updateCheck) return;
  const dlg = $("#update-dlg"), main = $("#update-go"), later = $("#update-later"), skip = $("#update-skip"), state = $("#update-state"), bar = $("#update-bar");
  let release = null, done = false, working = false;
  const open = () => {
    // What's new, the welcome page or a question is open: come after it.
    const other = document.querySelector("dialog[open]");
    if (other && other !== dlg) return other.addEventListener("close", open, { once: true });
    if (!dlg.open) dlg.showModal();
    onToggle();
  };
  const rest = (text) => {
    working = false;
    state.textContent = text;
    bar.hidden = true;
    main.disabled = later.disabled = skip.disabled = false;
    later.textContent = "Later";
  };
  /** percent below 0: unknown */
  const work = (text, percent) => {
    working = true;
    state.textContent = text;
    bar.hidden = false;
    if (percent >= 0) bar.value = percent; else bar.removeAttribute("value");
    main.disabled = skip.disabled = true;
    later.disabled = !D.updateCancel;
    if (D.updateCancel) later.textContent = "Cancel";
  };
  const downloading = (percent) => work(percent >= 0 ? `Downloading… ${percent}%` : "Downloading…", percent);
  const show = (r) => {
    release = r; done = false;
    $("#update-title").textContent = r.version ? `Reefora PDF ${r.version} is available` : "Updating Reefora PDF";
    $("#update-current").textContent = r.current ? `You have ${r.current}.` : "";
    $("#update-notes").replaceChildren(...r.notes.map((n) => Object.assign(document.createElement("li"), { textContent: n })));
    main.textContent = r.installable ? "Update" : "Open download page";
    skip.hidden = !r.version;
    rest("");
    open();
  };
  dlg.addEventListener("close", onToggle);
  dlg.addEventListener("cancel", (e) => { if (working) e.preventDefault(); });
  later.onclick = () => { if (working) D.updateCancel?.(); else dlg.close(); };
  skip.onclick = () => { D.updateSkip(); dlg.close(); };
  main.onclick = async () => {
    if (done) return D.updateRestart();
    if (!release.installable) { D.openExternal(release.page); return dlg.close(); }
    downloading(-1);
    try {
      const result = await D.updateInstall();
      if (D.updateWatch) return; // Android: the states below tell the rest
      if (result === "setup") return work("The app closes now and the setup starts.", 100);
      done = true;
      skip.hidden = true;
      rest("The update is installed. Restart the app to use it.");
      main.textContent = "Restart now";
    } catch (e) {
      rest(String(e?.message || e));
    }
  };
  D.onUpdateProgress?.((percent) => {
    if (!working) return;
    if (percent >= 100) work("Installing…", -1); else downloading(percent);
  });
  D.updateWatch?.((s) => {
    const busy = s.state === "downloading" || s.state === "confirm";
    // Android closed the app when it was allowed to install apps: the update went on without this pop-up.
    if (!release && (busy || s.state === "failed")) show({ version: "", notes: [], installable: false, page: LATEST });
    if (s.state === "downloading") downloading(s.percent);
    else if (s.state === "confirm") work("Confirm the update on Android's install screen.", -1);
    else if (s.state === "permission") work("Allow Reefora PDF to install apps, then come back here.", -1);
    else if (s.state === "failed") rest(s.error);
    else if (working) {
      rest("");
      if (!release.version) { dlg.close(); release = null; }
    }
  });
  const daily = $("#set-update");
  $("#update-setting").hidden = false;
  daily.checked = await D.updateDaily();
  daily.onchange = () => D.updateDaily(daily.checked);
  $("#update-now").onclick = async () => {
    try {
      const r = await D.updateCheck(true);
      if (!r) return toast("Reefora PDF is up to date");
      $("#settings-dlg").close();
      show(r);
    } catch { toast("Could not check for a new version"); }
  };
  const r = await D.updateCheck(false).catch(() => null);
  if (r && !working) show(r);
}
