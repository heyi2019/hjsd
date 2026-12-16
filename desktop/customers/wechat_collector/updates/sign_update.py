"""从仓库外读取发布私钥，给已核对的下载文件签名。"""
import hashlib
import json
from pathlib import Path
import sys

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from desktop.customers.wechat_collector.updates.update_package import FILES, PUBLIC_KEY, signed_payload


def sign(directory, platform):
    key = Ed25519PrivateKey.from_private_bytes((Path.home() / '.config/yiyouxuan/collector-signing.key').read_bytes())
    if key.public_key().public_bytes_raw() != PUBLIC_KEY:
        raise ValueError('发布密钥不匹配')
    path = directory / 'manifest.json'
    info = json.loads(path.read_text(encoding='utf-8'))
    version = info[platform + '_version']
    digest = hashlib.sha256((directory / FILES[platform]).read_bytes()).hexdigest()
    info[platform + '_sha256'] = digest
    info[platform + '_signature'] = key.sign(signed_payload(platform, version, digest)).hex()
    path.write_text(json.dumps(info, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    sign(Path(sys.argv[1]), sys.argv[2])
