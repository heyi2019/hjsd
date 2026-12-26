"""作图连通性测试与状态查询。"""

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser
from app.domain.artwork import ArtworkConfig, ArtworkJob
from app.settings.ai_configuration.model_selection import catalog
from app.shared.audit import record_audit
from .devices import devices


def test(db: Session, user: CurrentUser, config_id: int | None = None):
    if config_id is not None:
        config = next((row for row in catalog(db).values() if row.id == config_id), None)
        if not config:
            raise Conflict("模型已变更，请刷新后再测试")
    else:
        config = db.scalar(select(ArtworkConfig).where(ArtworkConfig.active.is_(True)))
    if not config:
        raise Validation("请先保存配置")
    if config.device_id and not any(d["online"] and d["id"] == config.device_id for d in devices(db, user)):
        raise Conflict("本地电脑离线")
    job = ArtworkJob(kind="TEST", actor_id=user.id, status="QUEUED", config_id=config.id, inputs=[],
                     instructions="", created_by=user.username, updated_by=user.username)
    db.add(job)
    db.flush()
    record_audit(db, action="ARTWORK_TEST", entity_type="artwork_job", entity_id=job.id, actor=user.username)
    return {"id": job.id}


def test_status(job_id: int, db: Session, user: CurrentUser):
    job = db.get(ArtworkJob, job_id)
    if not job or job.kind != "TEST":
        raise NotFound("测试不存在")
    return {"status": job.status, "error": job.error, "result": job.result}
