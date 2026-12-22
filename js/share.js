// Share button: hands the open PDF (with its ink) to other apps.
// Android: the system share sheet. Browser: the browser's share panel where it has one.
// Desktop app: email, copy the file, or show it in its folder. Everywhere: save a copy, copy a web link.

export const pdfName = (name) => {
  const n = String(name || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || "document";
  return /\.pdf$/i.test(n) ? n : n + ".pdf";
};

/** Can this browser pass a PDF to its share panel? (Chrome on Linux has none.) */
export function canShareFiles(nav = globalThis.navigator) {
  try {
    return typeof nav?.share === "function" &&
      !!nav.canShare?.({ files: [new File([new Uint8Array(1)], "a.pdf", { type: "application/pdf" })] });
  } catch { return false; }
}

/** The menu entries that work here. */
export function shareActions({ desktop = null, windows = false, webShare = false, url = null } = {}) {
  const out = [];
  if (desktop) {
    if (!windows) out.push("email"); // Windows has no command that opens a mail with an attachment
    out.push("copy", "folder");
  } else if (webShare) out.push("apps");
  if (/^https?:/i.test(url || "")) out.push("link");
  out.push("save");
  return out;
}

/**
 * o.build(): Promise<{ bytes, inkMissing }>, o.name(), o.url(), o.save(bytes, name), o.ready(): a PDF is open.
 */
export function initShare({ $, D, windows, toast, toastAction, build, name, url, save, ready }) {
  const btn = $("#btn-share"), menu = $("#share-menu");
  let made = null; // built when the menu opens: a browser only shares shortly after a click

  const warn = (r) => { if (r.inkMissing) toast("This PDF is encrypted, so your ink is not in the shared copy.", 6000); };
  const fail = (e) => { console.error(e); toast("Could not share: " + (e?.message || e), 6000); };

  async function android() {
    btn.disabled = true;
    try {
      const n = pdfName(name());
      const r = await build();
      await D.share(n, r.bytes);
      warn(r);
    } catch (e) { fail(e); } finally { btn.disabled = !ready(); }
  }

  async function webShare(r, n) {
    try {
      await navigator.share({ files: [new File([r.bytes], n, { type: "application/pdf" })], title: n });
    } catch (e) {
      if (e.name === "AbortError") return; // closed by the user
      if (e.name === "NotAllowedError") return toastAction(`${n} is ready.`, "Share", () => webShare(r, n));
      throw e;
    }
  }

  async function act(what) {
    const n = pdfName(name());
    try {
      if (what === "link") {
        await navigator.clipboard.writeText(url());
        return toast("Link copied");
      }
      const r = await made;
      if (what === "apps") await webShare(r, n);
      else if (what === "save") { if (!(await save(r.bytes, n))) return; }
      else {
        await D.shareFile(n, r.bytes, what);
        if (what === "copy") toast(`Copied ${n}. Paste it into a chat, email or folder.`, 5000);
        else if (what === "email") toast("Opened your mail app. If the PDF is not attached, use Copy file and paste it.", 7000);
      }
      warn(r);
    } catch (e) { fail(e); }
  }

  function open(anchor = btn) {
    if (!ready()) return;
    if (D?.android) return android();
    if (!menu.hidden) { menu.hidden = true; return; }
    made = build();
    made.catch(() => {}); // reported when an entry is picked
    const web = canShareFiles();
    const on = shareActions({ desktop: D, windows, webShare: web, url: url() });
    for (const b of menu.querySelectorAll("[data-share]")) b.hidden = !on.includes(b.dataset.share);
    $("#share-note").hidden = !!D || web;
    menu.hidden = false;
    const r = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, r.left)) + "px";
    menu.style.top = r.bottom + 4 + "px";
  }

  btn.onclick = () => open();
  menu.onclick = (e) => {
    const what = e.target.closest("[data-share]")?.dataset.share;
    if (!what) return;
    menu.hidden = true;
    act(what);
  };
  document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !e.target.closest?.("#share-menu, #btn-share")) menu.hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") menu.hidden = true; });
  return { open };
}
