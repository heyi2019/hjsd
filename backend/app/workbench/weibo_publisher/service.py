"""按商品串行合并两个来源，提醒版本和个人已读状态分别保存。"""
from __future__ import annotations

from datetime import timedelta
from hashlib import sha256
from secrets import compare_digest, token_urlsafe
from time import time_ns
from uuid import uuid4

from sqlalchemy import and_, delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, NotFound
from app.core.money import to_money
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.weibo import (
    WeiboAsset, WeiboCapture, WeiboCommand, WeiboJob, WeiboProduct, WeiboProductArchive,
    WeiboProductRead, WeiboSetting, WeiboStateRevision,
)
from app.shared.audit import record_audit
from app.workbench.weibo_publisher import schemas

_CAPTURE_PRICES = {"original": "原价", "cost": "折后提货价", "display": "展示价"}
_PRODUCT_PRICES = {"floor_price": "floorPrice", "private_price": "privatePrice", "price": "price"}


def _alert_order(version: str) -> int:
    # 同一商品的 syncedAt 严格递增。即使某项反复变动覆盖了已读版本，仍可比较先后。
    # 旧版 UUID 没有时间前缀，只能精确匹配，且一定早于新版。
    stamp, separator, _ = version.partition(":")
    return int(stamp) if separator and stamp.isdecimal() else 0


def _unread_alert(alert: dict | None, read_id: str | None) -> dict | None:
    if not alert or alert["id"] == read_id:
        return None
    cutoff = _alert_order(read_id) if read_id else 0
    versions = alert.get("versions", {})
    changes = []
    for change in alert["changes"]:
        version = versions.get(change["label"], alert["id"])
        if version != read_id and (not cutoff or _alert_order(version) > cutoff):
            changes.append(change)
    return {"id": alert["id"], "at": alert["at"], "changes": changes} if changes else None


def _cost_time(row: WeiboProduct) -> int | None:
    if row.cost is None:
        return None
    # 采集和同步时间都不能证明发生过变价。
    return (row.capture or {}).get("priceUpdatedAt") or None


def _next_cost_time(row: WeiboProduct, capture: schemas.Capture) -> int | None:
    if capture.cost is None:
        return None
    if row.cost is None:
        # 首次导入可以携带本机已记录的实际变价。补齐缺失价格本身不算变动。
        if row.capture is None and 0 < (capture.price_updated_at or 0) <= capture.synced_at:
            return capture.price_updated_at
        return None
    previous = _cost_time(row)
    if row.cost == to_money(capture.cost):
        return previous
    # 离线期间可能先变价再同价刷新，只有两次同步之间的变价时间可用于补传。
    last_sync = (row.capture or {}).get("syncedAt", 0)
    changed_at = capture.price_updated_at or 0
    if not last_sync < changed_at <= capture.synced_at:
        changed_at = capture.synced_at
    return max(previous or 0, changed_at) or None


def _item(row: WeiboProduct, read_id: str | None) -> schemas.ProductOut:
    capture = product = None
    if row.capture is not None:
        capture = {**row.capture, "priceUpdatedAt": _cost_time(row)}
        capture.update({key: str(getattr(row, key)) for key in _CAPTURE_PRICES if getattr(row, key) is not None})
    if row.product is not None:
        product = {**row.product, **{alias: str(getattr(row, key)) for key, alias in _PRODUCT_PRICES.items()
                                     if getattr(row, key) is not None}}
    return schemas.ProductOut.model_validate({
        "goods": row.goods, "capture": capture, "product": product,
        "priceAlert": _unread_alert(row.price_alert, read_id),
    })


def list_products(db: Session, user: CurrentUser) -> schemas.ProductsOut:
    rows = db.execute(
        select(WeiboProduct, WeiboProductRead.alert_id)
        .outerjoin(WeiboProductRead, and_(WeiboProductRead.goods == WeiboProduct.goods,
                                          WeiboProductRead.user_id == user.id))
        .order_by(WeiboProduct.goods)
    )
    return schemas.ProductsOut(items=[_item(row, read_id) for row, read_id in rows])


def _merge_alert(previous: dict | None, changes: dict, synced_at: int) -> dict:
    # 每个价格仅保留最近一次变化，内部版本不随响应下发。
    previous = previous or {}
    latest = {change["label"]: change for change in previous.get("changes", [])}
    versions = previous.get("versions") or dict.fromkeys(latest, previous.get("id"))
    alert_id = f"{synced_at}:{uuid4().hex[:16]}"
    latest.update(changes)
    return {"id": alert_id, "at": time_ns() // 1_000_000,
            "versions": {**versions, **dict.fromkeys(changes, alert_id)},
            "changes": [latest[label] for label in _CAPTURE_PRICES.values() if label in latest]}


def _apply_capture(row: WeiboProduct, capture: schemas.Capture) -> None:
    cost_time = _next_cost_time(row, capture)
    changes = {}
    for key, label in _CAPTURE_PRICES.items():
        value = getattr(capture, key)
        before = getattr(row, key)
        after = to_money(value) if value is not None else None
        if before is not None and after is not None and after != before:
            changes[label] = {"label": label, "before": str(before), "after": str(after),
                              "delta": f"{after - before:+.2f}"}
        setattr(row, key, after)
    source = capture.model_dump(by_alias=True, exclude_none=True, exclude=set(_CAPTURE_PRICES))
    row.capture = {**source, "priceUpdatedAt": cost_time}
    if changes:
        row.price_alert = _merge_alert(row.price_alert, changes, capture.synced_at)


def _audit_state(row: WeiboProduct) -> dict | None:
    if row.capture is None and row.product is None:
        return None
    # 审计记录版本和价格依据，不复制商户资料或标题。
    state = {
        "syncedAt": (row.capture or {}).get("syncedAt"),
        "priceUpdatedAt": _cost_time(row),
        "shelfStatus": (row.capture or {}).get("shelfStatus"),
        "updatedAt": (row.product or {}).get("updatedAt"),
        "alertId": (row.price_alert or {}).get("id"),
    }
    for key in (*_CAPTURE_PRICES, *_PRODUCT_PRICES):
        value = getattr(row, key)
        if value is not None:
            state[_PRODUCT_PRICES.get(key, key)] = str(value)
    return state


def _merge(db: Session, row: WeiboProduct, item: schemas.ProductItem, user: CurrentUser) -> None:
    capture, product = item.capture, item.product
    take_capture = capture is not None and (row.capture is None or capture.synced_at > row.capture["syncedAt"])
    take_product = product is not None and (row.product is None or product.updated_at > row.product["updatedAt"])
    if not take_capture and not take_product:
        return
    before = _audit_state(row)
    if take_capture:
        _apply_capture(row, capture)
    if take_product:
        row.product = product.model_dump(by_alias=True, exclude_none=True, exclude=set(_PRODUCT_PRICES))
        for key in _PRODUCT_PRICES:
            value = getattr(product, key)
            setattr(row, key, to_money(value) if value is not None else None)
    row.updated_by = user.username
    record_audit(db, actor=user.username, action="WEIBO_PRODUCT_SYNC", entity_type="weibo_product",
                 entity_id=row.goods, before=before, after=_audit_state(row))


def sync_products(db: Session, user: CurrentUser, payload: schemas.SyncRequest) -> schemas.ProductsOut:
    # 首次导入也要防并发。按编号顺序补行并加锁，锁内再按来源比较版本。
    goods = sorted(item.goods for item in payload.items)
    db.execute(insert(WeiboProduct).values([
        {"goods": key, "created_by": user.username, "updated_by": user.username} for key in goods
    ]).on_conflict_do_nothing(index_elements=[WeiboProduct.goods]))
    locked = db.scalars(select(WeiboProduct).where(WeiboProduct.goods.in_(goods))
                        .order_by(WeiboProduct.goods).with_for_update().execution_options(populate_existing=True))
    rows = {row.goods: row for row in locked}
    read_ids = dict(db.execute(select(WeiboProductRead.goods, WeiboProductRead.alert_id).where(
        WeiboProductRead.user_id == user.id, WeiboProductRead.goods.in_(goods),
    )).all())
    results = []
    for item in payload.items:
        row = rows[item.goods]
        _merge(db, row, item, user)
        results.append(_item(row, read_ids.get(item.goods)))
    return schemas.ProductsOut(items=results)


def edit_product(db: Session, user: CurrentUser, goods: str, edit: schemas.EditRequest) -> schemas.ProductOut:
    row = db.get(WeiboProduct, goods, with_for_update=True, populate_existing=True)
    if row is None:
        raise NotFound("微博商品不存在")
    version = (row.product or {}).get("updatedAt")
    cost = to_money(edit.expected_cost) if edit.expected_cost is not None else None
    if version != edit.expected_version or cost != row.cost:
        raise Conflict("商品档案或折后提货价已更新，请关闭编辑并刷新商品", code=ErrorCode.VERSION_CONFLICT)
    current = _item(row, None).product
    fields = current.model_dump(by_alias=True) if current else {}
    fields.update(edit.model_dump(by_alias=True, exclude={"expected_version", "expected_cost"}))
    fields["updatedAt"] = max(time_ns() // 1_000_000, (version or 0) + 1)
    _merge(db, row, schemas.ProductItem(goods=goods, product=schemas.Product.model_validate(fields)), user)
    read = db.get(WeiboProductRead, (goods, user.id))
    return _item(row, read.alert_id if read else None)


def mark_read(db: Session, user: CurrentUser, goods: str, alert_id: str) -> schemas.ProductOut:
    row = db.get(WeiboProduct, goods, with_for_update=True, populate_existing=True)
    if row is None:
        raise NotFound("微博商品不存在")
    if not row.price_alert or row.price_alert["id"] != alert_id:
        raise Conflict("价格提醒已变化，请刷新商品列表后核对", code=ErrorCode.VERSION_CONFLICT)
    read = db.get(WeiboProductRead, (goods, user.id), populate_existing=True)
    if read is not None and read.alert_id == alert_id:
        return _item(row, alert_id)
    before = {"alertId": read.alert_id, "userId": user.id} if read else None
    if read is None:
        read = WeiboProductRead(goods=goods, user_id=user.id)
        db.add(read)
    read.alert_id = alert_id
    read.read_at = now_second()
    record_audit(db, actor=user.username, action="WEIBO_PRODUCT_READ", entity_type="weibo_product_read",
                 entity_id=goods, before=before, after={"alertId": alert_id, "userId": user.id})
    return _item(row, alert_id)


# ── 工作台状态后端化 ──────────────────────────────────────────────────────


def _state_rows(db: Session, user_id: int) -> dict[str, list[dict]]:
    jobs = db.scalars(select(WeiboJob).where(WeiboJob.user_id == user_id)).all()
    archives = db.scalars(select(WeiboProductArchive).where(WeiboProductArchive.user_id == user_id)).all()
    captures = db.scalars(select(WeiboCapture).where(WeiboCapture.user_id == user_id)).all()
    assets = db.scalars(select(WeiboAsset).where(WeiboAsset.user_id == user_id)).all()
    return {
        "jobs": [_job_out(row) for row in jobs],
        "archives": [_archive_out(row) for row in archives],
        "captures": [_capture_out(row) for row in captures],
        "assets": [{"storageKey": row.storage_key, "images": row.images} for row in assets],
    }


def _job_out(row: WeiboJob) -> dict:
    return {
        "id": row.id, "goods": row.goods, "code": row.code, "status": row.status,
        "batch": row.batch, "price": str(row.price) if row.price is not None else None,
        "payload": row.payload,
    }


def _archive_out(row: WeiboProductArchive) -> dict:
    return {"goods": row.goods, "code": row.code, "revision": row.revision,
            "count": row.count, "payload": row.payload}


def _capture_out(row: WeiboCapture) -> dict:
    return {"goods": row.goods, "syncedAt": row.synced_at, "payload": row.payload}


def _settings_out(row: WeiboSetting | None) -> dict:
    if row is None:
        return {"interval": "60", "daily": "10", "topics": "", "nextCode": "YYW001",
                "markup": None, "collectionPlan": None, "collectionReport": ""}
    return {
        "interval": row.interval, "daily": row.daily, "topics": row.topics,
        "nextCode": row.next_code, "markup": row.markup,
        "collectionPlan": row.collection_plan, "collectionReport": row.collection_report,
    }


def load_state(db: Session, user: CurrentUser) -> schemas.StateOut:
    rows = _state_rows(db, user.id)
    setting = db.get(WeiboSetting, user.id)
    version = db.get(WeiboStateRevision, user.id)
    return schemas.StateOut(revision=version.revision if version else "00000000-0000-0000-0000-000000000000",
                            settings=_settings_out(setting), **rows)


def save_state(db: Session, user: CurrentUser, state: schemas.StateIn) -> schemas.StateOut:
    # 乐观锁：首次 revision 为 None 时允许初始化；已有版本必须精确匹配。
    version = db.get(WeiboStateRevision, user.id, with_for_update=True)
    current_rev = version.revision if version else None
    if state.revision != current_rev:
        raise Conflict("工作台状态已在其他窗口更新，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)

    before = {key: len(value) for key, value in _state_rows(db, user.id).items()}
    before["settings"] = _settings_out(db.get(WeiboSetting, user.id))

    uid = user.id
    # 整份替换该账号的状态，事务内先删后插，避免残留已移除的任务或配图。
    db.execute(delete(WeiboJob).where(WeiboJob.user_id == uid))
    db.execute(delete(WeiboProductArchive).where(WeiboProductArchive.user_id == uid))
    db.execute(delete(WeiboCapture).where(WeiboCapture.user_id == uid))
    db.execute(delete(WeiboAsset).where(WeiboAsset.user_id == uid))

    for item in state.jobs:
        db.add(WeiboJob(id=item.id, user_id=uid, goods=item.goods, code=item.code,
                        status=item.status, batch=item.batch,
                        price=to_money(item.price) if item.price is not None else None,
                        payload=item.payload, created_by=user.username, updated_by=user.username))
    for item in state.archives:
        db.add(WeiboProductArchive(goods=item.goods, user_id=uid, code=item.code,
                                   revision=item.revision, count=item.count,
                                   payload=item.payload, created_by=user.username, updated_by=user.username))
    for item in state.captures:
        db.add(WeiboCapture(goods=item.goods, user_id=uid, synced_at=item.synced_at,
                            payload=item.payload, created_by=user.username, updated_by=user.username))
    for item in state.assets:
        db.add(WeiboAsset(storage_key=item.storage_key, user_id=uid, images=item.images,
                          created_by=user.username, updated_by=user.username))

    settings = state.settings
    row = db.get(WeiboSetting, uid)
    if row is None:
        row = WeiboSetting(user_id=uid, created_by=user.username)
        db.add(row)
    row.interval = settings.interval
    row.daily = settings.daily
    row.topics = settings.topics
    row.next_code = settings.next_code
    row.markup = settings.markup
    row.collection_plan = settings.collection_plan
    row.collection_report = settings.collection_report
    row.updated_by = user.username

    new_rev = str(uuid4())
    if version is None:
        db.add(WeiboStateRevision(user_id=uid, revision=new_rev))
    else:
        version.revision = new_rev

    record_audit(db, actor=user.username, action="WEIBO_STATE_SYNC", entity_type="weibo_workbench_state",
                 entity_id=str(uid), before=before,
                 after={"jobs": len(state.jobs), "archives": len(state.archives),
                        "captures": len(state.captures), "assets": len(state.assets), "revision": new_rev})
    return load_state(db, user)


# ── 本机执行器命令 ────────────────────────────────────────────────────────

_COMMAND_LEASE = timedelta(minutes=5)


# 登录类命令含一次性凭证（验证码）。验证码不落库：create 时剥离到进程内存，
# claim 时注入下发执行器，finish/cancel 时清除。库里只留脱敏占位（never 明文）。
_LOGIN_ACTIONS = frozenset({"sendSms", "loginMerchant"})
_SENSITIVE_FIELDS = frozenset({"otp", "phone"})
_Secrets: dict[int, dict] = {}  # command_id -> 明文敏感字段；本机单进程即时执行


def _command_out(row: WeiboCommand, secrets: dict | None = None) -> dict:
    payload = dict(row.payload or {})
    if secrets:
        payload.update(secrets)
    return {
        "id": row.id, "action": row.action, "status": row.status,
        "payload": payload, "progress": row.progress, "result": row.result,
        "error": row.error, "attempt": row.attempt,
    }


def create_command(db: Session, user: CurrentUser, action: str, payload: dict) -> dict:
    # 同一动作 + 同一 payload 的排队任务不重复入队（执行器忙时前端可能重复点）。
    # 登录命令跳过去重：每次短信验证码不同，且明文不入 fingerprint。
    import json
    if action not in _LOGIN_ACTIONS:
        fingerprint = sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        existing = db.scalar(select(WeiboCommand).where(
            WeiboCommand.user_id == user.id, WeiboCommand.action == action,
            WeiboCommand.status == "QUEUED",
        ).with_for_update())
        if existing is not None and sha256(json.dumps(existing.payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest() == fingerprint:
            return _command_out(existing)
    stored = {k: ("***" if k in _SENSITIVE_FIELDS and v else v) for k, v in payload.items()} \
        if action in _LOGIN_ACTIONS else dict(payload)
    row = WeiboCommand(user_id=user.id, action=action, status="QUEUED", payload=stored,
                       created_by=user.username, updated_by=user.username)
    db.add(row)
    db.flush()
    if action in _LOGIN_ACTIONS:
        _Secrets[row.id] = {k: payload[k] for k in _SENSITIVE_FIELDS if payload.get(k)}
    record_audit(db, actor=user.username, action="WEIBO_COMMAND_CREATE", entity_type="weibo_command",
                 entity_id=row.id, after={"action": action})
    return _command_out(row)


def list_commands(db: Session, user: CurrentUser, limit: int = 100) -> list[dict]:
    rows = db.scalars(select(WeiboCommand).where(WeiboCommand.user_id == user.id)
                      .order_by(WeiboCommand.id.desc()).limit(limit)).all()
    return [_command_out(row) for row in rows]


def _digest(value: str) -> str:
    return sha256(value.encode()).hexdigest()


def claim_command(db: Session, user: CurrentUser) -> tuple[dict | None, str | None]:
    now = now_second()
    # 收回过期租约：执行器崩溃后任务可重新领取。
    expired = db.scalars(select(WeiboCommand).where(
        WeiboCommand.user_id == user.id, WeiboCommand.status == "RUNNING",
        WeiboCommand.lease_until < now,
    ).with_for_update(skip_locked=True)).all()
    for row in expired:
        row.status = "QUEUED"
        row.lease_hash = None
        row.lease_until = None
    row = db.scalar(select(WeiboCommand).where(
        WeiboCommand.user_id == user.id, WeiboCommand.status == "QUEUED",
    ).order_by(WeiboCommand.id).with_for_update(skip_locked=True).limit(1))
    if row is None:
        return None, None
    token = token_urlsafe(32)
    row.status = "RUNNING"
    row.attempt += 1
    row.lease_hash = _digest(token)
    row.lease_until = now + _COMMAND_LEASE
    row.error = ""
    record_audit(db, actor=user.username, action="WEIBO_COMMAND_CLAIM", entity_type="weibo_command",
                 entity_id=row.id, after={"attempt": row.attempt})
    return _command_out(row, _Secrets.get(row.id)), token


def _leased(db: Session, user: CurrentUser, command_id: int, lease: str) -> WeiboCommand:
    row = db.get(WeiboCommand, command_id, with_for_update=True)
    if (row is None or row.user_id != user.id or row.status != "RUNNING"
            or not row.lease_hash or not compare_digest(row.lease_hash, _digest(lease))
            or not row.lease_until or row.lease_until < now_second()):
        raise Conflict("命令租约已失效，请重新领取", code=ErrorCode.VERSION_CONFLICT)
    return row


def report_progress(db: Session, user: CurrentUser, command_id: int, lease: str, progress: dict) -> dict:
    row = _leased(db, user, command_id, lease)
    row.progress = progress
    row.lease_until = now_second() + _COMMAND_LEASE
    return _command_out(row)


def finish_command(db: Session, user: CurrentUser, command_id: int, lease: str,
                   result: dict | None, error: str) -> dict:
    row = _leased(db, user, command_id, lease)
    row.status = "FAILED" if error else "SUCCEEDED"
    row.result = result
    row.error = error
    row.lease_hash = None
    row.lease_until = None
    _Secrets.pop(command_id, None)
    record_audit(db, actor=user.username, action="WEIBO_COMMAND_FINISH", entity_type="weibo_command",
                 entity_id=row.id, after={"status": row.status, "error": error[:200]})
    return _command_out(row)


def cancel_command(db: Session, user: CurrentUser, command_id: int) -> dict:
    row = db.get(WeiboCommand, command_id, with_for_update=True)
    if row is None or row.user_id != user.id:
        raise NotFound("命令不存在")
    if row.status not in ("QUEUED", "RUNNING"):
        raise Conflict("命令已结束，无法取消", code=ErrorCode.ORDER_STATUS_CONFLICT)
    row.status = "CANCELLED"
    row.lease_hash = None
    row.lease_until = None
    _Secrets.pop(command_id, None)
    record_audit(db, actor=user.username, action="WEIBO_COMMAND_CANCEL", entity_type="weibo_command",
                 entity_id=row.id)
    return _command_out(row)
