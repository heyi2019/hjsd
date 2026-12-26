"""作图配置接口与权限。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser, PERM_ARTWORK_CONFIGURE, PERM_ARTWORK_USAGE_READ
from app.settings.auth.session import require_permissions
from app.settings.ai_configuration.openai_network import router as network_router
from .schemas import Configuration, ConfigurationOut, DeviceIn, ModelSelection, ModelStatus, Reconcile
from . import configuration, devices as device_service, diagnostics, usage as usage_service


router = APIRouter(prefix="/artwork-settings", tags=["AI作图配置"])
router.include_router(network_router)
DB = Annotated[Session, Depends(get_db)]
Manager = Annotated[CurrentUser, require_permissions(PERM_ARTWORK_CONFIGURE)]
Reader = Annotated[CurrentUser, require_permissions(PERM_ARTWORK_USAGE_READ)]


@router.get("/model-selection")
def read_models(db: DB, user: Manager) -> dict:
    return configuration.read_models(db, user)


@router.put("/model-selection")
def save_models(payload: ModelSelection, db: DB, user: Manager) -> dict:
    return configuration.save_models(payload, db, user)


@router.get("/configuration", response_model=ConfigurationOut)
def read(db: DB, user: Manager):
    return configuration.read(db, user)


@router.put("/models/{config_id}/status", response_model=ConfigurationOut)
def change_model_status(config_id: int, payload: ModelStatus, db: DB, user: Manager):
    return configuration.change_model_status(config_id, payload, db, user)


@router.put("/configuration", response_model=ConfigurationOut)
def configure(payload: Configuration, db: DB, user: Manager):
    return configuration.configure(payload, db, user)


@router.get("/devices", response_model=list[dict[str, object]])
def devices(db: DB, user: Manager):
    return device_service.devices(db, user)


@router.post("/devices", status_code=201, response_model=dict[str, object])
def pair(payload: DeviceIn, db: DB, user: Manager):
    return device_service.pair(payload, db, user)


@router.post("/devices/{device_id}/revoke", response_model=dict[str, int])
def revoke(device_id: int, db: DB, user: Manager):
    return device_service.revoke(device_id, db, user)


@router.post("/tests", status_code=201, response_model=dict[str, int])
def test(db: DB, user: Manager, config_id: int | None = None):
    return diagnostics.test(db, user, config_id)


@router.get("/tests/{job_id}", response_model=dict[str, object])
def test_status(job_id: int, db: DB, user: Manager):
    return diagnostics.test_status(job_id, db, user)


@router.get("/usage", response_model=dict[str, object])
def usage(db: DB, user: Reader, offset: int = Query(0, ge=0)):
    return usage_service.usage(db, user, offset)


@router.get("/calls/pending", response_model=list[dict[str, object]])
def pending(db: DB, user: Manager):
    return usage_service.pending(db, user)


@router.post("/jobs/{job_id}/reconcile", response_model=dict[str, int])
def reconcile(job_id: int, payload: Reconcile, db: DB, user: Manager):
    return usage_service.reconcile(job_id, payload, db, user)
