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
    message = db.get(WechatMessage, message_id)
    if message is None: raise NotFound('消息不存在')
    get_conversation(db, message.conversation_id, user)
    voice = db.scalar(select(WechatVoice).where(WechatVoice.message_id == message_id))
    if voice is None: raise NotFound('语音未上传')
    record_audit(db, action=AuditAction.WECHAT_READ, entity_type='wechat_conversation', entity_id=message.conversation_id, actor=user.username, after={'message_id':message_id})
    return Response(content=voice.audio_wav, media_type='audio/wav', headers={'Cache-Control':'no-store'})

@router.post('/wechat/messages/{message_id}/transcriptions', response_model=MediaRecognition, response_model_exclude_unset=True)
def transcribe(message_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    message = db.get(WechatMessage, message_id)
    if message is None: raise NotFound('消息不存在')
    _owner(get_conversation(db, message.conversation_id, user), user)
    voice = _lock_recognition(db, WechatVoice, message_id)
    if voice is None: raise NotFound('语音未上传')
    if not _recognition_settings(db)['voice_enabled']: raise Validation('语音转写已关闭')
    if voice.status == 'COMPLETE':
        return {'message_id':message_id, 'status':voice.status, 'text':voice.transcript}
    try:
        key, _ = _settings(db)
        with record_usage(db, actor_id=user.id, operation='VOICE', model='asr', conversation_id=message.conversation_id):
            result = transcribe_wav(key, voice.audio_wav)
    except (AnalysisError, Validation):
        voice.status = 'FAILED'; voice.updated_by = user.username
        record_audit(db, action=AuditAction.WECHAT_TRANSCRIBE, entity_type='wechat_conversation', entity_id=message.conversation_id, actor=user.username, after={'message_id':message_id, 'status':'FAILED'})
        return JSONResponse(status_code=502, content={'code':'WECHAT_TRANSCRIPTION_FAILED', 'message':'语音转写失败，请检查配置后重试', 'details':{'message_id':message_id}})
    voice.transcript = result['text']; voice.status = 'COMPLETE'; voice.updated_by = user.username
    record_audit(db, action=AuditAction.WECHAT_TRANSCRIBE, entity_type='wechat_conversation', entity_id=message.conversation_id, actor=user.username, after={'message_id':message_id})
    return {'message_id':message_id, 'status':voice.status, 'text':voice.transcript}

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
    message = db.get(WechatMessage, message_id)
    if message is None: raise NotFound('消息不存在')
    get_conversation(db, message.conversation_id, user)
    image = db.scalar(select(WechatImage).where(WechatImage.message_id == message_id))
    if image is None: raise NotFound('图片未上传')
    record_audit(db, action=AuditAction.WECHAT_READ, entity_type='wechat_conversation', entity_id=message.conversation_id, actor=user.username, after={'message_id':message_id})
    return Response(content=image.image_data, media_type=image.mime, headers={'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'})

@router.post('/wechat/messages/{message_id}/image-recognitions', response_model=MediaRecognition, response_model_exclude_unset=True)
def process_image(message_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    message = db.get(WechatMessage, message_id)
    if message is None: raise NotFound('消息不存在')
    _owner(get_conversation(db, message.conversation_id, user), user)
    image = _lock_recognition(db, WechatImage, message_id)
    if image is None: raise NotFound('图片未上传')
    if not _recognition_settings(db)['image_enabled']: raise Validation('图片识别已关闭')
    if image.status == 'COMPLETE':
        return {'message_id':message_id, 'status':image.status, 'text':image.recognition_text}
    try:
        key, _ = _settings(db)
        with record_usage(db, actor_id=user.id, operation='IMAGE', model='deepseek-flash', conversation_id=message.conversation_id):
            result = recognize_image(key, image.image_data)
    except (AnalysisError, Validation):
        image.status = 'FAILED'; image.updated_by = user.username
        record_audit(db, action=AuditAction.WECHAT_IMAGE_RECOGNIZE, entity_type='wechat_conversation', entity_id=message.conversation_id, actor=user.username, after={'message_id':message_id, 'status':'FAILED'})
        return JSONResponse(status_code=502, content={'code':'WECHAT_IMAGE_RECOGNITION_FAILED', 'message':'图片识别失败，请检查配置后重试', 'details':{'message_id':message_id}})
    image.recognition_text = result['text']; image.status = 'COMPLETE'; image.updated_by = user.username
    record_audit(db, action=AuditAction.WECHAT_IMAGE_RECOGNIZE, entity_type='wechat_conversation', entity_id=message.conversation_id, actor=user.username, after={'message_id':message_id})
    return {'message_id':message_id, 'status':image.status, 'text':image.recognition_text}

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
    message = db.get(WechatMessage, message_id)
    if message is None: raise NotFound('消息不存在')
    _owner(get_conversation(db, message.conversation_id, user), user)
    return {'stored': False}

@router.get('/wechat/messages/{message_id}/voice/download')
def export_voice(message_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_EXPORT)):
    message = db.get(WechatMessage, message_id)
    if message is None: raise NotFound('消息不存在')
    get_conversation(db, message.conversation_id, user)
    voice = db.scalar(select(WechatVoice).where(WechatVoice.message_id == message_id))
    if voice is None: raise NotFound('语音未上传')
    record_audit(db, action=AuditAction.WECHAT_EXPORT, entity_type='wechat_conversation', entity_id=message.conversation_id, actor=user.username, after={'message_id':message_id})
    return Response(content=voice.audio_wav, media_type='application/octet-stream', headers={'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'Content-Disposition':'attachment; filename="voice.wav"'})

@router.get('/wechat/messages/{message_id}/image/download')
def export_image(message_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_EXPORT)):
    message = db.get(WechatMessage, message_id)
    if message is None: raise NotFound('消息不存在')
    get_conversation(db, message.conversation_id, user)
    image = db.scalar(select(WechatImage).where(WechatImage.message_id == message_id))
    if image is None: raise NotFound('图片未上传')
    suffix={'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp'}[image.mime]
    record_audit(db, action=AuditAction.WECHAT_EXPORT, entity_type='wechat_conversation', entity_id=message.conversation_id, actor=user.username, after={'message_id':message_id})
    return Response(content=image.image_data, media_type='application/octet-stream', headers={'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'Content-Disposition':f'attachment; filename="image.{suffix}"'})
