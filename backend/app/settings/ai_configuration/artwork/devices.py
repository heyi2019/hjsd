"""作图设备查询、配对与撤销。"""
from datetime import timedelta
from hashlib import sha256
from secrets import token_urlsafe

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.errors import NotFound
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.artwork import ArtworkConfig, ArtworkDevice, ArtworkJob
from app.shared.audit import record_audit
from .schemas import DeviceIn


def devices(db: Session, user: CurrentUser):
    return [{"id": d.id, "name": d.name, "paired": not d.pair_until,
             "online": bool(d.seen_at and d.seen_at >= now_second() - timedelta(seconds=90))}
            for d in db.scalars(select(ArtworkDevice).where(ArtworkDevice.revoked.is_(False)))]


def pair(payload: DeviceIn, db: Session, user: CurrentUser):
    code = token_urlsafe(32)
    device = ArtworkDevice(name=payload.name, token_hash=sha256(code.encode()).hexdigest(),
                           pair_until=now_second() + timedelta(minutes=10),
                           created_by=user.username, updated_by=user.username)
    db.add(device)
    db.flush()
    record_audit(db, action="ARTWORK_PAIR", entity_type="artwork_device", entity_id=device.id, actor=user.username)
    return {"code": code, "expires": device.pair_until}


def revoke(device_id: int, db: Session, user: CurrentUser):
    device = db.get(ArtworkDevice, device_id, with_for_update=True)
    if not device:
        raise NotFound("设备不存在")
    device.revoked = True
    device.updated_by = user.username
    db.execute(update(ArtworkJob).where(ArtworkJob.config_id.in_(select(ArtworkConfig.id).where(
        ArtworkConfig.device_id == device_id)), ArtworkJob.status.in_(["RUNNING", "WAITING_DEVICE", "QUEUED"])
    ).values(status="FAILED", error="设备授权已撤销", lease_hash=None, recovery="RECONCILE"))
    record_audit(db, action="ARTWORK_REVOKE", entity_type="artwork_device", entity_id=device.id, actor=user.username)
    return {"id": device.id}
