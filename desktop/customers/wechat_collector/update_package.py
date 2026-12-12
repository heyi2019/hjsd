"""验证与当前 ERP 同源的分平台签名更新包。"""
import hashlib
import json
import re
from urllib.request import urlopen

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from desktop.customers.wechat_collector.collector import CollectorError, validate_server_url
from desktop.customers.wechat_collector.version import COLLECTOR_VERSION

PUBLIC_KEY = bytes.fromhex('7fbbf2d0ff52e0f22e700baba833decc8b21f42d2dbbe68eed42b92d68783a1e')
FILES = {'windows_x64': 'yiyouxuan-wechat-collector-windows-x64.zip',
         'macos_arm64': 'yiyouxuan-wechat-collector-macos-arm64.tar.xz'}


def signed_payload(platform, version, digest):
    return f'yiyouxuan-collector/{platform}/{version}/{digest}'.encode('ascii')


def verify_release(info, platform, version):
    if not isinstance(version, str) or not re.fullmatch(r'[0-9]{1,6}(?:\.[0-9]{1,6}){2}', version):
        raise CollectorError('更新版本无效')
    if tuple(map(int, version.split('.'))) <= tuple(map(int, COLLECTOR_VERSION.split('.'))):
        raise CollectorError('只能升级到更高版本')
    if not isinstance(info, dict) or info.get(platform) is not True or info.get(platform + '_version') != version:
        raise CollectorError('更新版本已变化，请重新连接')
    digest = info.get(platform + '_sha256')
    try:
        if not isinstance(digest, str) or not re.fullmatch('[0-9a-f]{64}', digest):
            raise ValueError
        signature = bytes.fromhex(info[platform + '_signature'])
        Ed25519PublicKey.from_public_bytes(PUBLIC_KEY).verify(signature, signed_payload(platform, version, digest))
    except (InvalidSignature, ValueError, TypeError, KeyError) as exc:
        raise CollectorError('更新签名无效，请联系管理员') from exc
    return digest


def download(server, platform, version, target):
    base = validate_server_url(server) + '/downloads/'
    with urlopen(base + 'manifest.json', timeout=15) as response:
        info = json.loads(response.read(16384))
    expected = verify_release(info, platform, version)
    digest = hashlib.sha256()
    with urlopen(base + FILES[platform], timeout=30) as response, target.open('xb') as output:
        while chunk := response.read(256 * 1024):
            if output.tell() + len(chunk) > 128 * 1024 * 1024:
                raise CollectorError('更新文件过大')
            digest.update(chunk)
            output.write(chunk)
    if digest.hexdigest() != expected:
        raise CollectorError('更新文件校验失败，旧版已保留')
