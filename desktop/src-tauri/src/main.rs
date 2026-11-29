// Inkwell PDF desktop app: the extension's viewer in a Tauri window, plus file access.
// The page may only read and write .pdf and .xopp files, by absolute path.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::ipc::{InvokeBody, Request, Response};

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
    #[cfg(target_os = "windows")]
    let r = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &url])
        .spawn();
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = std::process::Command::new("xdg-open").arg(&url).spawn();
    r.map(|_| ()).map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_file,
            file_size,
            write_file,
            startup_files,
            open_external
        ])
        .run(tauri::generate_context!())
        .expect("error while running Inkwell PDF");
}
