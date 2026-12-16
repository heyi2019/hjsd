"""业务人员可提交本功能反馈，专项样本库的读取与维护另需管理权限。"""
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import PermissionDenied
from app.core.security import CurrentUser, PERM_OPTION_SET_MANAGE
from app.settings.ai_training import samples
from app.settings.ai_training.access import can_contribute
from app.settings.ai_training.schemas import (
    CreateSample, EvaluateSample, ReviewSample, SampleImport, SampleOut, UpdateSample,
)
from app.settings.auth.session import get_current_user
from app.shared.ai.ai_training import Feature, load_training

router = APIRouter(prefix="/ai-training/{feature}", tags=["AI 专项训练"])
DB = Annotated[Session, Depends(get_db)]


def _contributor(feature: Feature, user: Annotated[CurrentUser, Depends(get_current_user)]) -> CurrentUser:
    if not can_contribute(feature, user):
        raise PermissionDenied("缺少相应的业务权限")
    return user


Contributor = Annotated[CurrentUser, Depends(_contributor)]


def _manager(user: Contributor) -> CurrentUser:
    if not user.has(PERM_OPTION_SET_MANAGE):
        raise PermissionDenied("缺少专项训练管理权限")
    return user


Manager = Annotated[CurrentUser, Depends(_manager)]


@router.get("")
def list_samples(feature: Feature, db: DB, user: Manager) -> dict:
    items = load_training(db, feature)
    return {"items": items, "stats": samples.statistics(items)}


@router.post("")
def submit_sample(feature: Feature, payload: CreateSample, db: DB, user: Contributor) -> SampleOut:
    return samples.create(db, feature, payload, user)


@router.put("/{sample_id}")
def update_sample(feature: Feature, sample_id: str, payload: UpdateSample, db: DB, user: Manager) -> SampleOut:
    return samples.change(db, feature, sample_id, payload, user.username)


@router.post("/{sample_id}/review")
def review_sample(feature: Feature, sample_id: str, payload: ReviewSample, db: DB, user: Manager) -> SampleOut:
    return samples.change(db, feature, sample_id, payload, user.username)


@router.post("/{sample_id}/evaluate")
def evaluate_sample(feature: Feature, sample_id: str, payload: EvaluateSample, db: DB, user: Manager) -> SampleOut:
    return samples.change(db, feature, sample_id, payload, user.username)


@router.post("/import")
def import_samples(feature: Feature, payload: SampleImport, db: DB, user: Manager) -> dict:
    return samples.import_samples(db, feature, payload, user.username)
