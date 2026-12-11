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
