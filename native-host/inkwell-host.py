#!/usr/bin/env python3
"""Inkwell PDF save helper: a native messaging host (com.hafij.inkwell) for the Inkwell PDF extension.

Browsers do not let an extension write back to a PDF it opened from disk. This helper does exactly that
and nothing more: it writes a .pdf or .xopp file at the path Inkwell opened it from. It refuses other
file types, relative paths, and a PDF that changed on disk since Inkwell opened it (size check).
Only the Inkwell extension can start it (allowed_origins in the host manifest). Python 3.8+, stdlib only.

Protocol (JSON, Chrome native messaging framing; every request has "rid", echoed in the reply):
  {"op":"ping"}                                   -> {"ok":true,"version":...}
  {"op":"stat","path":P}                          -> {"ok":true,"size":N,"mtime":T} | {"ok":false,"error":...}
  {"op":"begin","id":I,"path":P,"size":N,"expectSize":N|null}
  {"op":"chunk","id":I,"data":BASE64}
  {"op":"commit","id":I}                          -> {"ok":true,"size":N}
"""
import base64
import json
import os
import shutil
import struct
import sys
import tempfile

VERSION = "1.0.0"
EXTS = (".pdf", ".xopp")
MAX_SIZE = 2 * 1024 ** 3
uploads = {}


def read_msg():
    head = sys.stdin.buffer.read(4)
    if len(head) < 4:
        return None
    n = struct.unpack("<I", head)[0]
    return json.loads(sys.stdin.buffer.read(n).decode("utf-8"))


def send(obj):
    data = json.dumps(obj).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def check_path(p, must_exist):
    if not isinstance(p, str) or not os.path.isabs(p):
        raise ValueError("not an absolute path")
    p = os.path.normpath(p)
    if not p.lower().endswith(EXTS):
        raise ValueError("only .pdf and .xopp files can be written")
    if os.path.islink(p):
        p = os.path.realpath(p)
    if must_exist and not os.path.isfile(p):
        raise ValueError("file not found: " + p)
    if not os.path.isdir(os.path.dirname(p)):
        raise ValueError("folder not found: " + os.path.dirname(p))
    return p


def write_file(p, data, expect_size):
    exists = os.path.isfile(p)
    if exists and expect_size is not None and os.path.getsize(p) != expect_size:
        raise ValueError("changed on disk")
    folder = os.path.dirname(p)
    tmp = None
    try:
        # Write a temp file next to it, then swap it in, so a crash never leaves half a PDF.
        fd, tmp = tempfile.mkstemp(prefix=".inkwell-", suffix=".tmp", dir=folder)
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        if exists:
            try:
                shutil.copymode(p, tmp)
            except OSError:
                pass
        os.replace(tmp, p)
        tmp = None
    except OSError:
        if tmp:
            try:
                os.unlink(tmp)
            except OSError:
                pass
        # Some file systems refuse the swap: write in place instead.
        with open(p, "r+b" if exists else "wb") as f:
            f.write(data)
            f.truncate()
            f.flush()
            os.fsync(f.fileno())


def handle(m):
    op = m.get("op")
    if op == "ping":
        return {"ok": True, "version": VERSION}
    if op == "stat":
        p = check_path(m.get("path"), True)
        st = os.stat(p)
        return {"ok": True, "size": st.st_size, "mtime": st.st_mtime}
    if op == "begin":
        size = int(m.get("size", -1))
        if size < 0 or size > MAX_SIZE:
            raise ValueError("bad size")
        p = check_path(m.get("path"), m.get("path", "").lower().endswith(".pdf"))
        uploads[m["id"]] = {"path": p, "size": size, "expect": m.get("expectSize"), "buf": bytearray()}
        return {"ok": True}
    if op == "chunk":
        u = uploads[m["id"]]
        u["buf"] += base64.b64decode(m.get("data", ""))
        if len(u["buf"]) > u["size"]:
            raise ValueError("too much data")
        return {"ok": True}
    if op == "commit":
        u = uploads.pop(m["id"])
        if len(u["buf"]) != u["size"]:
            raise ValueError("incomplete upload")
        write_file(u["path"], bytes(u["buf"]), u["expect"])
        return {"ok": True, "size": u["size"]}
    if op == "abort":
        uploads.pop(m.get("id"), None)
        return {"ok": True}
    raise ValueError("unknown op")


def main():
    while True:
        m = read_msg()
        if m is None:
            return
        rid = m.get("rid")
        try:
            r = handle(m)
        except Exception as e:  # report every failure to Inkwell, keep running
            r = {"ok": False, "error": str(e) or e.__class__.__name__}
        r["rid"] = rid
        send(r)


if __name__ == "__main__":
    main()
