"""已审核商品入队。仅载入所需截图，拼图结束后重新锁定核对并一次追加。"""
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.team_scope import bind_team
from app.workbench.weibo_publisher.scoped_store import get_scoped
from app.core.errors import Conflict, ErrorCode, Validation
from app.core.money import to_money
from app.domain.weibo import (
    WeiboAsset, WeiboCapture, WeiboJob, WeiboProduct, WeiboProductArchive, WeiboSetting, WeiboStateRevision,
)
from app.shared.audit import record_audit
from app.workbench.weibo_publisher import reviews, schemas, service


def _approved(db, uid, batch):
    revision = get_scoped(db, WeiboStateRevision, user_id=uid, lock=True, refresh=True)
    if not revision or revision.revision != batch.revision:
        raise Conflict("工作台已更新，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    refs = {item.goods: item.version for item in batch.items}
    rows = db.scalars(select(WeiboCapture).where(
        WeiboCapture.user_id == uid, WeiboCapture.goods.in_(refs)).order_by(WeiboCapture.goods)).all()
    shared = {p.goods: p for p in db.scalars(select(WeiboProduct).where(
        WeiboProduct.goods.in_(refs)).order_by(WeiboProduct.goods).with_for_update(read=True))}
    if len(rows) != len(refs):
        raise Validation("采集记录已变化，请重新审核")
    for row in rows:
        data = row.payload
        review = data.get(reviews.KEY, {})
        product = shared.get(row.goods)
        capture = (product.capture or {}) if product else {}
        if review.get("version") != refs[row.goods] or review.get("decision") != "已通过":
            raise Validation("审核结果已变更，请刷新并重新确认")
        if (data.get("shelfStatus") != "在售" or data.get("error") or data.get("syncIssue")
                or capture.get("shelfStatus") != "在售" or capture.get("syncIssue")
                or not data.get("cost") or product.cost != to_money(data["cost"])
                or (capture.get("camp") and capture["camp"] != data.get("camp"))):
            raise Validation("共享货源状态或提货价已变更，请重新采集并审核")
    return revision, rows


def prepare(bind, user, payload):
    batch = schemas.ApprovedBatch.model_validate(payload)
    uid = user.id
    with Session(bind) as db:
        bind_team(db, user.active_team_id, actor=user)
        _, rows = _approved(db, uid, batch)
        keys = [prefix + row.goods for row in rows for prefix in ("shots:", "productImages:")]
        assets = dict(db.execute(select(WeiboAsset.storage_key, WeiboAsset.images).where(
            WeiboAsset.user_id == uid, WeiboAsset.storage_key.in_(keys))).all())
        selected = []
        for row in rows:
            draft = row.payload[reviews.KEY]
            images = assets.get("shots:" + row.goods) or assets.get("productImages:" + row.goods, [])
            if not draft["selected"] or max(draft["selected"]) >= len(images):
                raise Validation("审核配图已变化")
            selected.append({"draft": draft, "images": [images[i] for i in draft["selected"]]})
        jobs = db.scalars(select(WeiboJob).where(WeiboJob.user_id == uid)).all()
        archives = db.scalars(select(WeiboProductArchive).where(WeiboProductArchive.user_id == uid))
        return {"revision": batch.revision, "settings": service._settings_out(get_scoped(db, WeiboSetting, user_id=uid)),
                "jobs": [service._job_out(j) for j in jobs], "archives": [service._archive_out(a) for a in archives],
                "captures": [service._capture_out(row) for row in rows], "approved": selected}


def append(bind, user, payload, result):
    batch = schemas.ApprovedBatch.model_validate(payload)
    uid = user.id
    with Session(bind) as db, db.begin():
        bind_team(db, user.active_team_id, actor=user)
        revision, rows = _approved(db, uid, batch)
        existing = db.scalars(select(WeiboJob).where(WeiboJob.user_id == uid)).all()
        seen = {job.goods for job in existing}
        drafts = {row.goods: row.payload[reviews.KEY] for row in rows if row.goods not in seen}
        jobs = [schemas.JobIn.model_validate(job) for job in result["jobs"]]
        assets = {a["storageKey"]: a["images"] for a in result["assets"]}
        urls = {url.replace("www.weibo.com", "weibo.com").rstrip("/").lower() for url in batch.topics.split()}
        expected = {(goods, url) for goods in drafts for url in urls}
        if len(jobs) != len(expected) or len(jobs) + len(existing) > 2000 or len(assets) + len({j.batch for j in existing}) > 500:
            raise Validation("队列数量异常或超过容量，请检查发布队列")
        for job in jobs:
            pair = (job.goods, job.payload.get("url"))
            if pair not in expected:
                raise Validation("入队商品或超话不匹配")
            expected.remove(pair)
            draft = drafts[job.goods]
            if (job.code != draft["code"] or job.payload.get("copy") != draft["text"]
                    or job.price != draft["price"] or len(assets.get(job.batch, [])) != 1):
                raise Validation("入队图文与已保存的审核结果不符")
            db.add(WeiboJob(user_id=uid, id=job.id, goods=job.goods, batch=job.batch, code=job.code,
                            price=to_money(job.price), status="ready", created_by=user.username, updated_by=user.username,
                            payload={**job.payload, "sync": False, "requiresSharedCheck": True}))
        if jobs:
            for key, images in assets.items():
                db.add(WeiboAsset(user_id=uid, storage_key=key, images=images,
                                  created_by=user.username, updated_by=user.username))
            setting = get_scoped(db, WeiboSetting, user_id=uid)
            if setting:
                setting.next_code = result["next"]
                setting.updated_by = user.username
            revision.revision = str(uuid4())
            record_audit(db, actor=user.username, action="WEIBO_REVIEW_ENQUEUE", entity_type="weibo_workbench_state",
                         entity_id=str(uid), after={"goods": len(drafts), "jobs": len(jobs)})
        return {"added": len(jobs), "message": f"已入队 {len(drafts)} 件，共 {len(jobs)} 条，跳过已有商品 {len(rows)-len(drafts)} 件。未发布。"}
