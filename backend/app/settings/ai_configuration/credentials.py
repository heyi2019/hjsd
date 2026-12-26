"""AI 服务凭证加解密。"""
import base64
import hashlib
from cryptography.fernet import Fernet
from app.core.settings import get_settings


def cipher() -> Fernet:
    secret = get_settings().jwt_secret_key.encode()
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(b"erp:ai-configuration:" + secret).digest()))
