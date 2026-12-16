#!/usr/bin/env python3
"""dbbench-suite 实时仪表盘后端。

纯标准库实现，不需要额外 pip install 任何包。
只绑定 127.0.0.1，仅供本机浏览器查看结果，不对外网暴露。

用法:
    python3 server.py <live_dir> <port>

<live_dir> 下由 dbbench.sh / lib/dashboard.sh 维护三个文件：
    meta.json      当前运行状态快照(只由主进程整体重写)
    history.jsonl  已完成用例，一行一个 JSON 对象(追加写)
    points.jsonl   当前用例的周期性采样点，一行一个 JSON 对象(追加写，每个新用例开始前清空)
本 server 只负责只读地把这三个文件合并成一个 /api/status 接口，不做任何写入。
"""
import http.server
import json
import os
import socketserver
import sys

LIVE_DIR = sys.argv[1] if len(sys.argv) > 1 else "."
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8089
STATIC_DIR = os.path.dirname(os.path.abspath(__file__))

# 最多保留最近多少个采样点，避免单个场景跑很久时把前端画爆/传输变慢
MAX_POINTS = 120
# 历史记录最多返回多少条，避免场景*并发档数很多时响应体过大
MAX_HISTORY = 500


def _read_json_file(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            content = f.read().strip()
            if not content:
                return default
            return json.loads(content)
    except (FileNotFoundError, json.JSONDecodeError, ValueError, OSError):
        return default


def _read_jsonl(path, max_lines=None):
    items = []
    try:
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    items.append(json.loads(line))
                except json.JSONDecodeError:
                    # 读到正在被写入的半行，直接跳过，下次轮询自然就齐了
                    continue
    except (FileNotFoundError, OSError):
        return []
    if max_lines:
        items = items[-max_lines:]
    return items


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC_DIR, **kwargs)

    def log_message(self, fmt, *args):
        pass  # 静默，避免每 2 秒一次轮询把终端刷屏

    def do_GET(self):
        if self.path.startswith("/api/status"):
            meta = _read_json_file(
                os.path.join(LIVE_DIR, "meta.json"),
                {"label": "", "status": "waiting", "current": {}, "total_jobs": 0, "completed_jobs": 0},
            )
            history = _read_jsonl(os.path.join(LIVE_DIR, "history.jsonl"), MAX_HISTORY)
            points = _read_jsonl(os.path.join(LIVE_DIR, "points.jsonl"), MAX_POINTS)
            payload = {"meta": meta, "history": history, "points": points}
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path in ("", "/"):
            self.path = "/index.html"
        return super().do_GET()


class ReuseAddrServer(socketserver.TCPServer):
    allow_reuse_address = True


def main():
    with ReuseAddrServer(("127.0.0.1", PORT), Handler) as httpd:
        httpd.serve_forever()


if __name__ == "__main__":
    main()
