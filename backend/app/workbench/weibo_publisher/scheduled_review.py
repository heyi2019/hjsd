"""定时采集完成后，复核本轮图文对应的货源与版本，仅保存新审核草稿。"""
import re

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.shared.team_scope import bind_team
from app.workbench.weibo_publisher.scoped_store import get_scoped
from app.core.errors import Validation
from app.core.money import to_money
from app.domain.weibo import (
    WeiboAsset, WeiboCapture, WeiboJob, WeiboProduct, WeiboProductArchive, WeiboSetting, WeiboStateRevision,
)
from app.workbench.weibo_publisher import reviews, schemas, service


# 只展示固定类别，不把采集页面原文、内部编号或异常详情带进任务说明。
_LABELS = {
    "source": "货源异常或非在售", "price": "价格缺失或变动", "text": "文案缺失或含内部信息",
    "images": "配图不完整或不可用", "changed": "采集数据已更新", "disabled": "自动审核已关闭",
}


def check_missing(db, user, payload):
    """旧采集没有任务分组，按当前账号实际存档核对一件，禁止自动通过。"""
    request = schemas.MissingImages.model_validate(payload)
    uid, goods = user.id, request.missing_goods
    version = get_scoped(db, WeiboStateRevision, user_id=uid, lock=True, refresh=True)
    if not version or version.revision != request.revision:
        raise Validation("采集数据已更新，请刷新后重新检测")
    row = db.scalar(select(WeiboCapture).where(WeiboCapture.user_id == uid, WeiboCapture.goods == goods))
    if not row or reviews.KEY in row.payload or not row.payload.get("warehouse"):
        raise Validation("未找到可补图的未审核号库商品")
    for model in (WeiboJob, WeiboProductArchive):
        if db.scalar(select(model.goods).where(model.user_id == uid, model.goods == goods).limit(1)):
            raise Validation("商品已入队或归档，跳过补图")
    if db.scalar(select(WeiboAsset.storage_key).where(
            WeiboAsset.user_id == uid, WeiboAsset.storage_key.in_(["shots:" + goods, "productImages:" + goods]),
            func.jsonb_array_length(WeiboAsset.images) > 0).limit(1)):
        raise Validation("商品已有配图，请刷新后核对")
    return {"message": "缺少游戏截图 1 件，未更改审核状态",
            "reviewGroups": [{"label": _LABELS["images"], "goods": [goods]}]}


def prepare(db, user, payload):
    """按本人任务的异常分组限定读取范围，不接受客户端指定的商品或图文。"""
    request = schemas.ReviewRecheck.model_validate(payload)
    uid = user.id
    goods = reviews.group_goods(db, uid, request)
    if request.refreshed is not None:
        if not set(request.refreshed).issubset(goods):
            raise Validation("重新采集的商品不属于该任务分组")
        goods = request.refreshed
    version = get_scoped(db, WeiboStateRevision, user_id=uid, lock={"read": True})
    if not version or version.revision != request.revision:
        raise Validation("采集数据已更新，请刷新后重新检测")
    rows = db.scalars(select(WeiboCapture).where(
        WeiboCapture.user_id == uid, WeiboCapture.goods.in_(goods))).all()
    if not rows:
        raise Validation("当前采集列表已无匹配商品")
    linked = {row.goods for row in rows if reviews.KEY in row.payload}
    for model in (WeiboJob, WeiboProductArchive):
        linked.update(db.scalars(select(model.goods).where(model.user_id == uid, model.goods.in_(goods))))
    captures = [service._capture_out(row) for row in rows if row.goods not in linked]
    keys = ["shots:" + row["goods"] for row in captures]
    assets = db.scalars(select(WeiboAsset).where(WeiboAsset.user_id == uid, WeiboAsset.storage_key.in_(keys)))
    return {"revision": request.revision, "settings": service._settings_out(get_scoped(db, WeiboSetting, user_id=uid)),
            "captures": captures, "skipped": len(rows) - len(captures),
            "assets": [{"storageKey": a.storage_key, "images": a.images} for a in assets]}


def _summary(passed, reasons, skipped=0, *, dry_run=False):
    groups = [{"label": label, "goods": reasons[key]} for key, label in _LABELS.items() if reasons[key]]
    pending = sum(len(group["goods"]) for group in groups)
    message = f"自动通过 {passed} 件，待人工核对 {pending} 件"
    if dry_run:
        message = f"检测合格 {passed} 件，待人工核对 {pending} 件，未更改审核状态"
    if skipped:
        message += f"，已有审核或入队记录，跳过 {skipped} 件"
    return message, groups


def _issue(row, product, size, count):
    data = row.payload
    shared = (product.capture or {}) if product else {}
    if (data.get("shelfStatus") != "在售" or shared.get("shelfStatus") != "在售"
            or any(data.get(key) for key in ("error", "syncIssue", "restricted"))
            or shared.get("syncIssue") or (shared.get("camp") and data.get("camp") != shared["camp"])):
        return "source"
    if not (data.get("warehouse") and data.get("discounted") and data.get("cost")
            and product.cost == to_money(data["cost"])):
        return "price"
    if not (size == data.get("count") == count and 0 < size <= 200):
        return "images"
    return None


def _save(db, user, report, *, recheck=None):
    uid = user.id
    version = get_scoped(db, WeiboStateRevision, user_id=uid, lock=True)
    settings = get_scoped(db, WeiboSetting, user_id=uid)
    plan = settings.collection_plan if settings else None
    reasons = {key: [] for key in _LABELS}
    for key in ("source", "price", "text", "images"):
        reasons[key] = [g for g in report.get("reasons", {}).get(key, []) if re.fullmatch(r"[0-9]{1,18}", g)]
    skipped = report.get("skipped", 0)
    candidates = {item["goods"]: item for item in report["items"]}
    if not version or version.revision != report["revision"]:
        reasons["changed"].extend(candidates)
        return _summary(0, reasons, skipped)
    enabled = bool(plan and plan.get("autoApprove") is True)
    dry_run = recheck is not None and not (enabled and recheck["autoApprove"])
    if recheck is None and (not enabled or plan.get("enabled") is not True):
        reasons["disabled"].extend(candidates)
        return _summary(0, reasons, skipped)
    if not candidates:
        return _summary(0, reasons, skipped, dry_run=dry_run)

    # 与手工保存使用相同的账号版本锁。其他窗口已编辑的草稿和已有编号始终优先。
    existing = list(db.scalars(select(WeiboCapture.payload[reviews.KEY]).where(
        WeiboCapture.user_id == uid, WeiboCapture.payload[reviews.KEY].is_not(None))))
    used = {item["code"] for item in existing}
    linked = set()
    for model in (WeiboJob, WeiboProductArchive):
        for goods, code in db.execute(select(model.goods, model.code).where(model.user_id == uid)):
            linked.add(goods)
            used.add(code)
    rows = {row.goods: row for row in db.scalars(select(WeiboCapture).where(
        WeiboCapture.user_id == uid, WeiboCapture.goods.in_(list(candidates))).order_by(WeiboCapture.goods))}
    shared = {p.goods: p for p in db.scalars(select(WeiboProduct).where(
        WeiboProduct.goods.in_(list(rows))).order_by(WeiboProduct.goods).with_for_update(read=True))}
    counts = dict(db.execute(select(WeiboAsset.storage_key, func.jsonb_array_length(WeiboAsset.images)).where(
        WeiboAsset.user_id == uid, WeiboAsset.storage_key.in_(["shots:" + key for key in rows]))).all())

    digits = settings.next_code[3:] if re.fullmatch(r"YYW[0-9]{1,12}", settings.next_code) else "001"
    number = int(digits)
    reasons["changed"].extend(key for key in candidates if key not in rows)
    approved = []
    for goods, row in rows.items():
        item = candidates[goods]
        size = counts.get("shots:" + goods, 0)
        if goods in linked or reviews.KEY in row.payload:
            skipped += 1
            continue
        try:
            if issue := _issue(row, shared.get(goods), size, item["count"]):
                reasons[issue].append(goods)
                continue
            while (code := "YYW" + str(number).zfill(len(digits))) in used:
                number += 1
            price = item["price"]
            draft = schemas.ReviewDraft(
                goods=goods, code=code, price=price, selected=list(range(size)), decision="已通过",
                text=f"🔥 ¥{price} ｜ {code}\n{item['facts']}\n\n详情请私信",
                current=not approved and not any(entry.get("current") for entry in existing),
            )
            reviews.validate_text(row, draft)
        except (ValidationError, Validation):
            reasons["text"].append(goods)
            continue
        approved.append(draft)
        used.add(code)
    if dry_run:
        return _summary(len(approved), reasons, skipped, dry_run=True)
    if approved:
        reviews.store(db, user, rows, approved, "WEIBO_RECHECK" if recheck else "WEIBO_SCHEDULED_REVIEW")
    return _summary(len(approved), reasons, skipped)


def complete(bind, user, report, *, recheck=None):
    with Session(bind) as db, db.begin():
        bind_team(db, user.active_team_id, actor=user)
        return _save(db, user, report, recheck=recheck)
