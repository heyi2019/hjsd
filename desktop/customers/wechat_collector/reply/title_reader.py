"""Mac 小窗专属 OCR 进程。每次仅按小窗请求读取一帧，主窗回到前台后重试，显式关闭后不再启动。"""
import json
from pathlib import Path
from select import select
import subprocess
import sys
from threading import Lock
from time import monotonic

from desktop.customers.wechat_collector.reply.title_match import header_title
from desktop.customers.wechat_collector.reply.window_dock import screen_capture_allowed, main_window_visible


_STOP = {
    b'permission': '助手暂无录屏权限。授权后会自动重试，也可手动匹配。',
    b'hidden': '微信主窗口暂不可共享，恢复后会自动匹配。也可手动匹配。',
    b'unavailable': '暂时无法读取微信标题，正在重试。也可手动匹配。',
}

_RETRY = {
    b'not_main': '请切回微信聊天主窗，助手会继续识别。',
    b'solid': '微信返回的标题区域是纯色，暂时无法识别。可打开独立聊天窗口或手动匹配。',
    b'no_text': '已获取微信标题区域，未识别出文字。请确认已打开聊天。',
    b'blank': '未读到微信标题，正在重试。',
}


class TitleReader:
    def __init__(self, *, binary=None):
        self._binary = binary or Path(getattr(sys, '_MEIPASS', Path(__file__).parents[1])) / 'wechat-title'
        self._lock = Lock()
        self._process = None
        self._stopped = None
        self._retry_at = None

    def close(self, reason='标题识别已关闭。', *, retry=False):
        with self._lock:
            if retry and self._stopped and self._retry_at is None:
                return None, self._stopped
            self._stopped = reason
            self._retry_at = monotonic() + 3 if retry else None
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
                    if self._retry_at is None or monotonic() < self._retry_at:
                        return None, self._stopped
                    self._retry_at = monotonic() + 3
                    if not screen_capture_allowed() or not main_window_visible():
                        return None, self._stopped
                    self._stopped = self._retry_at = None
                if self._process is None:
                    if not screen_capture_allowed():
                        return None, _STOP[b'permission']
                    self._process = subprocess.Popen(
                        [str(self._binary), '--auto'],
                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                proc = self._process
            proc.stdin.write(b'scan\n')
            proc.stdin.flush()
            if not select([proc.stdout], [], [], 6)[0]:
                return self.close('标题读取超时，正在重试。也可手动匹配。', retry=True)
            data = proc.stdout.readline(65536).strip()
            if not data or data in _STOP:
                return self.close(_STOP.get(data, _STOP[b'unavailable']), retry=True)
            if data in _RETRY:
                return '', _RETRY[data]
            text, score = header_title(json.loads(data))
            if not text or not text.isprintable() or '…' in text or '...' in text:
                return '', '无法确定完整的微信标题，正在重试。'
            return text, float(score)
        except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError):
            return self.close(_STOP[b'unavailable'], retry=True)
