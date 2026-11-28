"""Serve the extension folder as a web page plus a fake OpenAI-compatible API.

    python3 -I tests/mock_server.py [port] [sample.pdf]

Open http://localhost:<port>/viewer.html, set AI base URL to
http://localhost:<port>/v1 (any key). /sample.pdf serves the given PDF.
"""
import json, os, sys, time
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
SAMPLE = sys.argv[2] if len(sys.argv) > 2 else None
LOG = []


class H(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.path == "/v1/models":
            body = json.dumps({"data": [
                {"id": "mock/fast", "name": "Mock Fast", "pricing": {"prompt": "0", "completion": "0"}, "context_length": 100000},
                {"id": "mock/smart", "name": "Mock Smart", "pricing": {"prompt": "0.000001", "completion": "0.000002"}},
            ]}).encode()
            return self._send(200, body, "application/json")
        if self.path == "/v1/_log":
            return self._send(200, json.dumps(LOG[-5:]).encode(), "application/json")
        if self.path.startswith("/sample.pdf") and SAMPLE:
            with open(SAMPLE, "rb") as f:
                return self._send(200, f.read(), "application/pdf")
        return super().do_GET()

    def _send(self, code, body, ctype):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            return self._send(404, b"{}", "application/json")
        req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
        LOG.append({"auth": self.headers.get("Authorization"), "model": req.get("model"),
                    "messages": [{"role": m["role"], "content": m["content"] if isinstance(m["content"], str) else
                                  [p.get("type") for p in m["content"]]} for m in req["messages"]]})
        sys_msg = req["messages"][0]["content"]
        user = req["messages"][-1]["content"]
        if req.get("model") == "mock/error":
            return self._send(401, json.dumps({"error": {"message": "No auth credentials found"}}).encode(), "application/json")
        if "Reply with JSON only" in sys_msg:
            answer = json.dumps({"results": [
                {"page": 2, "quote": "Photosynthesis converts light energy", "why": "Defines the process."},
                {"page": 3, "quote": "Chlorophyll absorbs mostly blue", "why": "Explains the pigment."},
            ]})
        else:
            has_img = not isinstance(user, str)
            answer = ("## Summary\n\nThe document explains **photosynthesis** in plants [p. 2]. "
                      "Chlorophyll absorbs blue and red light [p. 3], and the light reactions happen in the thylakoids [pp. 3-4].\n\n"
                      "- Inputs: water, carbon dioxide, light [p. 2]\n- Output: glucose and oxygen [p. 4]\n\n"
                      "`<script>alert(1)</script>` stays text." + (" (page image received)" if has_img else ""))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        self.wfile.write(b": OPENROUTER PROCESSING\n\n")
        for i in range(0, len(answer), 12):
            chunk = {"choices": [{"delta": {"content": answer[i:i + 12]}}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            self.wfile.flush()
            time.sleep(0.01)
        self.wfile.write(b"data: [DONE]\n\n")


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
