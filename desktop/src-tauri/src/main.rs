// Inkwell PDF desktop app: the extension's viewer in a Tauri window, plus file access.
// The page may only read and write .pdf and .xopp files, by absolute path.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewBuilder, WebviewUrl};

fn checked(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if !p.is_absolute() {
        return Err("path must be absolute".into());
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "pdf" && ext != "xopp" {
        return Err("only .pdf and .xopp files".into());
    }
    Ok(p)
}

#[tauri::command]
fn read_file(path: String) -> Result<Response, String> {
    let p = checked(&path)?;
    fs::read(&p)
        .map(Response::new)
        .map_err(|e| format!("{}: {e}", p.display()))
}

#[tauri::command]
fn file_size(path: String) -> Option<u64> {
    let p = checked(&path).ok()?;
    fs::metadata(p).ok().map(|m| m.len())
}

fn percent_decode(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).map_err(|_| "bad path")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "bad path")?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "bad path".into())
}

/// Write next to the target, then rename over it, so a crash never leaves half a PDF.
fn write_atomic(target: &Path, data: &[u8]) -> std::io::Result<()> {
    let dir = target.parent().unwrap_or(Path::new("."));
    let tmp = dir.join(format!(
        ".inkwell-{}-{}.tmp",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let res = (|| {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        if let Ok(meta) = fs::metadata(target) {
            let _ = fs::set_permissions(&tmp, meta.permissions());
        }
        fs::rename(&tmp, target)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
        // Some folders (network or FAT/NTFS mounts) refuse the rename: write in place instead.
        let mut f = fs::File::create(target)?;
        f.write_all(data)?;
        f.sync_all()?;
    }
    Ok(())
}

/// Body = file bytes. Headers: x-path (URI-encoded absolute path), optional x-expect
/// (size the file must still have; another size means another program changed it).
#[tauri::command]
fn write_file(request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("expected file bytes".into());
    };
    let h = request.headers();
    let raw = h
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .ok_or("no path")?;
    let p = checked(&percent_decode(raw)?)?;
    let dir = p.parent().ok_or("no folder")?;
    if !dir.is_dir() {
        return Err(format!("folder not found: {}", dir.display()));
    }
    if let Some(expect) = h.get("x-expect").and_then(|v| v.to_str().ok()) {
        let expect: u64 = expect.parse().map_err(|_| "bad size")?;
        if let Ok(meta) = fs::metadata(&p) {
            if meta.len() != expect {
                return Err("changed on disk".into());
            }
        }
    }
    write_atomic(&p, data).map_err(|e| format!("{}: {e}", p.display()))
}

/// PDFs given on the command line (file manager "Open with").
#[tauri::command]
fn startup_files() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| {
            let a = a.strip_prefix("file://").map(|s| percent_decode(s).unwrap_or_else(|_| s.to_string())).unwrap_or(a);
            fs::canonicalize(&a)
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or(a)
        })
        .filter(|a| checked(a).is_ok())
        .collect()
}

/// Web links open in the default browser.
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:")) {
        return Err("only web links".into());
    }
    launch(&url)
}

fn launch(url: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let r = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url])
        .spawn();
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = std::process::Command::new("xdg-open").arg(url).spawn();
    r.map(|_| ()).map_err(|e| e.to_string())
}

// ---- Fonts: the families installed on this computer, and their files (embedded into saved PDFs) ----

/// Font family names (fontconfig on Linux).
#[tauri::command]
async fn list_fonts() -> Vec<String> {
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let out = std::process::Command::new("fc-list")
            .args(["--format", "%{family[0]}\\n", ":"])
            .output();
        if let Ok(o) = out {
            let mut v: Vec<String> = String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty() && !l.starts_with('.'))
                .collect();
            v.sort_by_key(|a| a.to_lowercase());
            v.dedup();
            return v;
        }
    }
    Vec::new()
}

/// The regular (or bold/italic) TrueType/OpenType file of a family, only when that family is installed.
#[tauri::command]
async fn font_file(family: String, bold: bool, italic: bool) -> Result<Response, String> {
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if family.is_empty() || family.contains(['\0', ':', '\n']) {
            return Err("bad font name".into());
        }
        let pattern = format!(
            "{}:weight={}:slant={}",
            family.replace('-', "\\-"),
            if bold { 200 } else { 80 },
            if italic { 100 } else { 0 }
        );
        let o = std::process::Command::new("fc-match")
            .args(["--format", "%{file}\\n%{family}\\n%{index}", &pattern])
            .output()
            .map_err(|e| e.to_string())?;
        let txt = String::from_utf8_lossy(&o.stdout).into_owned();
        let mut it = txt.lines();
        let (file, fams, index) = (it.next().unwrap_or(""), it.next().unwrap_or(""), it.next().unwrap_or("0"));
        if !fams.split(',').any(|f| f.trim().eq_ignore_ascii_case(&family)) {
            return Err("font not installed".into());
        }
        let ext = Path::new(file).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if index != "0" || !(ext == "ttf" || ext == "otf") {
            return Err("font file type not supported".into());
        }
        return fs::read(file).map(Response::new).map_err(|e| e.to_string());
    }
    #[allow(unreachable_code)]
    Err("not supported here".into())
}

// ---- Web AI panel: the AI website in a second web view laid over the sidebar's Web tab ----

const WEB: &str = "web";
const BRIDGE: &str = include_str!("web-bridge.js");

fn https(url: &str) -> Result<Url, String> {
    let u = Url::parse(url).map_err(|e| e.to_string())?;
    if u.scheme() != "https" {
        return Err("only https sites".into());
    }
    Ok(u)
}

/// Linux: Tauri stacks a second web view under the first. Put both in a GtkOverlay instead,
/// so the web panel floats over the sidebar at the place the page asks for.
#[cfg(target_os = "linux")]
fn float_over_main(wv: &tauri::Webview) {
    let _ = wv.with_webview(|p| {
        use gtk::prelude::*;
        let child: gtk::Widget = p.inner().upcast();
        let Some(vbox) = child.parent().and_then(|w| w.downcast::<gtk::Box>().ok()) else { return };
        let Some(main) = vbox.children().into_iter().find(|w| w != &child) else { return };
        let ov = gtk::Overlay::new();
        vbox.remove(&main);
        vbox.remove(&child);
        ov.add(&main);
        ov.add_overlay(&child);
        child.set_halign(gtk::Align::Start);
        child.set_valign(gtk::Align::Start);
        vbox.pack_start(&ov, true, true, 0);
        ov.show();
        main.show();
    });
}

/// Where the web panel goes (CSS pixels of the main page) and whether it shows.
#[tauri::command]
async fn web_place(app: AppHandle, x: f64, y: f64, w: f64, h: f64, visible: bool) -> Result<(), String> {
    let Some(wv) = app.get_webview(WEB) else { return Ok(()) };
    let (w, h) = (w.max(1.0), h.max(1.0));
    #[cfg(target_os = "linux")]
    {
        wv.with_webview(move |p| {
            use gtk::prelude::*;
            let c: gtk::Widget = p.inner().upcast();
            c.set_margin_start(x.round() as i32);
            c.set_margin_top(y.round() as i32);
            c.set_size_request(w.round() as i32, h.round() as i32);
            c.set_visible(visible);
            if let Some(parent) = c.parent() {
                parent.queue_resize();
            }
        })
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "linux"))]
    {
        wv.set_bounds(tauri::Rect {
            position: LogicalPosition::new(x, y).into(),
            size: LogicalSize::new(w, h).into(),
        })
        .map_err(|e| e.to_string())?;
        if visible { wv.show() } else { wv.hide() }.map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Show an AI website in the panel (creates the panel the first time).
#[tauri::command]
async fn web_open(app: AppHandle, url: String, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
    let u = https(&url)?;
    if let Some(wv) = app.get_webview(WEB) {
        wv.navigate(u).map_err(|e| e.to_string())?;
    } else {
        let win = app.get_window("main").ok_or("no window")?;
        let app2 = app.clone();
        let builder = WebviewBuilder::new(WEB, WebviewUrl::External(u))
            .initialization_script(BRIDGE)
            .on_navigation(move |u| {
                if u.scheme() == "inkwell" {
                    if u.host_str() == Some("save") {
                        let _ = app2.emit("web-save", ());
                    }
                    return false;
                }
                matches!(u.scheme(), "https" | "http" | "about" | "blob" | "data")
            })
            .on_new_window(|u, _| {
                // Links that want a new tab open in the normal browser.
                if matches!(u.scheme(), "https" | "http") {
                    let _ = launch(u.as_str());
                }
                tauri::webview::NewWindowResponse::Deny
            });
        let wv = win
            .add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(w.max(1.0), h.max(1.0)))
            .map_err(|e| e.to_string())?;
        #[cfg(target_os = "linux")]
        float_over_main(&wv);
        let _ = wv;
    }
    web_place(app, x, y, w, h, true).await
}

/// The page the panel shows now (the chat to reopen next time).
#[tauri::command]
async fn web_url(app: AppHandle) -> Option<String> {
    app.get_webview(WEB)?.url().ok().map(|u| u.to_string())
}

/// Run one of the bridge calls in the panel's page; returns its result as JSON text.
#[tauri::command]
async fn web_eval(app: AppHandle, js: String) -> Result<String, String> {
    let wv = app.get_webview(WEB).ok_or("the web panel is not open")?;
    let (tx, rx) = std::sync::mpsc::channel();
    wv.eval_with_callback(js, move |r| {
        let _ = tx.send(r);
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(std::time::Duration::from_secs(10))
        .map_err(|_| "the site did not answer".to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_file,
            file_size,
            write_file,
            startup_files,
            open_external,
            list_fonts,
            font_file,
            web_open,
            web_place,
            web_url,
            web_eval
        ])
        .run(tauri::generate_context!())
        .expect("error while running Inkwell PDF");
}
