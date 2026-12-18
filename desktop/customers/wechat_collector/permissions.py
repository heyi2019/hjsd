"""Mac 助手所需系统权限的集中检测与引导。

一次性列出全部权限及实时状态，避免散落在各功能里"用到才提示"。
权限本身由 macOS 系统授权，程序只负责准确检测、跳转设置页和复查。
"""
import ctypes
import subprocess
import sys
from pathlib import Path

# 系统设置里各权限对应页；FilesAndFolders 需要用 AllFiles 才覆盖微信容器目录。
_SCREEN_CAPTURE_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
_ALL_FILES_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
_WECHAT_DATA = Path.home() / 'Library/Containers/com.tencent.xinWeChat/Data/Documents'


def screen_capture_allowed():
    """屏幕录制：标题识别需要；未授权时系统不公开主窗画面。"""
    if sys.platform != 'darwin':
        return True  # 非 Mac 不需要该权限。
    try:
        check = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics').CGPreflightScreenCaptureAccess
        check.argtypes, check.restype = [], ctypes.c_bool
        return bool(check())
    except (AttributeError, OSError):
        return False


def request_screen_capture():
    """主动向系统申请录屏权限，弹出授权对话框并把当前 App 登记进 TCC。

    仅用 CGPreflight 查询不会触发授权弹窗，换包/cdhash 变化后必须靠这个重新登记。
    """
    if sys.platform != 'darwin':
        return True
    try:
        request = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics').CGRequestScreenCaptureAccess
        request.argtypes, request.restype = [], ctypes.c_bool
        return bool(request())
    except (AttributeError, OSError):
        return False


def files_access_allowed():
    """文件访问：读取微信本机数据需要；目录不存在视为“不适用”，不误报为未授权。"""
    if sys.platform != 'darwin':
        return True
    if not _WECHAT_DATA.exists():
        return None
    try:
        next(iter(_WECHAT_DATA.iterdir()), None)
        return True
    except (PermissionError, OSError):
        return False


def open_settings(url):
    try:
        subprocess.run(['open', url], check=True, timeout=4)
        return True
    except (OSError, subprocess.SubprocessError):
        return False


def all_permissions():
    """返回统一结构的权限清单，供界面逐个渲染状态与跳转。"""
    return [
        {
            'key': 'screen_capture',
            'name': '屏幕录制',
            'purpose': '识别微信聊天窗口标题，自动匹配当前会话',
            'status': screen_capture_allowed(),
            'url': _SCREEN_CAPTURE_URL,
            'settings_path': '系统设置 → 隐私与安全性 → 屏幕录制',
        },
        {
            'key': 'files',
            'name': '文件访问（完全磁盘访问）',
            'purpose': '读取本机微信数据，完成会话与附件同步',
            'status': files_access_allowed(),
            'url': _ALL_FILES_URL,
            'settings_path': '系统设置 → 隐私与安全性 → 完全磁盘访问权限',
        },
    ]


def status_text(status):
    if status is True:
        return '已开启'
    if status is False:
        return '未开启'
    return '未检测到（微信可能未安装）'
