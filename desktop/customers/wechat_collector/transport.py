"""ERP 授权和 wxkit 子进程适配。"""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from urllib.parse import urlencode

from desktop.customers.wechat_collector.collector import CollectorError, validate_server_url


def wxkit_path():
    filename = 'wxkit.exe' if os.name == 'nt' else 'wxkit'
    root = Path(getattr(sys, '_MEIPASS', Path(__file__).parent))
    candidate = root / filename
    return str(candidate) if candidate.is_file() else filename


def run_wxkit(args):
    try:
        completed = subprocess.run([wxkit_path(), *args], capture_output=True, text=True, encoding='utf-8', timeout=240, check=False)
    except subprocess.TimeoutExpired as exc:
        raise CollectorError('微信读取组件运行超时，请检查微信登录状态后重试') from exc
    except OSError as exc:
        raise CollectorError('无法运行微信读取组件，请检查安装及微信状态') from exc
    if completed.returncode:
        # 只识别固定错误特征，绝不向界面或日志回显子进程输出中的路径、凭据或聊天内容。
        stderr = (completed.stderr or '').lower()
        if '检测到微信仍在运行' in stderr:
            raise CollectorError('请完全退出微信后重新初始化密钥，再按提示登录')
        if 'permission denied' in stderr or 'operation not permitted' in stderr:
            raise CollectorError('微信数据访问被拒绝，请检查文件访问权限及系统隐私设置')
        if 'unsupported wechat version' in stderr or '不支持的微信版本' in stderr:
            raise CollectorError('读取组件报告微信版本不受支持，请核对微信和采集助手版本')
        raise CollectorError('微信读取失败：请确认账号、数据库密钥及微信版本')
    try:
        return json.loads(completed.stdout)
    except ValueError as exc:
        raise CollectorError('微信读取组件返回无效数据') from exc


class ErpClient:
    def __init__(self, server):
        self.server = validate_server_url(server)
        self.token = None
        self.draft_scope = None

    def request(self, path, payload=None, method="POST", extra_headers=None):
        headers = {'Content-Type': 'application/json'}
        if self.token:
            headers['Authorization'] = 'Bearer ' + self.token
        if extra_headers:
            headers.update(extra_headers)
        data = None if method == 'GET' else json.dumps(payload or {}, ensure_ascii=False).encode()
        request = Request(self.server + '/api' + path, data=data, headers=headers, method=method)
        try:
            with urlopen(request, timeout=180) as response:
                return json.load(response)
        except HTTPError as exc:
            if exc.code == 401 and path != '/auth/login':
                raise CollectorError('ERP 登录已过期，请重新登录', code='auth_expired') from exc
            if exc.code == 409 and path == '/wechat/batch-analyses':
                try:
                    body = json.loads(exc.read(65536))
                except (OSError, ValueError):
                    body = None
                if isinstance(body, dict) and body.get('code') == 'WECHAT_ANALYSIS_IN_PROGRESS':
                    raise CollectorError('该会话已有未完成分析，请使用“恢复未完成分析”', code='analysis_in_progress') from exc
            raise CollectorError(f'ERP 请求失败（HTTP {exc.code}），请检查账号及同步状态') from exc
        except (URLError, TimeoutError, ValueError) as exc:
            raise CollectorError('ERP 连接失败，请检查网络或服务地址') from exc

    def get(self, path):
        return self.request(path, method="GET")

    def login(self, username, password):
        result = self.request('/auth/login', {'username': username, 'password': password}, extra_headers={'X-ERP-Client': 'wechat-collector'})
        token = result.get('access_token')
        if not isinstance(token, str) or not token:
            raise CollectorError('ERP 登录未返回有效凭证')
        self.token = token
        self.draft_scope = hashlib.sha256((self.server + "\0" + username.strip()).encode()).hexdigest()

    def exchange(self, code, verifier):
        result = self.request('/auth/collector-exchange', {'code': code, 'verifier': verifier})
        token = result.get('access_token') if isinstance(result, dict) else None
        username = result.get('username') if isinstance(result, dict) else None
        if not isinstance(token, str) or not token or not isinstance(username, str) or not username:
            raise CollectorError('ERP 授权结果无效')
        self.token = token
        self.draft_scope = hashlib.sha256((self.server + "\0" + username.strip()).encode()).hexdigest()
        return username

    def upload(self, data):
        raise CollectorError('请通过同步任务上传所选会话')

    def upload_voice(self, message_id, audio):
        if not self.token:
            raise CollectorError('请先登录 ERP')
        if not isinstance(message_id, int) or message_id <= 0:
            raise CollectorError('语音归档标识无效')
        request = Request(self.server + f'/api/wechat/messages/{message_id}/voice', data=audio, headers={'Authorization': 'Bearer ' + self.token, 'Content-Type': 'audio/wav'}, method='PUT')
        try:
            with urlopen(request, timeout=60) as response:
                return json.load(response)
        except HTTPError as exc:
            raise CollectorError(f'语音上传失败（HTTP {exc.code}）') from exc
        except (URLError, TimeoutError, ValueError) as exc:
            raise CollectorError('语音上传失败，请检查网络') from exc

    def upload_image(self, message_id, image):
        if not self.token:
            raise CollectorError('请先登录 ERP')
        if not isinstance(message_id, int) or message_id <= 0:
            raise CollectorError('图片归档标识无效')
        request = Request(self.server + f'/api/wechat/messages/{message_id}/image', data=image, headers={'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/octet-stream'}, method='PUT')
        try:
            with urlopen(request, timeout=60) as response:
                return json.load(response)
        except HTTPError as exc:
            raise CollectorError(f'图片上传失败（HTTP {exc.code}）') from exc
        except (URLError, TimeoutError, ValueError) as exc:
            raise CollectorError('图片上传失败，请检查网络') from exc

    def upload_attachment(self, message_id, filename, data):
        if not self.token or not isinstance(message_id, int) or message_id <= 0:
            raise CollectorError('ERP 登录或附件归档标识无效')
        query = urlencode({'filename': filename, 'identity_confirmed': 'true'})
        request = Request(self.server + f'/api/wechat/messages/{message_id}/attachments?' + query, data=data, headers={'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/octet-stream'}, method='PUT')
        try:
            with urlopen(request, timeout=120) as response:
                return json.load(response)
        except HTTPError as exc:
            raise CollectorError(f'附件上传失败（HTTP {exc.code}）') from exc
        except (URLError, TimeoutError, ValueError) as exc:
            raise CollectorError('附件上传失败，请检查网络') from exc
