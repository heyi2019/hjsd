"""按功能锁定专项训练库，业务数据和审计由请求边界统一提交。"""
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.foundation import GameTypeOption
from app.domain.options import OptionSet
from app.settings.ai_training.schemas import (
    CreateSample, EvaluateSample, ReviewSample, SampleImport, SampleOut, UpdateSample,
)
from app.shared.ai.ai_training import Feature
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import AI_TRAINING_CODES
from app.shared.idempotency import complete_idempotency, reserve_idempotency
from app.shared.options.option_store import ensure_locked, lock_existing

_LABELS = {"finder": "找号", "artwork": "作图", "description": "描述", "acquisition": "获客"}


def _check_game(db: Session, game_id: int | None) -> None:
    if game_id is not None and not db.scalar(select(GameTypeOption.is_active).where(GameTypeOption.id == game_id)):
        raise Validation("请选择已启用的游戏")


def _snapshot(item: dict) -> dict:
    # 仅记录变更元数据，不将会话和其他训练内容复制到通用审计。
    return {key: item[key] for key in ("version", "status", "feedback", "game_id", "accurate")}


def _prepare_sample(db: Session, row: OptionSet, content: dict, actor: str, previous: dict | None = None) -> SampleOut:
    result = SampleOut.model_validate({
        **content,
        "version": previous["version"] + 1 if previous else 1,
        "updated_by": actor,
        "updated_at": now_second().isoformat(),
    })
    saved = result.model_dump()
    record_audit(db, action="OPTION_SET_UPDATE", entity_type="ai_training_sample",
                 entity_id=result.id, actor=actor, before=_snapshot(previous) if previous else None,
                 after={"code": row.code, **_snapshot(saved)}, flush=False)
    return result


def _save(db: Session, row: OptionSet, content: dict, actor: str, previous: dict | None = None) -> SampleOut:
    result = _prepare_sample(db, row, content, actor, previous)
    row.options = [result.model_dump(), *(item for item in row.options or [] if item["id"] != result.id)]
    row.updated_by = actor
    db.flush()
    return result


def create(db: Session, feature: Feature, payload: CreateSample, user: CurrentUser) -> SampleOut:
    record, cached = reserve_idempotency(
        db, user_id=user.id, scope=f"ai-training.{feature}", key=payload.request_id, payload=payload,
    )
    if cached is not None:
        return SampleOut.model_validate(cached)
    _check_game(db, payload.game_id)
    row = ensure_locked(db, AI_TRAINING_CODES[feature], f"AI {_LABELS[feature]}专项训练", user.username)
    result = _save(db, row, {
        **payload.model_dump(exclude={"request_id"}),
        "id": uuid4().hex, "status": "approved", "accurate": None,
    }, user.username)
    complete_idempotency(record, result)
    db.flush()
    return result


def change(db: Session, feature: Feature, sample_id: str,
           payload: UpdateSample | ReviewSample | EvaluateSample, actor: str) -> SampleOut:
    row = lock_existing(db, AI_TRAINING_CODES[feature])
    if row is None:
        raise NotFound("训练样本不存在")
    old = next((item for item in row.options or [] if item["id"] == sample_id), None)
    if not old:
        raise NotFound("训练样本不存在")
    if old["version"] != payload.version:
        raise Conflict("样本已被修改，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    updated = {**old, **payload.model_dump()}
    if isinstance(payload, UpdateSample):
        _check_game(db, payload.game_id)
        updated.update(status="approved", accurate=None)
    elif isinstance(payload, ReviewSample) and payload.status == "approved":
        _check_game(db, old["game_id"])
    return _save(db, row, updated, actor, old)


def statistics(items: list[dict]) -> dict:
    """评测以人工判定原结果为准。反馈只统计采纳和纠正，撤回影响引用资格，保留历史反馈。"""
    adopted = sum(item["feedback"] == "adopt" for item in items)
    corrected = sum(item["feedback"] == "correct" for item in items)
    evaluated = sum(item["accurate"] is not None for item in items)
    accurate = sum(item["accurate"] is True for item in items)
    feedback = adopted + corrected
    return {
        "total": len(items),
        **{state: sum(item["status"] == state for item in items) for state in ("pending", "approved", "withdrawn")},
        "adopted": adopted, "corrected": corrected, "evaluated": evaluated, "accurate": accurate,
        "accuracy": round(100 * accurate / evaluated, 2) if evaluated else None,
        "adoption_rate": round(100 * adopted / feedback, 2) if feedback else None,
        "correction_rate": round(100 * corrected / feedback, 2) if feedback else None,
    }


def import_samples(db: Session, feature: Feature, payload: SampleImport, actor: str) -> dict:
    """同一游戏和输入输出只录一次，重复导入不会恢复已撤回的样本。"""
    with db.begin_nested():
        row = ensure_locked(db, AI_TRAINING_CODES[feature], f"AI {_LABELS[feature]}专项训练", actor)
        fields = ("game_id", "input", "output", "correction")
        seen = {tuple(item[k] for k in fields) for item in row.options or []}
        names = {item.game for item in payload.items if item.game is not None}
        games = {name: (game_id, active) for name, game_id, active in db.execute(
            select(GameTypeOption.name, GameTypeOption.id, GameTypeOption.is_active)
            .where(GameTypeOption.name.in_(names))
        )} if names else {}
        additions = []
        for number, item in enumerate(payload.items, 1):
            if item.feature != feature:
                raise Validation(f"第 {number} 条样本不属于当前专项")
            if item.game is not None and item.game not in games:
                raise Validation(f"第 {number} 条样本的游戏不存在")
            content = item.model_dump(exclude={"feature", "game"})
            content["game_id"], active = games[item.game] if item.game is not None else (None, True)
            key = tuple(content[k] for k in fields)
            if key in seen:
                continue
            if not active:
                raise Validation("请选择已启用的游戏")
            result = _prepare_sample(db, row, {**content, "id": uuid4().hex}, actor)
            additions.append(result.model_dump())
            seen.add(key)
        if additions:
            # 与逐条插入头部的展示顺序一致，保存点结束时统一写入样本和审计。
            row.options = [*reversed(additions), *(row.options or [])]
            row.updated_by = actor
        return {"created": len(additions), "skipped": len(payload.items) - len(additions)}
