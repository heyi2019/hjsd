"""隔离安装目录内验证 Windows 新版启动与损坏包回退。"""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from desktop.customers.wechat_collector.updates.update_install import WINDOWS_SWAP


def verify(installed, broken):
    with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as directory:
        root = Path(directory)
        target = root / '测试安装目录'
        stage = root / '.yyx-update-smoke'
        stage.mkdir()
        shutil.copytree(installed, target)
        (target / 'original').touch()
        if broken:
            (stage / 'next').mkdir()
        else:
            shutil.copytree(installed, stage / 'next')
        env = dict(os.environ, YYX_STAGE=str(stage), YYX_TARGET=str(target), YYX_PARENT='2147483647')
        try:
            subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_SWAP],
                           cwd=stage, env=env, timeout=75, check=True)
            if (target / 'original').exists() != broken or (stage / 'ready').exists() == broken:
                raise RuntimeError('更新或回退状态不符合预期')
            if not (target / '宜游轩微信采集助手.exe').is_file():
                raise RuntimeError('安装目录缺少程序')
            print('回退验证通过' if broken else '新版启动验证通过')
        finally:
            subprocess.run(['taskkill', '/F', '/T', '/IM', '宜游轩微信采集助手.exe'], capture_output=True)


if __name__ == '__main__':
    for invalid in (False, True):
        verify(Path(sys.argv[1]), invalid)
