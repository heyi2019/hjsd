"""按商品串行合并两个来源，提醒版本和个人已读状态分别保存。"""
from __future__ import annotations

from time import time_ns
from uuid import uuid4

from sqlalchemy import and_, delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from app.workbench.weibo_publisher.scoped_store import get_scoped

from app.core.errors import Conflict, ErrorCode, NotFound
from app.core.money import to_money
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.weibo import (
    WeiboAsset, WeiboCapture, WeiboJob, WeiboProduct, WeiboProductArchive,
    WeiboProductRead, WeiboSetting, WeiboStateRevision,
)
from app.shared.audit import record_audit
from app.workbench.weibo_publisher import reviews, schemas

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
                                          WeiboProductRead.team_id.is_not_distinct_from(WeiboProduct.team_id),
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
    ]).on_conflict_do_nothing(index_elements=[WeiboProduct.team_id, WeiboProduct.goods]))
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


def sync_assistant_inventory(db: Session, user: CurrentUser, inventory: list) -> dict:
    """仅同步微博商品。采集与商品档案按各自版本合并，尊重商品编辑权限。"""
    allowed = user.has("weibo.edit")
    items = []
    skipped = 0
    for raw in inventory:
        item = schemas.ProductItem.model_validate(raw)
        if item.product is not None and not allowed:
            skipped += 1
            if item.capture is None:
                continue
            item = schemas.ProductItem(goods=item.goods, capture=item.capture)
        items.append(item)
    items.sort(key=lambda item: item.goods)
    if len({item.goods for item in items}) != len(items):
        raise ValueError("助手库存商品编号重复")
    for start in range(0, len(items), 100):
        sync_products(db, user, schemas.SyncRequest(items=items[start:start + 100]))
    message = f"已核对微博助手库存 {len(items)} 件，请在商品管理查看。"
    if skipped:
        message += f"缺少商品编辑权限，跳过 {skipped} 份商品档案。"
    return {"synced": len(items), "message": message}


def edit_product(db: Session, user: CurrentUser, goods: str, edit: schemas.EditRequest) -> schemas.ProductOut:
    row = get_scoped(db, WeiboProduct, goods=goods, lock=True, refresh=True)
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
    read = get_scoped(db, WeiboProductRead, goods=goods, user_id=user.id)
    return _item(row, read.alert_id if read else None)


def mark_read(db: Session, user: CurrentUser, goods: str, alert_id: str) -> schemas.ProductOut:
    row = get_scoped(db, WeiboProduct, goods=goods, lock=True, refresh=True)
    if row is None:
        raise NotFound("微博商品不存在")
    if not row.price_alert or row.price_alert["id"] != alert_id:
        raise Conflict("价格提醒已变化，请刷新商品列表后核对", code=ErrorCode.VERSION_CONFLICT)
    read = get_scoped(db, WeiboProductRead, goods=goods, user_id=user.id, refresh=True)
    if read is not None and read.alert_id == alert_id:
        return _item(row, alert_id)
    before = {"alertId": read.alert_id, "userId": user.id} if read else None
    if read is None:
        read = WeiboProductRead(product_id=row.row_id, goods=goods, user_id=user.id)
        db.add(read)
    read.alert_id = alert_id
    read.read_at = now_second()
    record_audit(db, actor=user.username, action="WEIBO_PRODUCT_READ", entity_type="weibo_product_read",
                 entity_id=goods, before=before, after={"alertId": alert_id, "userId": user.id})
    return _item(row, alert_id)


# ── 工作台状态后端化 ──────────────────────────────────────────────────────


def _state_rows(db: Session, user_id: int, *, summary: bool = False) -> dict[str, list[dict]]:
    jobs = db.scalars(select(WeiboJob).where(WeiboJob.user_id == user_id)).all()
    archives = db.scalars(select(WeiboProductArchive).where(WeiboProductArchive.user_id == user_id)).all()
    captures = db.scalars(select(WeiboCapture).where(WeiboCapture.user_id == user_id)).all()
    if summary:
        keys = db.scalars(select(WeiboAsset.storage_key).where(
            WeiboAsset.user_id == user_id, func.jsonb_array_length(WeiboAsset.images) > 0))
        assets = [{"storageKey": key, "images": [], "deferred": True} for key in keys]
    else:
        assets = [{"storageKey": row.storage_key, "images": row.images}
                  for row in db.scalars(select(WeiboAsset).where(WeiboAsset.user_id == user_id))]
    return {
        "jobs": [_job_out(row) for row in jobs],
        "archives": [_archive_out(row) for row in archives],
        "captures": [_capture_out(row) for row in captures],
        "assets": assets,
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
    return {"goods": row.goods, "syncedAt": row.synced_at, "payload": reviews.public_payload(row.payload)}


def _settings_out(row: WeiboSetting | None) -> dict:
    if row is None:
        return {"interval": "60", "daily": "10", "topics": "", "nextCode": "YYW001",
                "markup": None, "collectionPlan": None, "collectionReport": ""}
    return {
        "interval": row.interval, "daily": row.daily, "topics": row.topics,
        "nextCode": row.next_code, "markup": row.markup,
        "collectionPlan": row.collection_plan, "collectionReport": row.collection_report,
    }


def _revision(db, uid):
    row = get_scoped(db, WeiboStateRevision, user_id=uid, refresh=True)
    return row.revision if row else "00000000-0000-0000-0000-000000000000"


def _check_revision(expected, actual):
    if expected != actual:
        raise Conflict("工作台状态已在其他窗口更新，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)


def load_assets(db: Session, user: CurrentUser, request: schemas.AssetRequest) -> list[dict]:
    keys = [prefix + goods for goods in set(request.goods) for prefix in ("shots:", "productImages:")]
    rows = db.scalars(select(WeiboAsset).where(WeiboAsset.user_id == user.id, WeiboAsset.storage_key.in_(keys))).all()
    _check_revision(request.revision, _revision(db, user.id))
    return [{"storageKey": row.storage_key, "images": row.images} for row in rows]


def _write_settings(db, user, settings, version):
    uid = user.id
    row = get_scoped(db, WeiboSetting, user_id=uid)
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

    return new_rev


def save_settings(db: Session, user: CurrentUser, payload: schemas.SettingsUpdate):
    version = get_scoped(db, WeiboStateRevision, user_id=user.id, lock=True)
    _check_revision(payload.revision, version.revision if version else "00000000-0000-0000-0000-000000000000")
    before = _settings_out(get_scoped(db, WeiboSetting, user_id=user.id))
    revision = _write_settings(db, user, payload.settings, version)
    record_audit(db, actor=user.username, action="WEIBO_STATE_SYNC", entity_type="weibo_workbench_state",
                 entity_id=str(user.id), before={"settings": before}, after={"revision": revision})
    return revision, before["collectionPlan"] != payload.settings.collection_plan


def load_state(db: Session, user: CurrentUser, *, summary: bool = False) -> schemas.StateOut:
    initial = _revision(db, user.id) if summary else None
    rows = _state_rows(db, user.id, summary=summary)
    setting = get_scoped(db, WeiboSetting, user_id=user.id)
    revision = _revision(db, user.id)
    if summary:
        _check_revision(initial, revision)
    return schemas.StateOut(revision=revision,
                            settings=_settings_out(setting), **rows)


def save_state(db: Session, user: CurrentUser, state: schemas.StateIn) -> schemas.StateOut:
    # 乐观锁：首次 revision 为 None 时允许初始化；已有版本必须精确匹配。
    version = get_scoped(db, WeiboStateRevision, user_id=user.id, lock=True)
    current_rev = version.revision if version else None
    if state.revision != current_rev and not (current_rev is None and state.revision == "00000000-0000-0000-0000-000000000000"):
        raise Conflict("工作台状态已在其他窗口更新，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)

    existing = _state_rows(db, user.id)
    retained = reviews.retained(db, user.id, state, existing)
    before = {key: len(value) for key, value in existing.items()}
    del existing
    before["settings"] = _settings_out(get_scoped(db, WeiboSetting, user_id=user.id))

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
        payload = reviews.public_payload(item.payload)
        if item.goods in retained:
            payload[reviews.KEY] = retained[item.goods]
        db.add(WeiboCapture(goods=item.goods, user_id=uid, synced_at=item.synced_at,
                            payload=payload, created_by=user.username, updated_by=user.username))
    for item in state.assets:
        db.add(WeiboAsset(storage_key=item.storage_key, user_id=uid, images=item.images,
                          created_by=user.username, updated_by=user.username))

    settings = state.settings
    new_rev = _write_settings(db, user, settings, version)
    record_audit(db, actor=user.username, action="WEIBO_STATE_SYNC", entity_type="weibo_workbench_state",
                 entity_id=str(uid), before=before,
                 after={"jobs": len(state.jobs), "archives": len(state.archives),
                        "captures": len(state.captures), "assets": len(state.assets), "revision": new_rev})
    return load_state(db, user)


def import_chrome_page(db: Session, user: CurrentUser, page: schemas.ChromePage) -> dict:
    """共享价格与个人截图在同一事务写入，不改计划或队列。"""
    uid = user.id
    db.execute(insert(WeiboStateRevision).values(user_id=uid, revision="00000000-0000-0000-0000-000000000000")
               .on_conflict_do_nothing(index_elements=[WeiboStateRevision.team_id, WeiboStateRevision.user_id]))
    version = get_scoped(db, WeiboStateRevision, user_id=uid, lock=True, refresh=True)
    if version.revision != page.revision:
        raise Conflict("采集期间工作台已更新，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    goods = sorted(item.goods for item in page.items)
    if page.retry:
        allowed = reviews.group_goods(db, uid, page.retry)
        protected = any(db.scalar(select(model.goods).where(
            model.user_id == uid, model.goods.in_(goods)).limit(1)) for model in (WeiboJob, WeiboProductArchive))
        if protected or not allowed.issuperset(goods):
            raise Conflict("商品已入队、归档或不在异常分组中", code=ErrorCode.VERSION_CONFLICT)
    db.execute(insert(WeiboProduct).values([
        {"goods": key, "created_by": user.username, "updated_by": user.username} for key in goods
    ]).on_conflict_do_nothing(index_elements=[WeiboProduct.team_id, WeiboProduct.goods]))
    shared = {row.goods: row for row in db.scalars(select(WeiboProduct).where(WeiboProduct.goods.in_(goods))
              .order_by(WeiboProduct.goods).with_for_update().execution_options(populate_existing=True))}
    personal = {row.goods: row for row in db.scalars(select(WeiboCapture).where(
        WeiboCapture.user_id == uid, WeiboCapture.goods.in_(goods)).with_for_update())}
    assets = {asset.storage_key: asset for asset in db.scalars(select(WeiboAsset).where(
        WeiboAsset.user_id == uid, WeiboAsset.storage_key.in_(["shots:" + key for key in goods])).with_for_update())}
    now = time_ns() // 1_000_000
    for item in page.items:
        row = shared[item.goods]
        old = personal.get(item.goods)
        if page.retry and (old is None or reviews.KEY in old.payload):
            raise Conflict("商品已移除或已有审核，未替换原资料", code=ErrorCode.VERSION_CONFLICT)
        source = row.capture or {}
        if page.retry and any(camp and camp != item.camp for camp in (source.get("camp"), old.payload.get("camp"))):
            raise Conflict("无法确认商品营地 ID，保留原资料", code=ErrorCode.VERSION_CONFLICT)
        if max(source.get("syncedAt", 0), old.synced_at if old else 0) >= now:
            raise Conflict("商品已有更新，请稍后重新采集", code=ErrorCode.VERSION_CONFLICT)
        if item.camp and any(camp and camp != item.camp for camp in
                             (source.get("camp"), (old.payload if old else {}).get("camp"))):
            raise Conflict("商品营地 ID 已变化，请核对来源", code=ErrorCode.VERSION_CONFLICT)
        values = {**source, "game": item.game or source.get("game") or "王者荣耀", "shelfStatus": "在售", "cost": item.cost,
                  "syncedAt": now, "capturedAt": source.get("capturedAt") or now}
        values.pop("syncIssue", None)
        for key in ("original", "display"):
            if getattr(row, key) is not None:
                values[key] = str(getattr(row, key))
        metadata = item.model_dump(by_alias=True, exclude_none=True,
                                   include={"game", "listed_at", "camp", "original", "display"})
        values.update(metadata)
        if item.images:
            values["capturedAt"] = now
        capture = schemas.Capture.model_validate(values)
        _merge(db, row, schemas.ProductItem(goods=item.goods, capture=capture), user)
        if old is None:
            old = WeiboCapture(user_id=uid, goods=item.goods, created_by=user.username)
            db.add(old)
        previous_payload = old.payload or {}
        old.synced_at = now
        old.updated_by = user.username
        old.payload = {**(old.payload or {}), "game": "王者荣耀", "shelfStatus": "在售",
                       "warehouse": True, "discounted": True, "cost": item.cost,
                       "capturedAt": (old.payload or {}).get("capturedAt") or now}
        old.payload.update(metadata)
        old.payload.pop("syncIssue", None)
        changed_images = False
        if item.images:
            key = "shots:" + item.goods
            asset = assets.get(key)
            changed_images = asset is None or asset.images != item.images
            if asset is None:
                asset = WeiboAsset(user_id=uid, storage_key=key, created_by=user.username)
                db.add(asset)
            asset.images = item.images
            asset.updated_by = user.username
            old.payload.update({"title": item.title, "facts": f"{item.game} {item.title}",
                                "count": len(item.images), "total": len(item.images) + item.filtered,
                                "filtered": item.filtered, "capturedAt": now, "error": ""})
        if changed_images or reviews.source(previous_payload) != reviews.source(old.payload):
            old.payload.pop(reviews.KEY, None)
    version.revision = str(uuid4())
    record_audit(db, actor=user.username, action="WEIBO_CHROME_CAPTURE", entity_type="weibo_workbench_state",
                 entity_id=str(uid), after={"count": len(goods), "revision": version.revision,
                        "images": sum(len(item.images) for item in page.items)})
    return {"count": len(goods), "revision": version.revision}
