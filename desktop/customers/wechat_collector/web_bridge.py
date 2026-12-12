"""网页与本机助手之间的回环连接；网页需先验证 ERP 签发的设备证明。"""
import base64
import hashlib
import hmac
import json
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from desktop.customers.wechat_collector.collector import CollectorError
from desktop.customers.wechat_collector.transport import ErpClient


class BridgeIdentity:
    def __init__(self, client, username):
        self.client, self.server, self.username = client, client.server, username

    def request(self, path, payload):
        self.validate()
        return self.client.request(path, payload)

    def validate(self):
        if self.client.get('/auth/me').get('username') != self.username:
            raise CollectorError('助手登录账号已变化')

    def exchange(self, code, verifier):
        temporary = ErpClient(self.server)
        username = temporary.exchange(code, verifier)
        try:
            if username != self.username or self.client.get('/auth/me').get('username') != self.username:
                raise CollectorError('网页和助手的 ERP 账号不同')
            return username
        finally:
            try: temporary.request('/auth/logout', {})
            except CollectorError: pass


class WebBridge:
    def __init__(self, client, dispatch, *, port=28761):
        self.client, self.origin, self.dispatch = client, client.server, dispatch
        self.verifier = secrets.token_urlsafe(48)
        self.challenge = base64.urlsafe_b64encode(hashlib.sha256(self.verifier.encode()).digest()).rstrip(b'=').decode()
        self.session, self.expires = None, 0
        self.lock = threading.Lock()
        bridge = self

        class Handler(BaseHTTPRequestHandler):
            def setup(self):
                super().setup()
                self.connection.settimeout(5)

            def log_message(self, *_args):
                pass

            def respond(self, status, value):
                body = json.dumps(value, ensure_ascii=False).encode()
                self.send_response(status)
                if self.headers.get('Origin') == bridge.origin:
                    self.send_header('Access-Control-Allow-Origin', bridge.origin)
                    self.send_header('Vary', 'Origin')
                    self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
                    self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Collector-Session')
                    if self.headers.get('Access-Control-Request-Private-Network') == 'true':
                        self.send_header('Access-Control-Allow-Private-Network', 'true')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def allowed(self):
                if self.headers.get('Origin') != bridge.origin:
                    self.respond(403, {'error': '来源未授权'})
                    return False
                return True

            def do_OPTIONS(self):
                if self.allowed(): self.respond(200, {})

            def connection_error(self, exc):
                if exc.code == 'auth_expired':
                    return self.respond(401, {'error': '助手授权已过期，请点击「连接微信」重新授权'})
                if exc.code == 'erp_unavailable':
                    return self.respond(503, {'error': 'ERP 暂时不可用，请检查网络或稍后重试'})
                return self.respond(400, {'error': str(exc)})

            def do_GET(self):
                if not self.allowed(): return
                if self.path != '/status': return self.respond(404, {'error': '未找到'})
                try:
                    proof = bridge.client.request('/wechat/bridge-proof', {'challenge': bridge.challenge})['proof']
                except CollectorError as exc:
                    return self.connection_error(exc)
                except Exception:
                    return self.respond(503, {'error': '助手登录不可用'})
                self.respond(200, {'challenge': bridge.challenge, 'proof': proof})

            def do_POST(self):
                if not self.allowed(): return
                try:
                    size = int(self.headers.get('Content-Length', '0'))
                    if not 0 < size <= 65536: raise ValueError
                    payload = json.loads(self.rfile.read(size))
                    if not isinstance(payload, dict): raise ValueError
                except (ValueError, UnicodeError):
                    return self.respond(400, {'error': '请求无效'})
                if self.path == '/bind':
                    code = payload.get('code')
                    if set(payload) != {'code'} or not isinstance(code, str) or not 0 < len(code) <= 4096:
                        return self.respond(400, {'error': '授权请求无效'})
                    try:
                        with bridge.lock:
                            username = bridge.client.exchange(code, bridge.verifier)
                            bridge.session = secrets.token_urlsafe(32)
                            # 每条指令仍在线校验助手凭证；上限与可配置登录时长一致。
                            bridge.expires = time.monotonic() + 720 * 3600
                            session = bridge.session
                    except Exception:
                        return self.respond(401, {'error': '授权失败，请重新连接'})
                    return self.respond(200, {'username': username, 'session': session})
                if self.path != '/command': return self.respond(404, {'error': '未找到'})
                token = self.headers.get('X-Collector-Session', '')
                if not token.isascii() or not bridge.session or time.monotonic() >= bridge.expires or not hmac.compare_digest(token, bridge.session):
                    return self.respond(401, {'error': '连接已失效，请重新连接'})
                if set(payload) != {'command', 'data'} or not isinstance(payload['command'], str) or not isinstance(payload['data'], dict):
                    return self.respond(400, {'error': '请求无效'})
                try:
                    bridge.client.validate()
                    result = bridge.dispatch(payload['command'], payload['data'])
                except CollectorError as exc:
                    return self.connection_error(exc)
                except Exception:
                    return self.respond(400, {'error': '操作失败，请检查助手状态'})
                self.respond(200, result)

        self.server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
        self.port = self.server.server_port
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def start(self):
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
