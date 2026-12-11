"""本机微信 V2 图片解密；不记录、保存或上传派生密钥。"""
import hashlib
import io
import os
from pathlib import Path
import re
import struct
import sys

from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from desktop.customers.wechat_collector.collector import CollectorError

MAGIC_V2 = b'\x07\x08V2\x08\x07'


def local_codes(*, platform=None, environ=None):
    """只读取本机微信约定目录的文件名，不读取文件内容。"""
    platform = sys.platform if platform is None else platform
    environ = os.environ if environ is None else environ
    if platform == 'darwin':
        root = Path.home() / 'Library/Containers/com.tencent.xinWeChat/Data/Documents/app_data'
        folders = [root / 'net/kvcomm', root / 'ilink/kvcomm']
    elif platform == 'win32':
        root = Path(environ.get('APPDATA', '')) / 'Tencent/xwechat'
        folders = list(root.glob('*/kvcomm')) if environ.get('APPDATA') else []
    else:
        folders = []
    codes = set()
    for folder in folders:
        for path in folder.glob('key_*_*.statistic'):
            match = re.match(r'^key_(\d{1,20})_', path.name)
            if match:
                codes.add(match.group(1))
    return sorted(codes)[:256]


def _image_header(data):
    return (data.startswith((b'\xff\xd8\xff', b'\x89PNG\r\n\x1a\n', b'GIF87a', b'GIF89a', b'wxgf'))
            or (data.startswith(b'RIFF') and data[8:12] == b'WEBP'))


def decrypt_v2(data, account, codes):
    if not isinstance(data, bytes) or not data.startswith(MAGIC_V2) or not 31 <= len(data) <= 64 * 1024 * 1024:
        raise CollectorError('微信图片格式无效或超过大小限制')
    if not isinstance(account, str) or not account or len(account) > 128:
        raise CollectorError('微信账号标识无效')
    aes_size, xor_size = struct.unpack_from('<II', data, 6)
    if aes_size == 0 or xor_size > len(data) - 15:
        raise CollectorError('微信图片分段无效')
    aligned = (aes_size // 16 + 1) * 16
    if 15 + aligned + xor_size > len(data):
        aligned = (aes_size + 15) // 16 * 16
    if aligned < 16 or 15 + aligned + xor_size > len(data):
        raise CollectorError('微信图片分段无效')
    account_candidates = {account, account.rsplit('_', 1)[0]}
    for candidate in sorted(account_candidates):
        for code in sorted({item for item in codes if isinstance(item, str) and re.fullmatch(r'\d{1,20}', item)})[:256]:
            key = hashlib.md5((code + candidate).encode()).hexdigest()[:16].encode()
            decryptor = Cipher(algorithms.AES(key), modes.ECB()).decryptor()
            plain = decryptor.update(data[15:15 + aligned]) + decryptor.finalize()
            if not _image_header(plain):
                continue
            try:
                unpadder = padding.PKCS7(128).unpadder()
                prefix = unpadder.update(plain) + unpadder.finalize()
            except ValueError:
                prefix = plain
            if len(prefix) != aes_size:
                continue
            tail_start = len(data) - xor_size
            middle = data[15 + aligned:tail_start]
            tail = bytes(value ^ (int(code) & 0xff) for value in data[tail_start:])
            return prefix + middle + tail
    raise CollectorError('未找到可验证的微信图片密钥')


def wxgf_to_jpeg(data):
    """只在内存中解码有限帧，选择信息量最高的一帧。"""
    if not isinstance(data, bytes) or not data.startswith(b'wxgf') or len(data) > 64 * 1024 * 1024:
        raise CollectorError('微信图片编码无效或超过大小限制')
    offset = data.find(b'\x00\x00\x00\x01')
    if offset < 0:
        raise CollectorError('微信图片缺少可解码的内容')
    try:
        import av
        from PIL import ImageStat
    except ImportError as exc:
        raise CollectorError('缺少微信图片解码组件') from exc
    container = None
    try:
        container = av.open(io.BytesIO(data[offset:]), format='hevc')
        best, best_variance = None, -1.0
        for index, frame in enumerate(container.decode(video=0)):
            if index >= 24:
                break
            if frame.width <= 0 or frame.height <= 0 or frame.width * frame.height > 40_000_000:
                raise CollectorError('微信图片尺寸超过限制')
            image = frame.to_image().convert('RGB')
            gray = image.convert('L')
            gray.thumbnail((256, 256))
            variance = ImageStat.Stat(gray).var[0]
            if variance > best_variance:
                best, best_variance = image, variance
        if best is None:
            raise CollectorError('微信图片没有可解码的画面')
        output = io.BytesIO()
        best.save(output, format='JPEG', quality=90)
        if output.tell() > 8 * 1024 * 1024:
            raise CollectorError('解码后的图片超过 8 MiB')
        return output.getvalue()
    except CollectorError:
        raise
    except Exception as exc:
        raise CollectorError('微信图片解码失败') from exc
    finally:
        if container is not None:
            container.close()


def decode_image(data, account):
    plain = decrypt_v2(data, account, local_codes()) if data.startswith(MAGIC_V2) else data
    return wxgf_to_jpeg(plain) if plain.startswith(b'wxgf') else plain
