// Share: a copy of the PDF in the app's own folder, handed to the mail app, the clipboard or the file manager.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const KEEP = 24 * 3600 * 1000;
const MAX = 1 << 30;

function safeName(name) {
  let n = path.basename(String(name || "")).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/\.pdf$/i, "").replace(/^[.\s]+|[.\s]+$/g, "");
  while (Buffer.byteLength(n) > 200) n = [...n].slice(0, -1).join("");
  return (n || "document") + ".pdf";
}

/** Remove copies older than a day: the app they went to may still be reading a newer one. */
function clean(dir, now = Date.now()) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const d of names) {
    const p = path.join(dir, d);
    try { if (now - fs.statSync(p).mtimeMs > KEEP) fs.rmSync(p, { recursive: true, force: true }); } catch {}
  }
}

function put(dir, name, bytes) {
  const data = Buffer.from(bytes || []);
  if (data.length > MAX) throw new Error("the PDF is too large to share");
  if (!data.subarray(0, 1024).includes("%PDF-")) throw new Error("not a PDF");
  fs.mkdirSync(dir, { recursive: true });
  clean(dir);
  const file = path.join(fs.mkdtempSync(path.join(dir, "s-")), safeName(name));
  fs.writeFileSync(file, data, { mode: 0o600 });
  return file;
}

const run = (cmd, args, env) => new Promise((res, rej) => {
  execFile(cmd, args, { timeout: 20000, windowsHide: true, env: { ...process.env, ...env } }, (err) => (err ? rej(err) : res()));
});

/** The formats file managers and chat apps look for when a file is pasted. */
function fileFormats(file) {
  const url = pathToFileURL(file).href;
  return { "text/uri-list": url + "\r\n", 'electron application/osclipboard;format="x-special/gnome-copied-files"': "copy\n" + url };
}

function create({ dir, clipboard, ClipboardItem, shell, platform = process.platform, exec = run }) {
  return async function share(name, bytes, how) {
    if (!["email", "copy", "folder"].includes(how)) throw new Error("unknown share action");
    if (how === "email" && platform === "win32") throw new Error("not available on Windows");
    const file = put(dir, name, bytes);
    if (how === "folder") shell.showItemInFolder(file);
    else if (how === "email") {
      await exec("xdg-email", ["--attach", file]).catch(() => { throw new Error("no mail app could be opened"); });
    } else if (platform === "win32") {
      // The path goes in through the environment, so no file name can become PowerShell code.
      await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", "Set-Clipboard -LiteralPath $env:INKWELL_SHARE_FILE"], { INKWELL_SHARE_FILE: file })
        .catch(() => { throw new Error("the file could not be copied"); });
    } else await clipboard.write([new ClipboardItem(fileFormats(file))]);
  };
}

module.exports = { create, put, clean, safeName };
