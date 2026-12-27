"""作图执行端共享的领取、检查点和结果发布事务。"""
from datetime import timedelta
from hashlib import sha256
from secrets import compare_digest, token_urlsafe

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.team_scope import active_team_filter, bind_team
from app.core.errors import Conflict, PermissionDenied, Validation
from app.core.time import now_second
from app.domain.artwork import ArtworkCall, ArtworkConfig, ArtworkJob
from app.shared.audit import record_audit
from app.shared.ai.ai_training import training_hint
from app.shared.games.game_terms import term_hint
from app.shared.games.game_knowledge import active_skin_values
from app.workbench.artwork.description_training import apply_training
from app.workbench.artwork.description import account_description, profile_facts
from app.workbench.artwork.assets import save_asset
from app.workbench.artwork.listing.listing_images import image_listing
from app.workbench.artwork.listing.listing_sections import with_details
from app.workbench.artwork.catalog import catalog_index
from app.workbench.artwork.listing.listing_text import format_listing, listing_parts
from app.workbench.artwork.execution.usage import metrics


def digest(value: str) -> str:
    return sha256(value.encode()).hexdigest()


def claim(db: Session, device_id: int | None):
    query = select(ArtworkJob, ArtworkConfig).join(ArtworkConfig).where(
        active_team_filter(ArtworkJob.team_id),
        ArtworkConfig.device_id == device_id, ArtworkConfig.team_id.is_not_distinct_from(ArtworkJob.team_id))
    now = now_second()
    for expired, _ in db.execute(query.where(
        ArtworkJob.status == "RUNNING", ArtworkJob.lease_until < now
    ).with_for_update(of=ArtworkJob, skip_locked=True)):
        calls = db.scalar(select(ArtworkCall.id).where(
            ArtworkCall.job_id == expired.id, ArtworkCall.attempt == expired.attempt))
        expired.status = "FAILED" if calls else "QUEUED"
        expired.error = "执行连接中断，请核对外部调用" if calls else ""
        expired.recovery = "RECONCILE" if calls else ""
        expired.revision += 1
        if not calls:
            expired.lease_hash = None
    row = db.execute(query.where(ArtworkJob.status.in_(["QUEUED", "WAITING_DEVICE"])).order_by(
        (ArtworkJob.kind == "TEST").desc(), ArtworkJob.id).limit(1).with_for_update(
        of=ArtworkJob, skip_locked=True)).first()
    if not row:
        return None
    job, config = row
    db.flush()
    bind_team(db, job.team_id)
    token = token_urlsafe(32)
    job.status = "RUNNING"
    job.attempt += 1
    job.revision += 1
    job.lease_hash = digest(token)
    job.lease_until = now + timedelta(minutes=5)
    job.step = "领取素材"
    record_audit(db, action="ARTWORK_CLAIM", entity_type="artwork_job", entity_id=job.id,
                 actor=f"device:{device_id}" if device_id else "cloud", after={"attempt": job.attempt})
    reference = ""
    if job.kind in ("GENERATE", "DESCRIBE"):
        feature = "artwork" if job.kind == "GENERATE" else "description"
        reference = term_hint(db, job.instructions, job.game_id) + training_hint(
            db, feature, job.instructions, job.game_id)
    return {"reference": reference, "id": job.id, "attempt": job.attempt, "lease": token, "kind": job.kind,
            "inputs": job.inputs, "instructions": job.instructions, "config_id": config.id,
            "config": {"endpoint": config.endpoint, "model": config.model, "image_model": config.image_model}}


def lease(db: Session, device_id: int | None, job_id: int, token: str):
    job = db.get(ArtworkJob, job_id, with_for_update=True)
    if not job or not job.config_id or db.get(ArtworkConfig, job.config_id).device_id != device_id:
        raise PermissionDenied("无权访问任务")
    if job.status != "RUNNING" or not compare_digest(job.lease_hash or "", digest(token)) or job.lease_until < now_second():
        raise Conflict("任务领取已失效")
    job.lease_until = now_second() + timedelta(minutes=5)
    return job


def references(db, job, count):
    samples = db.scalars(select(ArtworkJob).where(
        ArtworkJob.kind == "LEARN", ArtworkJob.game_id == job.game_id, ArtworkJob.status == "SUCCEEDED",
        ArtworkJob.result["enabled"].as_boolean().is_not(False),
    ).order_by(ArtworkJob.id.desc()).limit(100))
    styles = [{"id": s.id, "style": s.result["style"]} for s in samples if s.result.get("style")]
    styles.sort(key=lambda s: abs(s["style"]["featured"] - min(3, max(1, count))))
    values = active_skin_values(db, job.game_id)
    skins, _ = catalog_index(db, job.game_id)
    return {"samples": styles[:1], "skins": skins, "values": {v.name: {"priority": v.priority, "id": v.id, "quality": v.quality} for v in values}}


def report(db, job, key, stage, model, status, usage):
    call = db.scalar(select(ArtworkCall).where(ArtworkCall.key == key))
    if call and (call.job_id != job.id or call.attempt != job.attempt):
        raise Conflict("调用记录不匹配")
    if not call:
        if status != "PENDING":
            raise Validation("缺少调用起始记录")
        call = ArtworkCall(job_id=job.id, attempt=job.attempt, key=key, model=model, stage=stage, status=status)
        db.add(call)
    elif call.status != "PENDING":
        if call.status != status:
            raise Conflict("调用状态已更新")
        return
    call.status = status
    call.usage = metrics(usage)
    job.step = {"TEST": "测试连接", "LEARN": "学习样图", "RECOGNIZE": "识别皮肤", "BACKGROUND": "生成背景",
                "LISTING": "整理文字", "REVIEW": "复核成品"}.get(stage, "处理中")


def finish(db, job, result, output, error=""):
    pending = db.scalar(select(ArtworkCall.id).where(
        ArtworkCall.job_id == job.id, ArtworkCall.attempt == job.attempt, ArtworkCall.status.in_(["PENDING", "UNKNOWN"])))
    if not isinstance(result.get("summary", ""), str):
        raise Validation("摘要格式错误")
    for field in ("techniques", "warnings"):
        if not isinstance(result.get(field, []), list) or not all(isinstance(s, str) for s in result.get(field, [])):
            raise Validation("分析结果格式错误")
    if not isinstance(result.get("references", []), list) or not all(type(i) is int for i in result.get("references", [])):
        raise Validation("案例引用格式错误")
    if error or pending:
        job.status = "FAILED"
        job.error = error or "请核对模型调用"
        job.recovery = "RECONCILE" if pending else "RETRY"
    elif job.kind == "DESCRIBE" and not job.inputs:
        _, groups = catalog_index(db, job.game_id)
        parts = listing_parts(job.instructions)
        tags = result.get("tags")
        valid = isinstance(tags, list) and len(tags) == len(parts) and all(
            tag in ("基本", "配置", "英雄", "装扮", "其他") for tag in tags)
        details = job.result.get("listing_details", {})
        prefix = details["server"] + "\n" if details.get("server") else ""
        text = with_details(prefix + format_listing(parts, tags if valid else None, catalog=groups), details)
        if len(text) > 2000:
            valid = False
            text = with_details(prefix + format_listing(parts, catalog=groups), details)
        job.result = {"listing_details": details, "description": text, "summary": "已按原文整理" if valid else "分类不完整，已按本地规则整理"}
        job.status = "SUCCEEDED"
    elif job.kind == "DESCRIBE" and result.get("listing_pages"):
        listing = image_listing(result["listing_pages"], len(job.inputs), catalog=catalog_index(db, job.game_id)[1])
        if output:
            raise Validation("描述任务不能上传成品图")
        job.result = listing or {"needs_input": True, "warnings": ["清单文字或来源不清，请补充清晰完整的截图"]}
        job.status = "NEEDS_INPUT" if job.result.get("needs_input") else "SUCCEEDED"
    elif job.kind in ("GENERATE", "DESCRIBE") and result.get("needs_input"):
        job.status = "NEEDS_INPUT"
        job.result = result
    else:
        if job.kind in ("GENERATE", "DESCRIBE"):
            evidence = result.get("evidence")
            if not isinstance(evidence, list) or (job.kind == "GENERATE" and (not output or not evidence)):
                raise Validation("缺少成品或原图依据")
            for entry in evidence:
                if not isinstance(entry, dict) or type(entry.get("index")) is not int or not 0 <= entry["index"] < len(job.inputs):
                    raise Validation("无效的原图引用")
            profile = result.get("profile") or {}
            if profile and (not isinstance(profile, dict) or profile_facts({**profile, "clear": True}, len(job.inputs)) != profile):
                raise Validation("账号资料缺少有效的截图依据")
            result["description"] = account_description(profile, evidence)
            if job.kind == "DESCRIBE" and (output or not result["description"]):
                raise Validation("描述任务需要有效的账号资料且不能上传成品图")
        if job.kind == "GENERATE":
            asset = save_asset(db, output, "OUTPUT", job.actor_id, job.created_by)
            asset.shared = True
            job.output_id = asset.id
        if job.kind == "LEARN":
            from app.workbench.artwork.rendering.composer import layout_parameters
            if not result.get("techniques") or not isinstance(result.get("style"), dict):
                raise Validation("缺少学习结果")
            result["style"] = layout_parameters(result["style"])
            result["enabled"] = True
            result["review"] = "approved"
        job.result = result
        job.status = "SUCCEEDED"
    if job.status == "SUCCEEDED" and job.kind in ("GENERATE", "DESCRIBE"):
        apply_training(db, job)
    job.revision += 1
    job.lease_until = None
    job.step = ""
    record_audit(db, action="ARTWORK_RESULT", entity_type="artwork_job", entity_id=job.id,
                 actor="artwork-executor", after={"attempt": job.attempt, "status": job.status})
    return {"id": job.id, "status": job.status}
