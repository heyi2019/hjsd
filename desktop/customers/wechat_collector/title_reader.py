"""Mac 小窗专属 OCR 进程。每次仅按小窗请求读取一帧，停止后不自动重开。"""
import json
from pathlib import Path
from select import select
import subprocess
import sys
from threading import Lock

from desktop.customers.wechat_collector.title_match import header_title
from desktop.customers.wechat_collector.window_dock import screen_capture_allowed


_STOP = {
    b'permission': '当前助手没有录屏权限，已切换到手动匹配。',
    b'hidden': '微信窗口不允许读取标题，已切换到手动匹配。',
    b'unavailable': '暂时无法读取微信标题，已切换到手动匹配。',
}


class TitleReader:
    def __init__(self):
        self._lock = Lock()
        self._process = None
        self._stopped = None

    def close(self, reason='标题识别已关闭。'):
        with self._lock:
            self._stopped = reason
            proc, self._process = self._process, None
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=0.3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            proc.stdin.close()
            proc.stdout.close()
        return None, reason

    def read(self):
        try:
            with self._lock:
                if self._stopped:
                    return None, self._stopped
                if self._process is None:
                    if not screen_capture_allowed():
                        return None, _STOP[b'permission']
                    binary = Path(getattr(sys, '_MEIPASS', Path(__file__).parent)) / 'wechat-title'
                    self._process = subprocess.Popen(
                        [str(binary), '--auto'],
                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                proc = self._process
            proc.stdin.write(b'scan\n')
            proc.stdin.flush()
            if not select([proc.stdout], [], [], 6)[0]:
                return self.close('标题读取超时，已切换到手动匹配。')
            data = proc.stdout.readline(65536).strip()
            if not data or data in _STOP:
                return self.close(_STOP.get(data, _STOP[b'unavailable']))
            if data == b'blank':
                return '', '未读到微信标题。'
            text, score = header_title(json.loads(data))
            if not text.isprintable() or '…' in text or '...' in text:
                return '', 0
            return text, float(score)
        except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError):
            return self.close(_STOP[b'unavailable'])
