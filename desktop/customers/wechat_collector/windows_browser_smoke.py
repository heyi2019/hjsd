"""Windows 构建机测试：由网页协议唤起助手并观察授权页。"""
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlsplit


def authorization_fragment_valid(fragment):
    parsed = urlsplit(fragment.lstrip('#'))
    query = parse_qs(parsed.query)
    return (parsed.path == '/collector/authorize' and set(query) == {'port', 'challenge', 'state'}
            and all(len(value) == 1 for value in query.values())
            and query['port'][0].isdigit() and 1 <= int(query['port'][0]) <= 65535
            and all(re.fullmatch(r'[A-Za-z0-9_-]{43,128}', query[key][0]) for key in ('challenge', 'state')))


def main(executable):
    import winreg

    app = Path(executable).resolve(strict=True)
    visited = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args): pass
        def do_GET(self):
            parsed = urlsplit(self.path)
            if parsed.path == '/capture':
                values = parse_qs(parsed.query).get('fragment', [])
                if len(values) == 1 and authorization_fragment_valid(values[0]): visited.set()
                self.send_response(204); self.end_headers(); return
            body = b"<script>fetch('/capture?fragment='+encodeURIComponent(location.hash))</script>"
            self.send_response(200); self.send_header('Content-Type', 'text/html'); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    process = subprocess.Popen([str(app)])
    try:
        key = r'Software\Classes\yiyouxuan-wechat\shell\open\command'
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            if process.poll() is not None: raise RuntimeError('助手启动后意外退出')
            try:
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as handle:
                    command, _ = winreg.QueryValueEx(handle, '')
                if command == f'"{app}" "%1"': break
            except FileNotFoundError: pass
            time.sleep(.5)
        else: raise RuntimeError('助手未注册网页唤起协议')
        origin = f'http://127.0.0.1:{server.server_port}'
        os.startfile('yiyouxuan-wechat://open?server=' + quote(origin, safe=''))
        if not visited.wait(90): raise RuntimeError('网页唤起助手后，未检测到有效的 ERP 授权页')
        print('Windows 网页协议唤起与授权页打开验证通过')
    finally:
        server.shutdown(); server.server_close(); thread.join(timeout=5)
        subprocess.run(['taskkill', '/F', '/T', '/IM', app.name], capture_output=True, check=False)


if __name__ == '__main__':
    main(sys.argv[1])
