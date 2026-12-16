"""微信语音与图片的校验和 DeepSeek 识别。"""
import io
import json
import uuid
import wave
from urllib.request import Request

from app.customers.wechat.analysis.deepseek_client import AnalysisError, request_model


def validate_wav(audio):
    if len(audio) > 8 * 1024 * 1024:
        raise AnalysisError('语音文件超过 8 MiB')
    try:
        with wave.open(io.BytesIO(audio), 'rb') as wav:
            if wav.getsampwidth() != 2 or wav.getnchannels() not in (1, 2) or wav.getframerate() not in (8000,16000,22050,24000,32000,44100,48000) or wav.getnframes() <= 0 or wav.getnframes() / wav.getframerate() > 120:
                raise ValueError('format')
            if len(wav.readframes(wav.getnframes())) != wav.getnframes() * wav.getnchannels() * wav.getsampwidth():
                raise ValueError('truncated')
    except (wave.Error, EOFError, ValueError) as exc:
        raise AnalysisError('语音格式或时长不符合要求') from exc


def transcribe_wav(api_key, audio, *, open_request=None):
    validate_wav(audio)
    boundary = 'wechat-' + uuid.uuid4().hex
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n').encode() + audio + f'\r\n--{boundary}--\r\n'.encode()
    req = Request('https://api.deepseek.com/v1/tools/asr', data=body, headers={'Authorization':f'Bearer {api_key}', 'Content-Type':f'multipart/form-data; boundary={boundary}'}, method='POST')
    data = request_model(req, open_request)
    if not isinstance(data, dict) or not isinstance(data.get('text'), str) or not data['text'].strip():
        raise AnalysisError('语音识别结果为空或无效')
    return {'text':data['text'], 'duration_ms':data.get('duration_ms')}


def image_mime(data):
    if not data or len(data) > 8 * 1024 * 1024:
        raise AnalysisError('图片为空或超过 8 MiB')
    if data.startswith(b'\x89PNG\r\n\x1a\n'): return 'image/png'
    if data.startswith(b'\xff\xd8\xff'): return 'image/jpeg'
    if data.startswith((b'GIF87a', b'GIF89a')): return 'image/gif'
    if data.startswith(b'RIFF') and data[8:12] == b'WEBP': return 'image/webp'
    raise AnalysisError('图片格式不支持')


def recognize_image(api_key, data, *, open_request=None):
    import base64
    mime = image_mime(data)
    url = 'data:' + mime + ';base64,' + base64.b64encode(data).decode('ascii')
    body = json.dumps({'model':'deepseek-flash', 'messages':[{'role':'user', 'content':[{'type':'text','text':'请客观识别图片中的业务信息和文字，不要猜测。'}, {'type':'image_url','image_url':{'url':url}}]}], 'stream':False}, ensure_ascii=False).encode()
    req = Request('https://api.deepseek.com/chat/completions', data=body, headers={'Authorization':f'Bearer {api_key}','Content-Type':'application/json'}, method='POST')
    data = request_model(req, open_request)
    try:
        choice = data['choices'][0]
        text = choice['message']['content']
        if choice.get('finish_reason') == 'length' or not isinstance(text, str) or not text.strip(): raise ValueError('empty')
        return {'text':text}
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise AnalysisError('图片识别结果无效') from exc
