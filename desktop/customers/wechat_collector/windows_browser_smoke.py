"""Windows 构建机测试：由网页协议唤起助手并观察授权页。"""
import os
import json
from pathlib import Path
import re
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlsplit
from urllib.request import Request, urlopen


def authorization_fragment_valid(fragment):
    parsed = urlsplit(fragment.lstrip('#'))
    query = parse_qs(parsed.query)
    return (parsed.path == '/collector/authorize' and set(query) == {'port', 'challenge', 'state'}
            and all(len(value) == 1 for value in query.values())
            and query['port'][0].isdigit() and 1 <= int(query['port'][0]) <= 65535
            and all(re.fullmatch(r'[A-Za-z0-9_-]{43,128}', query[key][0]) for key in ('challenge', 'state')))


def mock_erp_response(path):
    return {
        '/api/auth/me': {'username': 'smoke-test'},
        '/api/auth/collector-exchange': {'username': 'smoke-test', 'access_token': 'synthetic-token'},
        '/api/wechat/bridge-proof': {'proof': 'synthetic-proof'},
        '/api/auth/logout': {},
    }.get(path)


def main(executable):
    import winreg

    app = Path(executable).resolve(strict=True)
    offline = threading.Event()
    rejected = threading.Event()
    visited = threading.Event()
    page_loaded = threading.Event()
    # CI runners may lack an interactive default browser. Only the test app
    # inherits this browser command. Use forward slashes for webbrowser/shlex.
    chrome = Path(os.environ['PROGRAMFILES']) / 'Google/Chrome/Application/chrome.exe'
    profile = Path(os.environ['RUNNER_TEMP']) / 'collector-browser'
    browser = f'"{chrome.resolve(strict=True).as_posix()}" --headless=new --no-first-run --user-data-dir="{profile.as_posix()}" "%s" &'
    environment = dict(os.environ, BROWSER=browser)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args): pass
        def do_GET(self):
            parsed = urlsplit(self.path)
            if parsed.path.startswith('/api/'):
                return self.respond_api(parsed.path)
            if parsed.path == '/capture':
                values = parse_qs(parsed.query).get('fragment', [])
                if len(values) == 1 and authorization_fragment_valid(values[0]): visited.set()
                self.send_response(204); self.end_headers(); return
            page_loaded.set()
            body = b"""<script>
              const fragment = location.hash;
              fetch('/capture?fragment=' + encodeURIComponent(fragment)).then(() => {
                const query = new URLSearchParams(fragment.split('?')[1]);
                location.href = 'http://127.0.0.1:' + query.get('port') + '/callback?code=synthetic-code&state=' + encodeURIComponent(query.get('state'));
              });
            </script>"""
            self.send_response(200); self.send_header('Content-Type', 'text/html'); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
        def do_POST(self):
            self.rfile.read(int(self.headers.get('Content-Length', '0')))
            self.respond_api(urlsplit(self.path).path)
        def respond_api(self, path):
            if offline.is_set() and path == '/api/auth/me':
                rejected.set()
                self.send_error(503)
                return
            value = mock_erp_response(path)
            if value is None: self.send_error(404); return
            body = json.dumps(value).encode()
            self.send_response(200); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    process = subprocess.Popen([str(app)], env=environment)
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
        lock = Path(os.environ['LOCALAPPDATA']) / 'YiyouxuanWechat' / 'launch' / 'instance.lock'
        while not lock.exists():
            if time.monotonic() >= deadline: raise RuntimeError('首个助手未启动')
            time.sleep(.2)
        origin = f'http://127.0.0.1:{server.server_port}'
        os.startfile('yiyouxuan-wechat://open?server=' + quote(origin, safe=''))
        if not visited.wait(90):
            trace = Path(os.environ['LOCALAPPDATA']) / 'collector-smoke.log'
            if trace.exists(): print(trace.read_text())
            print('助手存活', process.poll() is None, '请求待处理', (lock.parent / 'pending.url').exists(),
                  '浏览器启动', profile.exists(), '授权页已访问', page_loaded.is_set())
            raise RuntimeError('网页唤起助手后，未检测到有效的 ERP 授权页')
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            try:
                req = Request('http://127.0.0.1:28761/status', headers={'Origin': origin})
                with urlopen(req, timeout=2) as response: status = json.load(response)
                if status.get('challenge') and status.get('proof') == 'synthetic-proof': break
            except (OSError, ValueError): pass
            time.sleep(.5)
        else: raise RuntimeError('助手未完成模拟 ERP 登录并启动网页连接')
        req = Request('http://127.0.0.1:28761/bind', data=b'{"code":"synthetic-code"}', headers={'Origin': origin, 'Content-Type': 'application/json'})
        with urlopen(req, timeout=5) as response: bound = json.load(response)
        if not bound.get('session'): raise RuntimeError('网页未能绑定已登录的助手')
        from urllib.error import HTTPError
        check = Request('http://127.0.0.1:28761/command', data=b'{"command":"version","data":{}}',
                        headers={'Origin': origin, 'X-Collector-Session': bound['session'], 'Content-Type': 'application/json'})
        offline.set()
        try:
            with urlopen(check, timeout=5):
                raise RuntimeError('ERP 离线时不应放行指令')
        except HTTPError as exc:
            if exc.code != 503: raise
        offline.clear()
        with urlopen(check, timeout=5) as response:
            if not json.load(response).get('version'): raise RuntimeError('原会话未恢复')
        print('Windows ERP 短暂断线后原会话恢复通过')
        owner = subprocess.check_output([
            'pwsh', '-NoProfile', '-Command',
            '(Get-NetTCPConnection -State Listen -LocalPort 28761).OwningProcess'
        ], text=True).strip()
        if owner != str(process.pid): raise RuntimeError('连接未由原助手窗口接管')
        subprocess.run(['taskkill', '/F', '/T', '/IM', app.name], capture_output=True, check=False)
        process.wait(timeout=10)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            try:
                with urlopen(Request('http://127.0.0.1:28761/status', headers={'Origin': origin}), timeout=1): pass
            except OSError: break
            time.sleep(.2)
        else: raise RuntimeError('旧助手进程未退出')
        rejected.clear()
        offline.set()
        process = subprocess.Popen([str(app)], env=environment)
        if not rejected.wait(20): raise RuntimeError('未触发启动时离线测试')
        time.sleep(.5)
        offline.clear()
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            try:
                with urlopen(Request('http://127.0.0.1:28761/status', headers={'Origin': origin}), timeout=2) as response:
                    restored = json.load(response)
                if restored.get('proof') == 'synthetic-proof': break
            except (OSError, ValueError): pass
            time.sleep(.5)
        else: raise RuntimeError('助手重新启动后未恢复 ERP 登录')
        print('Windows 网页唤起、模拟授权、助手绑定及重启恢复登录验证通过')
    finally:
        server.shutdown(); server.server_close(); thread.join(timeout=5)
        subprocess.run(['taskkill', '/F', '/T', '/IM', app.name], capture_output=True, check=False)


if __name__ == '__main__':
    main(sys.argv[1])
