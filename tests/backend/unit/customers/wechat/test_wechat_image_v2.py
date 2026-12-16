"""WECHAT-01 微信 V2 图片解密的合成样本，不使用真实账号或图片。"""
import hashlib
import io
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes


def encrypted_fixture(account='wxid_test', code='12345'):
    prefix = b'\x89PNG\r\n\x1a\n' + b'head-data-123'
    middle, tail = b'middle-data', b'tail-data'
    padder = padding.PKCS7(128).padder()
    padded = padder.update(prefix) + padder.finalize()
    key = hashlib.md5((code + account).encode()).hexdigest()[:16].encode()
    encryptor = Cipher(algorithms.AES(key), modes.ECB()).encryptor()
    encrypted = encryptor.update(padded) + encryptor.finalize()
    body = b'\x07\x08V2\x08\x07' + struct.pack('<II', len(prefix), len(tail)) + b'\x00'
    return body + encrypted + middle + bytes(x ^ (int(code) & 0xff) for x in tail), prefix + middle + tail


class WechatImageV2Tests(unittest.TestCase):
    def test_packaging_rejects_missing_or_wrong_media_dependency(self):
        from desktop.customers.wechat_collector.distribution.check_build_dependencies import validate_versions
        versions = {'PyInstaller': '6.16.0', 'cryptography': '43.0.1', 'Pillow': '11.3.0', 'av': '19.0.2'}
        self.assertEqual(validate_versions(versions.get), [])
        versions['av'] = '0.0.0'
        self.assertEqual(validate_versions(versions.get), ['av'])
        del versions['Pillow']
        self.assertEqual(validate_versions(versions.get), ['Pillow', 'av'])

    def test_macos_key_candidates_use_only_expected_local_filenames(self):
        from desktop.customers.wechat_collector.media import image_v2
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / 'Library/Containers/com.tencent.xinWeChat/Data/Documents/app_data/net/kvcomm'
            root.mkdir(parents=True)
            for name in ('key_12345_x.statistic', 'key_12_x.statistic', 'key_invalid_x.statistic', 'key_12345_x.txt'):
                (root / name).write_bytes(b'not-read')
            with patch.object(image_v2.Path, 'home', return_value=Path(folder)), patch.object(image_v2.sys, 'platform', 'darwin'):
                self.assertEqual(image_v2.local_codes(), ['12', '12345'])

    def test_windows_key_candidates_are_discovered_from_appdata(self):
        from desktop.customers.wechat_collector.media.image_v2 import local_codes
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / 'Tencent/xwechat/net/kvcomm'
            root.mkdir(parents=True)
            (root / 'key_76543_a.statistic').write_bytes(b'not-read')
            self.assertEqual(local_codes(platform='win32', environ={'APPDATA': folder}), ['76543'])
            self.assertEqual(local_codes(platform='win32', environ={}), [])

    def test_decrypts_aes_middle_and_xor_tail_with_verified_candidate(self):
        from desktop.customers.wechat_collector.media.image_v2 import decrypt_v2
        encrypted, expected = encrypted_fixture()
        self.assertEqual(decrypt_v2(encrypted, 'wxid_test', ['999', '12345']), expected)
        self.assertEqual(decrypt_v2(encrypted, 'wxid_test_suffix', ['12345']), expected)

    def test_wrong_key_and_malformed_lengths_fail_closed(self):
        from desktop.customers.wechat_collector.collector import CollectorError
        from desktop.customers.wechat_collector.media.image_v2 import decrypt_v2
        encrypted, _ = encrypted_fixture()
        invalid = encrypted[:6] + struct.pack('<II', 0xffffffff, 0xffffffff) + encrypted[14:]
        for data, account, codes in [(encrypted, 'other', ['12345']), (invalid, 'wxid_test', ['12345']),
                                     (encrypted[:20], 'wxid_test', ['12345'])]:
            with self.subTest(size=len(data)), self.assertRaises(CollectorError):
                decrypt_v2(data, account, codes)

    def test_missing_and_invalid_candidates_fail_without_disclosing_key(self):
        from desktop.customers.wechat_collector.collector import CollectorError
        from desktop.customers.wechat_collector.media.image_v2 import decrypt_v2
        encrypted, _ = encrypted_fixture()
        with self.assertRaises(CollectorError) as error:
            decrypt_v2(encrypted, 'wxid_test', ['invalid', '9' * 40])
        self.assertNotIn('12345', str(error.exception))

    def test_wxgf_converts_content_frame_and_closes_container(self):
        from PIL import Image, ImageDraw
        from desktop.customers.wechat_collector.media.image_v2 import wxgf_to_jpeg
        blank = Image.new('RGB', (40, 40), 'white')
        content = Image.new('RGB', (40, 40), 'white')
        ImageDraw.Draw(content).rectangle((0, 0, 18, 39), fill='black')
        class Container:
            closed = False
            def decode(self, **_kwargs):
                return iter([SimpleNamespace(width=40, height=40, to_image=lambda: blank),
                             SimpleNamespace(width=40, height=40, to_image=lambda: content)])
            def close(self): self.closed = True
        container = Container()
        fake_av = SimpleNamespace(open=lambda data, format: container)
        with patch.dict(sys.modules, {'av': fake_av}):
            jpeg = wxgf_to_jpeg(b'wxgf-header\x00\x00\x00\x01frame')
        self.assertTrue(container.closed)
        with Image.open(io.BytesIO(jpeg)) as image:
            self.assertEqual(image.size, (40, 40))
            self.assertLess(image.convert('L').getpixel((5, 20)), 40)

    def test_wxgf_rejects_missing_frames_and_oversized_images(self):
        from desktop.customers.wechat_collector.collector import CollectorError
        from desktop.customers.wechat_collector.media.image_v2 import wxgf_to_jpeg
        with self.assertRaises(CollectorError):
            wxgf_to_jpeg(b'wxgf-no-frame')
        container = SimpleNamespace(decode=lambda **_kwargs: iter([SimpleNamespace(width=100000, height=100000)]), close=lambda: None)
        with patch.dict(sys.modules, {'av': SimpleNamespace(open=lambda data, format: container)}), self.assertRaises(CollectorError):
            wxgf_to_jpeg(b'wxgf\x00\x00\x00\x01frame')


if __name__ == '__main__':
    unittest.main()
