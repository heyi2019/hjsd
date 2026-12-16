"""运行期间主动启用的定时同步；不持久化登录凭据或授权范围。"""


class AutoSyncController:
    def __init__(self, schedule, cancel, current_scope, is_busy, synchronize, on_change):
        self._schedule_call = schedule
        self._cancel_call = cancel
        self._current_scope = current_scope
        self._is_busy = is_busy
        self._synchronize = synchronize
        self._on_change = on_change
        self.enabled = False
        self._scope = None
        self._timer = None
        self._delay = 0

    @property
    def scope(self):
        return self._scope

    def start(self, scope, minutes):
        text = str(minutes).strip()
        if not scope or scope != self._current_scope():
            raise ValueError('请先登录并选择业务会话，启用续传后再开启自动同步')
        if self._is_busy():
            raise ValueError('当前任务尚未完成，请稍后开启自动同步')
        if not text.isascii() or not text.isdecimal() or not 1 <= int(text) <= 1440:
            raise ValueError('自动同步间隔须为 1 至 1440 分钟的整数')
        if self.enabled:
            raise ValueError('自动同步已开启，请先停止')
        self._scope = scope
        self._delay = int(text) * 60 * 1000
        self.enabled = True
        self._on_change(True, f'自动同步已开启，每 {int(text)} 分钟执行一次；仅本次运行有效。')
        self._timer = self._schedule_call(self._delay, self._tick)

    def stop(self, reason='自动同步已停止。'):
        was_enabled = self.enabled
        self.enabled = False
        self._scope = None
        if self._timer is not None:
            self._cancel_call(self._timer)
            self._timer = None
        if was_enabled:
            self._on_change(False, reason)

    def _tick(self):
        self._timer = None
        if not self.enabled:
            return
        if self._current_scope() != self._scope:
            self.stop('登录账号、微信账号、所选范围或续传设置已变化，自动同步已停止。')
            return
        if not self._is_busy():
            try:
                self._synchronize()
            except Exception:
                self._on_change(True, '自动同步启动失败，请检查状态；下个间隔将重试。')
        if self.enabled:
            self._timer = self._schedule_call(self._delay, self._tick)
