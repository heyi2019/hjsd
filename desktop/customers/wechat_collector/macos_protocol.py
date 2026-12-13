"""为 Mac 采集助手注册网页启动协议。"""
import plistlib
import sys
from pathlib import Path

from desktop.customers.wechat_collector.version import COLLECTOR_VERSION

SCHEME = 'yiyouxuan-wechat'


def register_protocol(path):
    path = Path(path)
    with path.open('rb') as stream: data = plistlib.load(stream)
    data['CFBundleShortVersionString'] = COLLECTOR_VERSION
    data['CFBundleDisplayName'] = '宜游轩 ERP · 微信助手'
    data['CFBundleVersion'] = COLLECTOR_VERSION
    entries = data.setdefault('CFBundleURLTypes', [])
    if not any(SCHEME in entry.get('CFBundleURLSchemes', []) for entry in entries):
        entries.append({'CFBundleURLName': '宜游轩 ERP · 微信助手', 'CFBundleURLSchemes': [SCHEME], 'CFBundleTypeRole': 'Viewer'})
    with path.open('wb') as stream: plistlib.dump(data, stream)


if __name__ == '__main__':
    register_protocol(sys.argv[1])
