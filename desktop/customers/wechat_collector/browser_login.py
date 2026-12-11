"""通过本机回环和一次性验证值完成 ERP 网页授权。"""
import base64
import hashlib
import hmac
import secrets
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit

from desktop.customers.wechat_collector.collector import CollectorError


def login_via_browser(client, *, open_browser=None, timeout=120):
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode('ascii')).digest()).rstrip(b'=').decode('ascii')
    state = secrets.token_urlsafe(32)
    result = []

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(3)
        def log_message(self, *_args):
            pass  # 授权码不能写入日志。
        def do_GET(self):
            try:
                parsed = urlsplit(self.path)
                query = parse_qs(parsed.query, strict_parsing=True, max_num_fields=2)
                valid = (parsed.path == '/callback' and not parsed.fragment and set(query) == {'code', 'state'}
                         and len(query['code']) == len(query['state']) == 1 and len(query['code'][0]) <= 4096
                         and hmac.compare_digest(query['state'][0], state))
            except (ValueError, TypeError):
                valid = False
            if not valid:
                self.send_error(400, 'Invalid callback')
                return
            result.append(query['code'][0])
            body = '授权请求已送达，请返回 ERP 页面等待自动连接。'.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Referrer-Policy', 'no-referrer')
            self.end_headers()
            self.wfile.write(body)

    try:
        with HTTPServer(('127.0.0.1', 0), Handler) as server:
            server.timeout = 1
            query = urlencode({'port': server.server_port, 'challenge': challenge, 'state': state})
            url = client.server + '/#/collector/authorize?' + query
            if not (open_browser or webbrowser.open)(url):
                raise CollectorError('无法打开 ERP 授权网页')
            deadline = time.monotonic() + timeout
            while not result and time.monotonic() < deadline:
                server.handle_request()
            if not result: raise CollectorError('网页授权超时，请重新连接')
    except OSError as exc:
        raise CollectorError('本机授权回调不可用，请检查网络设置') from exc
    return client.exchange(result[0], verifier)
