"""同卷准备新版，退出后由系统进程替换，等待新版界面就绪。"""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile

from desktop.customers.wechat_collector.collector import CollectorError
from desktop.customers.wechat_collector.updates.update_package import download

MAC_SWAP = """
cd "$1" || exit 1
for i in {1..120}; do kill -0 "$2" 2>/dev/null || break; sleep .25; done
kill -0 "$2" 2>/dev/null && exit 1
mv "$3" previous.app || exit 1
if mv "$4" "$3"; then
  "$3/Contents/MacOS/宜游轩微信采集助手" --update-ready "$1/ready" &
  child=$!
  for i in {1..180}; do
    if [ -f ready ]; then rm -rf previous.app; exit 0; fi
    kill -0 "$child" 2>/dev/null || break
    sleep .25
  done
  kill "$child" 2>/dev/null || true
  mv "$3" rejected.app || exit 1
fi
mv previous.app "$3" && /usr/bin/open "$3"
"""
WINDOWS_SWAP = r"""
$ErrorActionPreference = 'Stop'
$root = $env:YYX_STAGE
$target = $env:YYX_TARGET
$old = Join-Path $root previous
$exe = Join-Path $target '宜游轩微信采集助手.exe'
$parent = Get-Process -Id $env:YYX_PARENT -ErrorAction SilentlyContinue
if ($parent -and !$parent.WaitForExit(30000)) {exit 1}
[IO.Directory]::Move($target,$old)
try {
  [IO.Directory]::Move((Join-Path $root next),$target)
  $child = Start-Process -FilePath $exe -ArgumentList ('--update-ready "' + $root + '\ready"') -PassThru
  for ($i=0; $i -lt 180; $i++) {
    if (Test-Path -LiteralPath (Join-Path $root ready)) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue; exit 0 }
    if ($child.HasExited) {break}
    Start-Sleep -Milliseconds 250
  }
  if (!$child.HasExited) { $child.Kill(); $child.WaitForExit() }
  throw 'Startup failed'
} catch {
  if (Test-Path -LiteralPath $target) { [IO.Directory]::Move($target,(Join-Path $root rejected)) }
  [IO.Directory]::Move($old,$target)
  Start-Process -FilePath $exe
}
"""


def launch_update(server, version):
    if not getattr(sys, 'frozen', False) or sys.platform not in ('darwin', 'win32'):
        raise CollectorError('仅安装版支持更新')
    windows = sys.platform == 'win32'
    target = Path(sys.executable).resolve().parents[0 if windows else 2]
    if windows:
        expected = Path(os.environ['LOCALAPPDATA']) / '宜游轩' / '微信采集助手'
        if target != expected:
            raise CollectorError('请在默认安装目录使用自动更新')
    elif target.name != '宜游轩微信采集助手.app':
        raise CollectorError('请先将助手移到可写的应用目录')
    stage = Path(tempfile.mkdtemp(prefix='.yyx-update-', dir=target.parent))
    try:
        archive = stage / 'package'
        download(server, 'windows_x64' if windows else 'macos_arm64', version, archive)
        if windows:
            with zipfile.ZipFile(archive) as package:
                with package.open('宜游轩微信采集助手-Windows测试包/宜游轩微信采集助手-安装程序.exe') as source:
                    installer = stage / 'setup.exe'
                    with installer.open('xb') as output:
                        shutil.copyfileobj(source, output)
            subprocess.run([str(installer), '/S', '/D=' + str(stage / 'next')], timeout=100, check=True)
            if not (stage / 'next' / '宜游轩微信采集助手.exe').is_file():
                raise CollectorError('新版安装准备失败')
            installer.unlink()
            archive.unlink()
            env = dict(os.environ, PYINSTALLER_RESET_ENVIRONMENT="1", YYX_STAGE=str(stage), YYX_TARGET=str(target), YYX_PARENT=str(os.getpid()))
            shell = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
            subprocess.Popen([str(shell), '-NoProfile', '-NonInteractive', '-Command', WINDOWS_SWAP],
                             env=env, cwd=stage, creationflags=subprocess.CREATE_NO_WINDOW)
        else:
            with tarfile.open(archive, 'r:xz') as package:
                package.extractall(stage, filter='data')
            archive.unlink()
            new = stage / '宜游轩微信采集助手-Mac测试包' / target.name
            subprocess.run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(new)], check=True)
            subprocess.Popen(['/bin/bash', '-c', MAC_SWAP, 'upgrade', str(stage), str(os.getpid()), str(target), str(new)],
                             cwd=stage, start_new_session=True, env=dict(os.environ, PYINSTALLER_RESET_ENVIRONMENT='1'))
    except Exception:
        shutil.rmtree(stage, ignore_errors=True)
        raise

def acknowledge_startup(arguments):
    if len(arguments) != 2 or arguments[0] != '--update-ready' or not getattr(sys, 'frozen', False):
        return
    ready = Path(arguments[1]).resolve()
    target = Path(sys.executable).resolve().parents[0 if sys.platform == 'win32' else 2]
    if ready.name == 'ready' and ready.parent.name.startswith('.yyx-update-') and ready.parent.parent == target.parent:
        ready.touch(exist_ok=False)
