// The pop-up for a new version (desktop app; desktop/electron/update.cjs does the work).
export async function initUpdate({ $, D, toast, onToggle }) {
  if (!D?.updateCheck) return;
  const dlg = $("#update-dlg"), main = $("#update-go"), later = $("#update-later"), skip = $("#update-skip"), state = $("#update-state");
  let release = null, done = false;
  const show = (r) => {
    release = r; done = false;
    $("#update-title").textContent = `Reefora PDF ${r.version} is available`;
    $("#update-current").textContent = `You have ${r.current}.`;
    $("#update-notes").replaceChildren(...r.notes.map((n) => Object.assign(document.createElement("li"), { textContent: n })));
    state.textContent = "";
    main.textContent = r.installable ? "Update" : "Open download page";
    main.disabled = later.disabled = skip.disabled = skip.hidden = false;
    // What's new, the welcome page or a question is open: come after it.
    const other = document.querySelector("dialog[open]");
    if (other && other !== dlg) return other.addEventListener("close", () => show(r), { once: true });
    if (!dlg.open) dlg.showModal();
    onToggle();
  };
  dlg.addEventListener("close", onToggle);
  dlg.addEventListener("cancel", (e) => { if (later.disabled) e.preventDefault(); });
  later.onclick = () => dlg.close();
  skip.onclick = () => { D.updateSkip(); dlg.close(); };
  main.onclick = async () => {
    if (done) return D.updateRestart();
    if (!release.installable) { D.openExternal(release.page); return dlg.close(); }
    main.disabled = later.disabled = skip.disabled = true;
    state.textContent = "Downloading and installing…";
    try {
      await D.updateInstall();
      done = true;
      skip.hidden = true;
      state.textContent = "The update is installed. Restart the app to use it.";
      main.textContent = "Restart now";
    } catch (e) {
      state.textContent = String(e?.message || e);
    }
    main.disabled = later.disabled = skip.disabled = false;
  };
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
  if (r) show(r);
}
