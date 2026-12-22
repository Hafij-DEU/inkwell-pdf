// "What's new": the last releases, from js/changelog.js (made from CHANGELOG.md by tools/make_changelog.mjs).
import { RELEASES } from "./changelog.js";

export const VERSION = RELEASES[0].version;
export const NEW_FOR = 3 * 24 * 3600 * 1000;

/** What to do on this start. seen: the stored version, or null; introSeen: Inkwell was used before. */
export function startState({ seen, introSeen, version = VERSION }) {
  return { changed: seen !== version, show: seen !== version && (seen != null || !!introSeen) };
}
export const tagsOn = (since, now = Date.now()) => since > 0 && now - since < NEW_FOR;

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

function render(body, since) {
  body.replaceChildren(...RELEASES.map((r, i) => {
    const card = el("details", "wn-card");
    card.open = i === 0;
    const head = el("summary");
    const date = new Date(r.date + "T12:00:00").toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
    head.append(el("b", "", r.version), el("span", "wn-date", date));
    const list = el("ul");
    for (const c of r.changes) {
      const li = el("li");
      const text = el("span", "wn-text", c.text);
      if (i === 0 && tagsOn(since)) text.append(" ", el("span", "wn-new", "NEW"));
      li.append(el("span", "wn-kind wn-" + c.type.toLowerCase(), c.type), text);
      list.append(li);
    }
    card.append(head, list);
    return card;
  }));
}

export async function initWhatsNew({ $, P, auto, onToggle }) {
  const dlg = $("#whatsnew-dlg");
  let since = 0;
  const open = () => {
    render($("#whatsnew-body"), since);
    for (const d of document.querySelectorAll("dialog[open]")) d.close();
    if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
    onToggle();
  };
  $("#whatsnew-close").onclick = $("#whatsnew-ok").onclick = () => dlg.close();
  dlg.addEventListener("close", onToggle);
  document.addEventListener("click", (e) => { if (e.target.closest?.("[data-whatsnew]")) { e.preventDefault(); open(); } });
  if (!auto) { since = +(await P.getSetting("version.since", 0)) || 0; return; }
  const s = startState({ seen: await P.getSetting("version.seen", null), introSeen: await P.getSetting("intro.seen", false) });
  if (s.changed) {
    since = Date.now();
    await P.setSetting("version.since", since);
    await P.setSetting("version.seen", VERSION);
  } else since = +(await P.getSetting("version.since", 0)) || 0;
  if (s.show) open();
}
