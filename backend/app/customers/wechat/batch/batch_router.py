"""微信批量分析任务接口。"""
from app.customers.wechat.response_schemas import BatchCompact, BatchList, BatchOutput
from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import CurrentUser, PERM_WECHAT_READ, PERM_WECHAT_MANAGE
from app.settings.auth.session import require_permissions
from .batch_execution import BatchCreate, BatchProcess, create_task, process_task
from .batch_queries import _get_batch, batch_page
from .batch_output import _batch_output
from .batch_settings import router as settings_router


router = APIRouter(tags=['微信批量分析'])


router.include_router(settings_router)


@router.post('/wechat/batch-analyses', status_code=201, response_model=BatchOutput, response_model_exclude_unset=True)
def create_batch(payload: BatchCreate, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE), idempotency_key: str = Header(alias="Idempotency-Key"), automatic: bool = Header(default=False, alias="X-Wechat-Automatic")):
    return create_task(payload, db, user, idempotency_key, automatic)


@router.get('/wechat/batch-analyses', response_model=BatchList, response_model_exclude_unset=True)
def list_batches(unfinished: bool = False, limit: int = Query(default=100, ge=1, le=100),
                 before_id: int | None = Query(default=None, gt=0), db: Session = Depends(get_db),
                 user: CurrentUser = require_permissions(PERM_WECHAT_READ)):
    return batch_page(db, user, unfinished, limit, before_id)


@router.get('/wechat/batch-analyses/{batch_id}', response_model=BatchOutput, response_model_exclude_unset=True)
def get_batch(batch_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ)):
    return _batch_output(db,_get_batch(db,batch_id,user))

@router.post('/wechat/batch-analyses/{batch_id}/process', response_model=BatchOutput | BatchCompact, response_model_exclude_unset=True)
def process_batch(batch_id: int, payload: BatchProcess, compact: bool = False, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE), automatic: bool = Header(default=False, alias="X-Wechat-Automatic")):
    return process_task(batch_id, payload, compact, db, user, automatic)
