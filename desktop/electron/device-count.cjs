// Counts this device once a day, so the developer knows how many devices use the app. It sends the app's
// name, its version, the system and a code. The code is a hash of the app, the month and the device's own
// machine number: the same all month, also after a reinstall, and another one next month. The machine
// number never leaves the device. No name, file or account is sent. Settings › "Count this device" turns it off.
"use strict";
const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");
const { execFile } = require("child_process");

const SERVER = "https://app-counter.hafijbd.workers.dev";
const APP = "reefora-pdf";
const FIRST_WAIT = 24 * 3600e3; // a new device waits, so that it can be turned off before anything is sent

async function machine() {
  if (process.platform === "win32") {
    return new Promise((res) => execFile("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"], { windowsHide: true },
      (err, out) => res(err ? null : /REG_SZ\s+(\S{36})/.exec(out)?.[1] ?? null)));
  }
  for (const file of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    try {
      const id = fs.readFileSync(file, "utf8").trim();
      if (id.length === 32) return id;
    } catch {}
  }
  return null;
}
const codeOf = (day, id) => createHash("sha256").update(`${APP}|${day.slice(0, 7)}|${id}`).digest("hex");

function create({ file, version, server = SERVER, number = machine, now = Date.now }) {
  const load = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch { return {}; } };
  const save = (data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + ".tmp", JSON.stringify(data)); fs.renameSync(file + ".tmp", file); };
  const enabled = () => load().off !== true;
  const setEnabled = (on) => save({ ...load(), off: !on });
  /** Sends when this device was not counted today. Answers "sent", or why it did not send. */
  async function tick() {
    const data = load(), t = now(), day = new Date(t).toISOString().slice(0, 10);
    if (data.off === true) return "off";
    if (typeof data.since !== "number") { save({ ...data, since: t }); return "new"; }
    if (t >= data.since && t - data.since < FIRST_WAIT) return "new";
    if (data.day === day) return "today";
    const id = await number();
    if (!id) return "no machine number";
    const os = { win32: "windows", darwin: "macos" }[process.platform] || "linux";
    const r = await fetch(server + "/v1/count", {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ app: APP, version, os, code: codeOf(day, id) }),
    });
    if (r.status !== 204) return `the counter answered ${r.status}`;
    save({ ...load(), day }); // the setting may have changed meanwhile
    return "sent";
  }
  /** Looks a few seconds from now and then every hour, while the app is open. Offline: the next look tries again. */
  function start() {
    const look = () => tick().catch(() => {});
    setTimeout(look, 10e3).unref();
    setInterval(look, 3600e3).unref();
  }
  return { enabled, setEnabled, tick, start };
}
module.exports = { create, codeOf };
