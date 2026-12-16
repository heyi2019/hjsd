"""按会话及消息定位语音并转换为 DeepSeek 支持的 WAV。"""
import io
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import wave

from desktop.customers.wechat_collector.collector import CollectorError


def decode_silk(input_path, output_path):
    name = 'decoder.exe' if os.name == 'nt' else 'decoder'
    base = Path(getattr(sys, '_MEIPASS', Path(__file__).parents[1]))
    binary = base / name
    if not binary.is_file():
        raise CollectorError('缺少语音解码组件')
    result = subprocess.run([str(binary), str(input_path), str(output_path), '-Fs_API', '24000', '-quiet'], capture_output=True, timeout=60, check=False)
    if result.returncode or not output_path.is_file() or output_path.stat().st_size == 0:
        raise CollectorError('语音解码失败')


class VoiceCache:
    """一次同步内复用只读快照；退出时清理。"""
    def __init__(self, runner):
        self.runner = runner
        self.folder = tempfile.TemporaryDirectory(prefix='heijin-voice-')
        self.snapshots = {}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.folder.cleanup()

    def original(self, account, chat, source_id):
        try:
            message_id = int(source_id)
            if message_id <= 0 or message_id > 9223372036854775807:
                raise ValueError
        except (TypeError, ValueError) as exc:
            raise CollectorError('语音消息标识无效') from exc
        details = self.runner(['messages', 'attachments', '--wxid', account, '--chat', chat, '--server-id', str(message_id), '--json'])
        attachment = details.get('attachment', {}) if isinstance(details, dict) else {}
        database = (attachment.get('database_payload') or {}).get('database', '')
        if attachment.get('status') != 'stored_in_database' or not re.fullmatch(r'message/media_[0-9]+\.db', database):
            raise CollectorError('语音数据库不可用或未找到音频')
        key = (account, database)
        if key not in self.snapshots:
            db = Path(self.folder.name) / f'media-{len(self.snapshots)}.db'
            self.runner(['db', 'decrypt', '--wxid', account, '--db', database, '--out', str(db), '--json'])
            db.chmod(0o600)
            self.snapshots[key] = db
        with sqlite3.connect(self.snapshots[key].as_uri() + '?mode=ro', uri=True) as conn:
            rows = conn.execute("SELECT v.voice_data FROM VoiceInfo v JOIN Name2Id n ON n.rowid=v.chat_name_id WHERE n.user_name=? AND v.svr_id=? AND typeof(v.voice_data)='blob' LIMIT 2", (chat, message_id)).fetchall()
        if len(rows) != 1 or not rows[0][0]:
            raise CollectorError('未能唯一定位语音数据')
        return rows[0][0]


def voice_original(account, chat, source_id, runner):
    with VoiceCache(runner) as cache:
        return cache.original(account, chat, source_id)


def voice_decode(original, decoder=decode_silk):
    with tempfile.TemporaryDirectory(prefix='heijin-decode-') as folder:
        root = Path(folder)
        audio, pcm = root / 'voice.silk', root / 'voice.pcm'
        audio.write_bytes(original); audio.chmod(0o600)
        decoder(audio, pcm)
        raw = pcm.read_bytes()
        if len(raw) % 2 or not raw or len(raw) > 120 * 24000 * 2:
            raise CollectorError('语音长度或格式不支持')
        result = io.BytesIO()
        with wave.open(result, 'wb') as target:
            target.setnchannels(1); target.setsampwidth(2); target.setframerate(24000); target.writeframes(raw)
        if result.tell() > 8 * 1024 * 1024:
            raise CollectorError('语音文件超过接口大小限制')
        return result.getvalue()


def voice_media(account, chat, source_id, runner, decoder=decode_silk):
    original = voice_original(account, chat, source_id, runner)
    return original, voice_decode(original, decoder)


def voice_wav(account, chat, source_id, runner, decoder=decode_silk):
    return voice_media(account, chat, source_id, runner, decoder)[1]
