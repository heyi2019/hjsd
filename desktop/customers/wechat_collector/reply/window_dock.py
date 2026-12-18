"""微信主窗口定位和侧边布局。只查询窗口元数据。"""
import ctypes as ct
from functools import lru_cache
import os
import plistlib
import sys
from typing import NamedTuple

from desktop.customers.wechat_collector.reply.title_match import title_key


_MAIN_TITLES = ('Weixin', 'WeChat', '微信')
_TOOL_WINDOWS = frozenset({
    'Photos and Videos', '图片和视频', 'WeChat (Window)', 'Weixin (Window)', '微信（窗口）',
    'Settings', '设置', 'Chat History', '聊天记录', 'Search', '搜索', 'Chat Files', '聊天文件',
    '文件管理', 'Contacts', '通讯录', 'Moments', '朋友圈', 'Favorites', '收藏',
    'WeixinStart Group Chat', 'WeChatStart Group Chat', 'Start Group Chat', '发起群聊', '微信发起群聊',
})


class ChatWindow(NamedTuple):
    pid: int
    number: int
    title: str | None
    ambiguous: bool


def dock_geometry(bounds, screen, width, folded):
    x, y, w, h = bounds
    left, top, right, bottom = screen
    width = 96 if folded else max(320, width)
    width = min(width, right - left)
    height = min(48 if folded else max(420, h - 30), bottom - top - 32)
    target = x + w + 4
    if target + width > right and x - width - 4 >= left:
        target = x - width - 4
    target = max(left, min(target, right - width))
    y = max(top, min(y, bottom - height - 32))
    return f'{width}x{height}+{target}+{y}'


@lru_cache(maxsize=1)
def _mac_api():
    cg = ct.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
    cf = ct.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    ptr = ct.c_void_p
    for fn, args, result in (
        (cg.CGWindowListCopyWindowInfo, [ct.c_uint32, ct.c_uint32], ptr),
        (cf.CFPropertyListCreateData, [ptr, ptr, ct.c_long, ct.c_ulong, ptr], ptr),
        (cf.CFDataGetLength, [ptr], ct.c_long),
        (cf.CFDataGetBytePtr, [ptr], ptr),
        (cf.CFRelease, [ptr], None),
    ):
        fn.argtypes, fn.restype = args, result
    return cg, cf


def screen_capture_allowed():
    """只查询当前助手的权限，未获授权时不启动识别进程。"""
    if sys.platform != 'darwin':
        return False
    try:
        cg, _ = _mac_api()
        check = cg.CGPreflightScreenCaptureAccess
        check.argtypes, check.restype = [], ct.c_bool
        return check()
    except (AttributeError, OSError):
        return False


def _mac_rows():
    cg, cf = _mac_api()
    windows = cg.CGWindowListCopyWindowInfo(17, 0)
    if not windows:
        return []
    try:
        data = cf.CFPropertyListCreateData(None, windows, 200, 0, None)
        if not data:
            return []
        try:
            rows = plistlib.loads(ct.string_at(cf.CFDataGetBytePtr(data), cf.CFDataGetLength(data)))
        finally:
            cf.CFRelease(data)
    finally:
        cf.CFRelease(windows)

    return rows


def _has_wechat_main(window, visible):
    """核对系统已列出名称的独立窗口与主窗归属，不请求该窗口的画面。"""
    pid, number = window.get('kCGWindowOwnerPID'), window.get('kCGWindowNumber')
    if not pid or not number:
        return False
    return any(row.get('kCGWindowOwnerPID') == pid
               and row.get('kCGWindowNumber') not in (None, number)
               and row.get('kCGWindowOwnerName') == window.get('kCGWindowOwnerName')
               and row.get('kCGWindowName') in _MAIN_TITLES
               and row['kCGWindowBounds']['Width'] >= 600
               and row['kCGWindowBounds']['Height'] >= 400 for row in visible)


def _foreground_wechat(rows, known_titles=(), *, title_only=False, require_main=False, as_window=False):
    # CoreGraphics 按从前到后排列，排除菜单、浮层和透明窗口。
    visible = [row for row in rows if row.get('kCGWindowLayer') == 0
               and row.get('kCGWindowAlpha', 1) > 0
               and row['kCGWindowBounds']['Width'] > 1 and row['kCGWindowBounds']['Height'] > 1]
    external = (row for row in visible if row.get('kCGWindowOwnerPID') != os.getpid())
    front = next(external, None)
    # Mac 桌面操作时的指针提示也是第 0 层。只排除已确认的提示，保留普通应用的小窗口。
    while front and front.get('kCGWindowOwnerName') == 'ChatGPT Computer Use':
        bounds = front['kCGWindowBounds']
        if (bounds['Width'], bounds['Height']) != (126, 126):
            break
        front = next(external, None)
    # 系统共享选择器会在目标上方放一层同位置、同尺寸的高亮。只跳过这层。
    if front and front.get('kCGWindowOwnerName') in ('Control Center', '控制中心'):
        target = next(external, None)
        if target and target['kCGWindowBounds'] == front['kCGWindowBounds']:
            front = target
    missing = None if title_only or as_window else []
    if not front or front.get('kCGWindowOwnerName') not in _MAIN_TITLES:
        return missing
    title = front.get('kCGWindowName') or ''
    bounds = front['kCGWindowBounds']
    main = title in _MAIN_TITLES
    if require_main and not main:
        return missing
    # 独立安装包未获录屏权限时，系统会省略其他应用的窗口名称。
    # 仅允许定位，不将无标题窗口当作已确认的聊天对象。
    if not title and not title_only and 'kCGWindowName' not in front:
        # 缺少标题时，排除已知尺寸的设置面板。同进程受保护主窗在后时，
        # 不把前方的可共享预览窗口当作主窗，也不穿透它去跟随后台窗口。
        if front.get('kCGWindowSharingState') == 1:
            pid = front.get('kCGWindowOwnerPID')
            if (bounds['Width'], bounds['Height']) == (640, 560):
                return missing
            if pid and any(row.get('kCGWindowOwnerPID') == pid
                           and row.get('kCGWindowSharingState') == 0
                           and row['kCGWindowBounds']['Width'] >= 600
                           and row['kCGWindowBounds']['Height'] >= 400 for row in visible):
                return missing
        main = True
    if not main:
        if (not title.strip() or not title.isprintable() or '…' in title or '...' in title
                or title in _TOOL_WINDOWS
                or (known_titles is not None and title not in known_titles)):
            return missing
        # 共享标志描述图像。即使图像不可用，系统仍可能公开独立聊天的窗口名称。
        sharing = front.get('kCGWindowSharingState')
        if sharing != 1 and not (sharing == 0 and _has_wechat_main(front, visible)):
            return missing
    if bounds['Width'] < (600 if main else 320) or bounds['Height'] < (400 if main else 300):
        return missing
    if as_window:
        pid, number = front.get('kCGWindowOwnerPID'), front.get('kCGWindowNumber')
        if not pid or not number:
            return None
        key = title_key(title)
        ambiguous = not main and any(
            row.get('kCGWindowOwnerName') in _MAIN_TITLES
            and row.get('kCGWindowNumber') not in (None, number)
            and row['kCGWindowBounds']['Width'] >= 320 and row['kCGWindowBounds']['Height'] >= 300
            and title_key(row.get('kCGWindowName') or '') == key for row in visible
        )
        return ChatWindow(pid, number, None if main else title, ambiguous)
    if title_only:
        return None if main else title
    return [tuple(int(bounds[key]) for key in ('X', 'Y', 'Width', 'Height'))]


def current_chat_window():
    """用进程和窗口编号区分聊天。移动、调整窗口大小不会改变会话。"""
    if sys.platform == 'darwin':
        try:
            return _foreground_wechat(_mac_rows(), None, as_window=True)
        except (OSError, AttributeError, ValueError, plistlib.InvalidFileException):
            pass
    return None


def main_window_visible():
    """仅确认前台为具名微信主窗，画面是否可用由取图结果决定。"""
    if sys.platform != 'darwin':
        return False
    try:
        return bool(_foreground_wechat(_mac_rows(), require_main=True))
    except (OSError, AttributeError, ValueError, plistlib.InvalidFileException):
        return False


def detached_title(known_titles=None):
    """自动识别时先读前台窗口标题，ERP 目录仅用于后续匹配。"""
    if sys.platform == 'darwin':
        try:
            return _foreground_wechat(_mac_rows(), known_titles, title_only=True)
        except (OSError, AttributeError, ValueError, plistlib.InvalidFileException):
            return None
    return None


def _windows_rects():
    from ctypes import wintypes as wt
    import ntpath
    user, kernel = ct.windll.user32, ct.windll.kernel32
    kernel.OpenProcess.restype = wt.HANDLE
    found = []
    user.GetForegroundWindow.restype = wt.HWND
    foreground = user.GetForegroundWindow()
    foreground_pid = wt.DWORD()
    user.GetWindowThreadProcessId(wt.HWND(foreground), ct.byref(foreground_pid))

    @ct.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def visit(handle, _):
        if foreground_pid.value != os.getpid() and handle != foreground:
            return True
        hwnd = wt.HWND(handle)
        if not user.IsWindowVisible(hwnd) or user.IsIconic(hwnd):
            return True
        rect = wt.RECT()
        if not user.GetWindowRect(hwnd, ct.byref(rect)) or rect.right - rect.left < 600:
            return True
        pid = wt.DWORD()
        user.GetWindowThreadProcessId(hwnd, ct.byref(pid))
        process = kernel.OpenProcess(0x1000, False, pid)
        if process:
            try:
                path = ct.create_unicode_buffer(1024)
                size = wt.DWORD(len(path))
                if kernel.QueryFullProcessImageNameW(wt.HANDLE(process), 0, path, ct.byref(size)):
                    if ntpath.basename(path.value).lower() in ('wechat.exe', 'weixin.exe'):
                        found.append((rect.left, rect.top, rect.right-rect.left, rect.bottom-rect.top))
            finally:
                kernel.CloseHandle(wt.HANDLE(process))
        return True

    user.EnumWindows(visit, 0)
    return found


def dock_bounds(known_titles=()):
    """浮窗贴靠目标：取右边缘最靠右的可见微信窗口，避免多个微信窗口轮流置前导致浮窗跳动。"""
    if sys.platform != 'darwin':
        return wechat_bounds(known_titles)
    try:
        rows = _mac_rows()
        candidates = [
            row for row in rows
            if row.get('kCGWindowLayer') == 0
            and row.get('kCGWindowOwnerName') in _MAIN_TITLES
            and row['kCGWindowBounds']['Width'] >= 320
            and row['kCGWindowBounds']['Height'] >= 300
        ]
        if candidates:
            best = max(candidates, key=lambda row: row['kCGWindowBounds']['X'] + row['kCGWindowBounds']['Width'])
            b = best['kCGWindowBounds']
            return (int(b['X']), int(b['Y']), int(b['Width']), int(b['Height']))
    except (OSError, AttributeError, ValueError, plistlib.InvalidFileException):
        pass
    return wechat_bounds(known_titles)


def wechat_bounds(known_titles=()):
    try:
        if sys.platform == 'darwin':
            rects = _foreground_wechat(_mac_rows(), known_titles)
            return rects[0] if rects else None
        elif sys.platform == 'win32':
            rects = _windows_rects()
        else:
            return None
        return max((r for r in rects if r[2] >= 600 and r[3] >= 400),
                   key=lambda r: r[2] * r[3], default=None)
    except (OSError, AttributeError, ValueError, plistlib.InvalidFileException):
        return None
