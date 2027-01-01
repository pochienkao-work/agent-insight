"""開發用 mock Ingest Service（D4）：只用來驗證設定載入、Token 驗證與阻擋行為。僅綁定 127.0.0.1。

用法：python dev/mock_ingest.py <token> [port]
"""
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = sys.argv[1]
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8100


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def authorized(self):
        return self.headers.get("Authorization") == f"Bearer {TOKEN}"

    def do_GET(self):
        if self.path == "/api/ingest/health":
            return self.reply(200, {"status": "ok"})
        if not self.authorized():
            return self.reply(401, {"detail": "invalid token"})
        self.reply(200, {"version": "mock", "generatedAt": "", "prices": [], "aliases": [], "retention": {"detailDays": 180}})

    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        self.reply(200 if self.authorized() else 401, {"status": "mock"})

    def log_message(self, *args):
        pass


ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
