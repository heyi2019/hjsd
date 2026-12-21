"""账号私有的审核草稿。工作台整份替换时仅保留来源和图片均未变化的草稿。"""
import re
from uuid import uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app.workbench.weibo_publisher.scoped_store import get_scoped

from app.core.errors import Conflict, ErrorCode, Validation
from app.core.security import CurrentUser
from app.domain.weibo import WeiboAsset, WeiboCapture, WeiboCommand, WeiboStateRevision
from app.shared.audit import record_audit
from app.workbench.weibo_publisher import schemas

KEY = "_erpReview"


def group_goods(db: Session, uid: int, request: schemas.ReviewSource) -> set[str]:
    groups = db.scalar(select(WeiboCommand.result["reviewGroups"]).where(
        WeiboCommand.id == request.task, WeiboCommand.user_id == uid,
        WeiboCommand.action.in_(("collect", "recheck")), WeiboCommand.status == "SUCCEEDED"))
    goods = next((g["goods"] for g in groups or [] if g["label"] == request.label), [])
    if not goods:
        raise Validation("未找到该任务的异常商品，请刷新后重试")
    return set(goods)


def public_payload(payload: dict) -> dict:
    return {key: value for key, value in payload.items() if key != KEY}


def source(payload: dict) -> dict:
    # 采集时间变化本身不影响用户已经核对过的图文。
    return {k: v for k, v in payload.items() if k not in (KEY, "syncedAt", "capturedAt")}


def retained(db: Session, uid: int, state: schemas.StateIn, existing: dict) -> dict:
    drafts = dict(db.execute(select(WeiboCapture.goods, WeiboCapture.payload[KEY]).where(
        WeiboCapture.user_id == uid, WeiboCapture.payload[KEY].is_not(None))).all())
    if not drafts:
        return {}
    old = {row["goods"]: row for row in existing["captures"]}
    before = {row["storageKey"]: row["images"] for row in existing["assets"]}
    after = {row.storage_key: row.images for row in state.assets}

    def images(data, goods):
        return data.get("shots:" + goods) or data.get("productImages:" + goods)

    return {row.goods: drafts[row.goods] for row in state.captures if row.goods in drafts
            and source(old[row.goods]["payload"]) == source(row.payload)
            and images(before, row.goods) == images(after, row.goods)}


def load(db: Session, user: CurrentUser) -> dict:
    version = get_scoped(db, WeiboStateRevision, user_id=user.id, lock={"read": True})
    rows = db.scalars(select(WeiboCapture.payload[KEY]).where(
        WeiboCapture.user_id == user.id, WeiboCapture.payload[KEY].is_not(None)))
    return {"revision": version.revision if version else "00000000-0000-0000-0000-000000000000",
            "items": list(rows)}


def save(db: Session, user: CurrentUser, batch: schemas.ReviewBatch) -> dict:
    version = get_scoped(db, WeiboStateRevision, user_id=user.id, lock=True, refresh=True)
    if not version or version.revision != batch.revision:
        raise Conflict("采集数据已更新，请刷新后重新审核", code=ErrorCode.VERSION_CONFLICT)
    goods = [item.goods for item in batch.items]
    rows = {row.goods: row for row in db.scalars(select(WeiboCapture).where(
        WeiboCapture.user_id == user.id, WeiboCapture.goods.in_(goods)).with_for_update())}
    keys = [prefix + key for key in goods for prefix in ("shots:", "productImages:")]
    counts = dict(db.execute(select(WeiboAsset.storage_key, func.jsonb_array_length(WeiboAsset.images)).where(
        WeiboAsset.user_id == user.id, WeiboAsset.storage_key.in_(keys))).all())
    for item in batch.items:
        row = rows.get(item.goods)
        if row is None or row.payload.get(KEY, {}).get("version") != item.version:
            raise Conflict("审核草稿已在其他窗口更新，请刷新后核对", code=ErrorCode.VERSION_CONFLICT)
        size = counts.get("shots:" + item.goods) or counts.get("productImages:" + item.goods, 0)
        if not size or any(index >= size for index in item.selected):
            raise Validation("配图已变化，请刷新后重新选择")
        validate_text(row, item)
    return store(db, user, rows, batch.items, "WEIBO_REVIEW_SAVE")


def validate_text(row, item):
    body = item.text.replace(item.code, "", 1).replace("¥" + item.price, "", 1)
    if item.decision == "已通过" and (
        row.payload.get("error") or row.payload.get("shelfStatus") not in (None, "", "在售")
        or re.findall(r"YYW[0-9]+", item.text, re.I) != [item.code]
        or re.findall(r"[¥￥]\s*[0-9]+(?:\.[0-9]+)?", item.text) != ["¥" + item.price]
        or not body.strip("🔥｜| \r\n\t") or item.goods in re.findall(r"[0-9]+", body)
        or re.search(r"商户|货号|编号|营地", body)
        or (row.payload.get("camp") and str(row.payload["camp"]) in body)
    ):
        raise Validation("请先核对货源状态、编号和售价")


def store(db, user, rows, items, action):
    token = str(uuid4())
    for item in items:
        row = rows[item.goods]
        row.payload = {**row.payload, KEY: {**item.model_dump(), "version": token}}
        row.updated_by = user.username
    record_audit(db, actor=user.username, action=action, entity_type="weibo_workbench_state",
                 entity_id=str(user.id), after={"count": len(items), "version": token})
    return {"version": token}
