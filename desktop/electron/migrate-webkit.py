#!/usr/bin/env python3
"""Print the older Inkwell PDF build's data as JSON, once, for the Electron app.

    python3 -I migrate-webkit.py ~/.local/share/com.hafij.inkwell

That build ran in WebKitGTK at the origin tauri://localhost. WebKit's own storage files are
easiest to read with WebKit itself: this opens a hidden page at the same origin and the same
data folder, reads localStorage and the "inkwell" IndexedDB, and prints them. The AI sites'
logins (WebKit's cookies.txt) are read as text. Nothing is changed.
"""
import json, os, sys

BASE = os.path.abspath(sys.argv[1])
out = {"ls": {}, "idb": {}, "cookies": []}

def read_cookies(path):
    """WebKit keeps cookies as a Netscape cookies.txt (domain, subdomains, path, secure, expiry, name, value)."""
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            http_only = line.startswith("#HttpOnly_")
            if http_only:
                line = line[len("#HttpOnly_"):]
            elif line.startswith("#") or not line.strip():
                continue
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 7:
                continue
            host, _sub, p, secure, expiry, name, value = parts[:7]
            out["cookies"].append({"name": name, "value": value, "host": host, "path": p or "/",
                                   "expiry": int(expiry) if expiry.isdigit() else 0,
                                   "secure": secure.upper() == "TRUE", "httpOnly": http_only, "sameSite": 0})


try:
    read_cookies(os.path.join(BASE, "cookies"))
except Exception:
    pass

PAGE = b"""<!doctype html><meta charset=utf-8><script>
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
async function tag(v) {
  if (v instanceof Uint8Array) return { $u8: b64(v) };
  if (ArrayBuffer.isView(v)) return { $u8: b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
  if (v instanceof ArrayBuffer) return { $ab: b64(new Uint8Array(v)) };
  if (v instanceof Blob) return { $blob: b64(new Uint8Array(await v.arrayBuffer())), type: v.type };
  if (v instanceof Date) return { $date: v.getTime() };
  if (Array.isArray(v)) return Promise.all(v.map(tag));
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v)) o[k] = await tag(v[k]); return o; }
  return v;
}
const req = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
(async () => {
  const res = { ls: {}, idb: {} };
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); res.ls[k] = localStorage.getItem(k); } } catch {}
  try {
    const have = (await indexedDB.databases()).some((d) => d.name === "inkwell");
    if (have) {
      const db = await req(indexedDB.open("inkwell"));
      for (const store of db.objectStoreNames) {
        const t = db.transaction(store, "readonly").objectStore(store);
        const keys = await req(t.getAllKeys());
        const vals = await req(db.transaction(store, "readonly").objectStore(store).getAll());
        res.idb[store] = await Promise.all(keys.map(async (k, i) => [k, await tag(vals[i])]));
      }
      db.close();
    }
  } catch (e) { res.error = String(e); }
  window.webkit.messageHandlers.out.postMessage(JSON.stringify(res));
})();
</script>"""

try:
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import Gio, GLib, Gtk, WebKit2

    Gtk.init([])
    dm = WebKit2.WebsiteDataManager(base_data_directory=BASE,
                                    base_cache_directory=os.path.join(GLib.get_user_cache_dir(), "inkwell-pdf-migrate"))
    ctx = WebKit2.WebContext.new_with_website_data_manager(dm)

    def serve(r):
        r.finish(Gio.MemoryInputStream.new_from_data(PAGE), len(PAGE), "text/html")

    ctx.register_uri_scheme("tauri", serve)
    sec = ctx.get_security_manager()
    sec.register_uri_scheme_as_secure("tauri")
    sec.register_uri_scheme_as_cors_enabled("tauri")
    ucm = WebKit2.UserContentManager()
    ucm.register_script_message_handler("out")

    def got(_m, res):
        try:
            data = json.loads(res.get_js_value().to_string())
            out["ls"], out["idb"] = data.get("ls", {}), data.get("idb", {})
        except Exception:
            pass
        loop.quit()

    ucm.connect("script-message-received::out", got)
    wv = WebKit2.WebView(web_context=ctx, user_content_manager=ucm)
    wv.load_uri("tauri://localhost/inkwell-export.html")
    loop = GLib.MainLoop()
    GLib.timeout_add_seconds(15, loop.quit)
    loop.run()
except Exception:
    pass

json.dump(out, sys.stdout)
