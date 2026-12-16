"""装配采集时使用的语音、图片和附件处理。"""
from desktop.customers.wechat_collector.media.attachments import image_original, recognized_image
from desktop.customers.wechat_collector.collector import Collector, CollectorError
from desktop.customers.wechat_collector.media.image_v2 import decode_image
from desktop.customers.wechat_collector.media.voice import voice_decode


def make_media_collector(client, voice_cache, recognition, ledger, *, runner):
    def recognize(target, kind, path):
        response = client.get(f'/wechat/messages/{target}/recognition')
        item = response.get(kind) if isinstance(response, dict) else None
        state = item.get('status') if isinstance(item, dict) else None
        if state == 'COMPLETE': return
        if state not in ('PENDING', 'FAILED'):
            raise CollectorError('识别状态未知，请稍后核对后重试')
        client.request(f'/wechat/messages/{target}/{path}', {})

    def upload_voice(account_id, chat, source, target):
        original = voice_cache.original(account_id, chat, source)
        client.upload_voice(target, voice_decode(original))
        if recognition is None: raise CollectorError('识别设置不可用，请重试')
        if recognition.get('voice_enabled') is True:
            recognize(target, 'voice', 'transcriptions')

    def upload_image(account_id, chat, source, target):
        _filename, data = image_original(account_id, chat, source, runner)
        if recognition is None: raise CollectorError('识别设置不可用，请重试')
        try:
            decoded = recognized_image(decode_image(data, account_id))
        except CollectorError:
            if recognition.get('image_enabled') is True: raise
            return
        client.upload_image(target, decoded)
        if recognition.get('image_enabled') is True:
            recognize(target, 'image', 'image-recognitions')

    return Collector(runner, client.upload, voice_handler=upload_voice, image_handler=upload_image,
                     attachment_ledger=ledger)
