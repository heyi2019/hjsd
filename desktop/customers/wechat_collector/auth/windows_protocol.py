"""为当前 Windows 用户注册网页唤起协议。"""


def register_protocol(executable, registry=None):
    if registry is None:
        import winreg as registry

    base = r'Software\Classes\yiyouxuan-wechat'
    values = (
        (base, '', 'URL:宜游轩微信采集助手'),
        (base, 'URL Protocol', ''),
        (base + r'\shell\open\command', '', f'"{executable}" "%1"'),
    )
    for path, name, value in values:
        key = registry.CreateKey(registry.HKEY_CURRENT_USER, path)
        try:
            registry.SetValueEx(key, name, 0, registry.REG_SZ, value)
        finally:
            registry.CloseKey(key)


def trace_launch(stage):
    import os
    from pathlib import Path
    if os.getenv('GITHUB_ACTIONS') == 'true':
        with (Path(os.environ['LOCALAPPDATA']) / 'collector-smoke.log').open('a') as log:
            print(stage, file=log)


class WindowsLaunchInbox:
    """同一 Windows 用户仅运行一个助手，后续唤起只传递网页协议地址。"""

    def __init__(self, directory):
        self.directory = directory
        self.pending = directory / 'pending.url'
        self.lock = None

    def acquire(self, arguments):
        import errno
        import msvcrt
        from tempfile import NamedTemporaryFile
        from pathlib import Path
        from desktop.customers.wechat_collector.auth.login_session import server_from_launch

        trace_launch('protocol' if server_from_launch(arguments) else 'invalid' if arguments else 'standalone')
        self.directory.mkdir(parents=True, exist_ok=True)
        self.lock = (self.directory / 'instance.lock').open('a+b')
        self.lock.seek(0)
        try:
            msvcrt.locking(self.lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as exc:
            self.lock.close()
            if exc.errno != errno.EACCES:
                raise
            if server_from_launch(arguments):
                url = next(arg for arg in arguments if arg.startswith('yiyouxuan-wechat:'))
                with NamedTemporaryFile(dir=self.directory, delete=False) as message:
                    message.write(url.encode('utf-8'))
                trace_launch('forward')
                Path(message.name).replace(self.pending)
            return False
        self.pending.unlink(missing_ok=True)
        return True

    def poll(self, window):
        try:
            self.pending.replace(self.directory / 'active.url')
        except FileNotFoundError:
            pass
        except PermissionError:
            pass
        else:
            active = self.directory / 'active.url'
            with active.open('rb') as stream:
                url = stream.read(2049).decode('utf-8', errors='replace')
            active.unlink()
            trace_launch('received')
            window.handle_open_url(url)
        window.after(250, self.poll, window)
