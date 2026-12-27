"""微信语音、图片及其他附件归档与识别。"""
from app.customers.wechat.response_schemas import AttachmentResult, MediaRecognition, MediaStatus, RecognitionResult
from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser, PERM_WECHAT_READ, PERM_WECHAT_MANAGE, PERM_WECHAT_EXPORT
from app.customers.wechat.analysis.ai_common import _owner, _settings
from app.customers.wechat.analysis.ai_usage import record_usage
from app.customers.wechat.analysis.deepseek_client import AnalysisError
from app.customers.wechat.media.deepseek_media import image_mime, recognize_image, transcribe_wav, validate_wav
from app.customers.wechat.media.recognition_settings import _recognition_settings
from app.customers.wechat.conversations.service import get_conversation
from app.domain.enums import AuditAction
from app.domain.wechat import WechatMessage
from app.domain.wechat_ai import WechatVoice, WechatImage
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit

router = APIRouter(tags=['微信媒体'])
_MediaModel = type[WechatVoice] | type[WechatImage]


def _lock_recognition(db: Session, model, message_id: int):
    try:
        return db.scalar(select(model).where(model.message_id == message_id).with_for_update(nowait=True))
    except OperationalError as exc:
        if getattr(exc.orig, 'sqlstate', None) == '55P03':
            raise Conflict('识别正在进行，请稍后查看结果') from exc
        raise

_MAX_MEDIA_UPLOAD_BYTES = 8 * 1024 * 1024


def _lock_media_upload_message(
    db: Session, message_id: int, user: CurrentUser, *, kind: str, kind_error: str,
) -> WechatMessage:
    message = db.scalar(select(WechatMessage).where(WechatMessage.id == message_id).with_for_update())
    if message is None:
        raise NotFound('消息不存在')
    _owner(get_conversation(db, message.conversation_id, user), user)
    if message.kind != kind:
        raise Validation(kind_error)
    return message


async def _read_media_upload(request: Request, *, limit_error: str) -> bytes:
    raw_length = request.headers.get('content-length')
    if raw_length and (not raw_length.isdigit() or int(raw_length) > _MAX_MEDIA_UPLOAD_BYTES):
        raise Validation(limit_error)
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > _MAX_MEDIA_UPLOAD_BYTES:
            raise Validation(limit_error)
    return bytes(data)


def _accessible_message(db: Session, message_id: int, user: CurrentUser, *, require_owner: bool) -> WechatMessage:
    message = db.get(WechatMessage, message_id)
    if message is None:
        raise NotFound('消息不存在')
    conversation = get_conversation(db, message.conversation_id, user)
    if require_owner:
        _owner(conversation, user)
    return message


def _read_media(db: Session, message_id: int, user: CurrentUser, model: _MediaModel, *, download: bool) -> Response:
    message = _accessible_message(db, message_id, user, require_owner=False)
    item = db.scalar(select(model).where(model.message_id == message_id))
    voice = model is WechatVoice
    if item is None:
        raise NotFound('语音未上传' if voice else '图片未上传')
    headers = {'Cache-Control': 'no-store'}
    content, mime = (item.audio_wav, 'audio/wav') if voice else (item.image_data, item.mime)
    if download or not voice:
        headers['X-Content-Type-Options'] = 'nosniff'
    if download:
        filename = 'voice.wav'
        if not voice:
            suffix = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp'}[mime]
            filename = f'image.{suffix}'
        headers['Content-Disposition'] = f'attachment; filename="{filename}"'
        mime = 'application/octet-stream'
    record_audit(db, action=AuditAction.WECHAT_EXPORT if download else AuditAction.WECHAT_READ,
                 entity_type='wechat_conversation', entity_id=message.conversation_id,
                 actor=user.username, after={'message_id': message_id})
    return Response(content=content, headers=headers, media_type=mime)


def _recognize_media(db: Session, message_id: int, user: CurrentUser, model: _MediaModel):
    message = _accessible_message(db, message_id, user, require_owner=True)
    item = _lock_recognition(db, model, message_id)
    voice = model is WechatVoice
    if item is None:
        raise NotFound('语音未上传' if voice else '图片未上传')
    if not _recognition_settings(db)['voice_enabled' if voice else 'image_enabled']:
        raise Validation('语音转写已关闭' if voice else '图片识别已关闭')
    if item.status == 'COMPLETE':
        return {'message_id': message_id, 'status': item.status,
                'text': item.transcript if voice else item.recognition_text}

    action = AuditAction.WECHAT_TRANSCRIBE if voice else AuditAction.WECHAT_IMAGE_RECOGNIZE
    try:
        key, _ = _settings(db)
        with record_usage(db, actor_id=user.id, operation='VOICE' if voice else 'IMAGE',
                          model='asr' if voice else 'deepseek-flash', conversation_id=message.conversation_id):
            result = transcribe_wav(key, item.audio_wav) if voice else recognize_image(key, item.image_data)
    except (AnalysisError, Validation):
        item.status = 'FAILED'
        item.updated_by = user.username
        record_audit(db, action=action, entity_type='wechat_conversation', entity_id=message.conversation_id,
                     actor=user.username, after={'message_id': message_id, 'status': 'FAILED'})
        return JSONResponse(status_code=502, content={
            'code': 'WECHAT_TRANSCRIPTION_FAILED' if voice else 'WECHAT_IMAGE_RECOGNITION_FAILED',
            'message': '语音转写失败，请检查配置后重试' if voice else '图片识别失败，请检查配置后重试',
            'details': {'message_id': message_id},
        })
    if voice:
        item.transcript = result['text']
    else:
        item.recognition_text = result['text']
    item.status = 'COMPLETE'
    item.updated_by = user.username
    record_audit(db, action=action, entity_type='wechat_conversation', entity_id=message.conversation_id,
                 actor=user.username, after={'message_id': message_id})
    return {'message_id': message_id, 'status': item.status, 'text': result['text']}


@router.put('/wechat/messages/{message_id}/voice', response_model=MediaStatus, response_model_exclude_unset=True)
async def save_voice(message_id: int, request: Request, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    message = _lock_media_upload_message(db, message_id, user, kind='voice', kind_error='消息不是语音')
    data = await _read_media_upload(request, limit_error='语音文件超过限制')
    if not data: raise Validation('语音文件为空')
    try: validate_wav(data)
    except AnalysisError as exc: raise Validation(str(exc)) from exc
    existing = db.scalar(select(WechatVoice).where(WechatVoice.message_id == message_id))
    if existing is not None:
        if existing.audio_wav != data: raise Validation('语音已存在且内容不同')
        return {'id':existing.id, 'status':existing.status}
    item = WechatVoice(message_id=message_id, audio_wav=data, created_by=user.username, updated_by=user.username)
    db.add(item); db.flush()
    record_audit(db, action=AuditAction.WECHAT_VOICE_UPLOAD, entity_type='wechat_conversation', entity_id=message.conversation_id, actor=user.username, after={'message_id':message_id})
    return {'id':item.id, 'status':item.status}

@router.get('/wechat/messages/{message_id}/voice')
def get_voice(message_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ)):
    return _read_media(db, message_id, user, WechatVoice, download=False)


@router.post('/wechat/messages/{message_id}/transcriptions', response_model=MediaRecognition, response_model_exclude_unset=True)
def transcribe(message_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    return _recognize_media(db, message_id, user, WechatVoice)


@router.put('/wechat/messages/{message_id}/image', response_model=MediaStatus, response_model_exclude_unset=True)
async def save_image(message_id: int, request: Request, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    message = _lock_media_upload_message(db, message_id, user, kind='image', kind_error='消息不是图片')
    data = await _read_media_upload(request, limit_error='图片超过限制')
    try: mime = image_mime(data)
    except AnalysisError as exc: raise Validation(str(exc)) from exc
    existing = db.scalar(select(WechatImage).where(WechatImage.message_id == message_id))
    if existing:
        if existing.image_data != data: raise Validation('图片已存在且内容不同')
        return {'id':existing.id, 'status':existing.status}
    item = WechatImage(message_id=message_id, image_data=data, mime=mime, created_by=user.username, updated_by=user.username)
    db.add(item); db.flush()
    record_audit(db, action=AuditAction.WECHAT_IMAGE_UPLOAD, entity_type='wechat_conversation', entity_id=message.conversation_id, actor=user.username, after={'message_id':message_id})
    return {'id':item.id, 'status':item.status}

@router.get('/wechat/messages/{message_id}/image')
def get_image(message_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ)):
    return _read_media(db, message_id, user, WechatImage, download=False)


@router.post('/wechat/messages/{message_id}/image-recognitions', response_model=MediaRecognition, response_model_exclude_unset=True)
def process_image(message_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    return _recognize_media(db, message_id, user, WechatImage)


@router.get('/wechat/messages/{message_id}/recognition', response_model=RecognitionResult, response_model_exclude_unset=True)
def get_recognition(message_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ)):
    conversation_id = db.scalar(select(WechatMessage.conversation_id).where(WechatMessage.id == message_id))
    if conversation_id is None: raise NotFound('消息不存在')
    get_conversation(db, conversation_id, user)
    voice = db.execute(select(WechatVoice.status, WechatVoice.transcript).where(WechatVoice.message_id == message_id)).one_or_none()
    image = db.execute(select(WechatImage.status, WechatImage.recognition_text).where(WechatImage.message_id == message_id)).one_or_none()
    record_audit(db, action=AuditAction.WECHAT_READ, entity_type='wechat_conversation', entity_id=conversation_id, actor=user.username, after={'message_id':message_id})
    return {'message_id':message_id, 'voice':{'status':voice.status, 'text':voice.transcript} if voice else None, 'image':{'status':image.status, 'text':image.recognition_text} if image else None}

@router.put('/wechat/messages/{message_id}/attachments', response_model=AttachmentResult, response_model_exclude_unset=True)
async def upload_attachment(message_id: int, request: Request, filename: str = Query(min_length=1, max_length=255), identity_confirmed: bool = Query(), db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    # 旧助手会先上传原件再处理语音或图片；直接丢弃，避免影响后续转换。
    _accessible_message(db, message_id, user, require_owner=True)
    return {'stored': False}

@router.get('/wechat/messages/{message_id}/voice/download')
def export_voice(message_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_EXPORT)):
    return _read_media(db, message_id, user, WechatVoice, download=True)


@router.get('/wechat/messages/{message_id}/image/download')
def export_image(message_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_EXPORT)):
    return _read_media(db, message_id, user, WechatImage, download=True)
