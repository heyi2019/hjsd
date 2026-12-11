"""系统凭据存储：macOS 钥匙串与 Windows 凭据管理器。"""
import ctypes
import json
import os
import sys

from desktop.customers.wechat_collector.collector import CollectorError


class _MacKeychain:
    def __init__(self, service):
        self.service = service.encode('utf-8')
        self.account = b'erp-session'
        self.lib = ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
        self.cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
        self.lib.SecKeychainFindGenericPassword.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_char_p, ctypes.c_uint32, ctypes.c_char_p, ctypes.POINTER(ctypes.c_uint32), ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_void_p)]
        self.lib.SecKeychainAddGenericPassword.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_char_p, ctypes.c_uint32, ctypes.c_char_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
        self.lib.SecKeychainItemModifyAttributesAndData.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p]
        self.lib.SecKeychainItemFreeContent.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        self.lib.SecKeychainItemDelete.argtypes = [ctypes.c_void_p]
        self.cf.CFRelease.argtypes = [ctypes.c_void_p]

    def _find(self):
        length, data, item = ctypes.c_uint32(), ctypes.c_void_p(), ctypes.c_void_p()
        code = self.lib.SecKeychainFindGenericPassword(None, len(self.service), self.service, len(self.account), self.account, ctypes.byref(length), ctypes.byref(data), ctypes.byref(item))
        if code == -25300: return None, None
        if code: raise CollectorError('无法读取系统钥匙串，请检查权限')
        try: value = ctypes.string_at(data, length.value)
        finally: self.lib.SecKeychainItemFreeContent(None, data)
        return item, value

    def load(self):
        item, value = self._find()
        if item: self.cf.CFRelease(item)
        return value

    def save(self, value):
        item, _ = self._find()
        try:
            buf = ctypes.create_string_buffer(value)
            if item:
                code = self.lib.SecKeychainItemModifyAttributesAndData(item, None, len(value), buf)
            else:
                code = self.lib.SecKeychainAddGenericPassword(None, len(self.service), self.service, len(self.account), self.account, len(value), buf, None)
            if code: raise CollectorError('无法保存到系统钥匙串，请检查权限')
        finally:
            if item: self.cf.CFRelease(item)

    def clear(self):
        item, _ = self._find()
        if item:
            try:
                if self.lib.SecKeychainItemDelete(item): raise CollectorError('无法清除系统钥匙串中的登录信息')
            finally: self.cf.CFRelease(item)


class _WindowsCredentials:
    def __init__(self, service):
        from ctypes import wintypes
        class Credential(ctypes.Structure):
            _fields_ = [('Flags', wintypes.DWORD), ('Type', wintypes.DWORD), ('TargetName', wintypes.LPWSTR),
                        ('Comment', wintypes.LPWSTR), ('LastWritten', wintypes.FILETIME), ('CredentialBlobSize', wintypes.DWORD),
                        ('CredentialBlob', ctypes.POINTER(ctypes.c_ubyte)), ('Persist', wintypes.DWORD),
                        ('AttributeCount', wintypes.DWORD), ('Attributes', ctypes.c_void_p),
                        ('TargetAlias', wintypes.LPWSTR), ('UserName', wintypes.LPWSTR)]
        self.Credential = Credential
        self.service = service
        self.lib = ctypes.WinDLL('Advapi32.dll', use_last_error=True)
        self.lib.CredReadW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(ctypes.POINTER(Credential))]
        self.lib.CredWriteW.argtypes = [ctypes.POINTER(Credential), wintypes.DWORD]
        self.lib.CredDeleteW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD]
        self.lib.CredFree.argtypes = [ctypes.c_void_p]

    def load(self):
        result = ctypes.POINTER(self.Credential)()
        if not self.lib.CredReadW(self.service, 1, 0, ctypes.byref(result)):
            if ctypes.get_last_error() == 1168: return None
            raise CollectorError('无法读取 Windows 凭据，请检查权限')
        try: return ctypes.string_at(result.contents.CredentialBlob, result.contents.CredentialBlobSize)
        finally: self.lib.CredFree(result)

    def save(self, value):
        if len(value) > 2560: raise CollectorError('登录信息过长，无法保存')
        buf = (ctypes.c_ubyte * len(value)).from_buffer_copy(value)
        item = self.Credential(Type=1, TargetName=self.service, CredentialBlobSize=len(value), CredentialBlob=buf, Persist=2, UserName='erp-session')
        if not self.lib.CredWriteW(ctypes.byref(item), 0): raise CollectorError('无法保存到 Windows 凭据管理器')

    def clear(self):
        if not self.lib.CredDeleteW(self.service, 1, 0) and ctypes.get_last_error() != 1168:
            raise CollectorError('无法清除 Windows 凭据')


class SecureVault:
    def __init__(self, service='com.yiyouxuan.wechat-collector.erp-session', backend=None):
        try:
            if backend is not None: self.backend = backend
            elif sys.platform == 'darwin': self.backend = _MacKeychain(service)
            elif os.name == 'nt': self.backend = _WindowsCredentials(service)
            else: raise CollectorError('当前系统不支持安全保存登录状态')
        except (OSError, AttributeError) as exc:
            raise CollectorError('系统安全凭据存储不可用') from exc

    def save(self, value):
        self.backend.save(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))

    def load(self):
        raw = self.backend.load()
        if raw is None: return None
        try: return json.loads(raw.decode('utf-8'))
        except (UnicodeError, ValueError) as exc: raise CollectorError('保存的登录信息无法读取') from exc

    def clear(self):
        self.backend.clear()
