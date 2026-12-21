"""王者荣耀合成话术的一次性发布。只由部署脚本调用，不在服务启动时写库。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re

from sqlalchemy import select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.core.database import get_session_factory
from app.core.settings import get_settings
from app.domain.foundation import AuditLog, GameTypeOption
from app.settings.ai_training import samples as feedback
from app.settings.ai_training.schemas import SampleImport as FeedbackImport
from app.shared.ai.ai_training import load_training
from app.shared.audit import record_audit
from app.workbench.ai_finder import samples

GAME = "王者荣耀"
ACTOR = "release"
ENTITY = "ai_finder_training_release"
BATCH = "honor_of_kings_20261215"
SHA256 = "8b7592801f51c3945af1c317087500205525a547afef554c77b5e6011c5ecc22"


def read_batch() -> tuple[samples.SampleImport, FeedbackImport]:
    raw = Path(__file__).with_name("honor_of_kings_training.jsonl").read_bytes()
    if hashlib.sha256(raw).hexdigest() != SHA256:
        raise RuntimeError("王者荣耀训练文件校验失败")
    rows = [json.loads(line) for line in raw.splitlines()]
    training = samples.SampleImport(items=[
        samples.SampleIn(requirement=row["requirement"], expected=row["expected"], purpose="train")
        for row in rows
    ])
    corrections = FeedbackImport.model_validate({"items": [
        dict(feature="finder", game=GAME, feedback="correct", input=row["requirement"],
             status="approved", **row["feedback"]) for row in rows if "feedback" in row
    ]})
    if (len(rows) != 1000 or len(corrections.items) != 83
            or len({samples._duplicate_key(item.requirement) for item in training.items}) != 1000
            or any(item.expected.game != GAME for item in training.items)):
        raise RuntimeError("王者荣耀训练数量、唯一性或游戏不符")
    return training, corrections


def _plan(db: Session, game_id: int, training: samples.SampleImport, corrections: FeedbackImport) -> dict:
    wanted = {samples._duplicate_key(item.requirement): item for item in training.items}
    existing = samples.load(db)
    missing = set(wanted)
    for row in existing:
        key = samples._duplicate_key(row["requirement"])
        item = wanted.get(key)
        if item is None:
            continue
        if (row["purpose"] != "train" or row["status"] != "approved"
                or row["expected"] != item.expected.model_dump() or row["requirement"] != item.requirement):
            raise RuntimeError("王者荣耀话术与目标库原话、分组、状态或答案冲突")
        missing.discard(key)
    if len(existing) + len(missing) > samples.MAX_SAMPLES:
        raise RuntimeError("找号话术合并后超出容量")
    fixes = {item.input: item for item in corrections.items}
    matched = set()
    for row in load_training(db, "finder"):
        if row["game_id"] != game_id or row["input"] not in fixes:
            continue
        fix = fixes[row["input"]]
        if (row["status"] != "approved" or row["feedback"] != "correct"
                or row["output"] != fix.output or row["correction"] != fix.correction):
            raise RuntimeError("王者荣耀纠错与目标库反馈或状态冲突")
        matched.add(row["input"])
    return {"training": len(missing), "corrections": len(fixes) - len(matched)}


def run(db: Session, *, apply: bool) -> dict:
    training, corrections = read_batch()
    with db.begin_nested():
        if apply:
            db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:batch))"), {"batch": BATCH})
        # 迁移前的 0019 没有 team_id，只读取验签所需字段，空摘要仍须拒绝。
        receipt = db.execute(select(AuditLog.after_json).where(
            AuditLog.entity_type == ENTITY, AuditLog.entity_id == BATCH,
        )).first()
        if receipt:
            if (receipt.after_json or {}).get("sha256") != SHA256:
                raise RuntimeError("训练批次与已发布摘要不符")
            return {"already_applied": True}
        query = select(GameTypeOption.id).where(GameTypeOption.name == GAME, GameTypeOption.is_active.is_(True))
        game_id = db.scalar(query.with_for_update(read=True) if apply else query)
        if game_id is None:
            raise RuntimeError("目标库未启用王者荣耀")
        plan = _plan(db, game_id, training, corrections)
        if apply:
            added = samples.import_samples(db, training, ACTOR)
            fixed = feedback.import_samples(db, "finder", corrections, ACTOR)
            db.flush()
            if (plan != {"training": added["created"], "corrections": fixed["created"]}
                    or any(_plan(db, game_id, training, corrections).values())):
                raise RuntimeError("王者荣耀训练入库复核失败")
            record_audit(db, action="OPTION_SET_UPDATE", entity_type=ENTITY, entity_id=BATCH, actor=ACTOR,
                         after={"sha256": SHA256, "training": len(training.items),
                                "corrections": len(corrections.items), "created": plan})
        return plan


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--drill", action="store_true")
    mode.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    settings = get_settings()
    url = make_url(settings.database_url)
    target = os.environ.get("DRILL_DATABASE", "") if args.drill else "heijin_erp"
    if (not settings.is_production or url.get_backend_name() != "postgresql" or url.host != "db"
            or url.database != target or (args.drill and not re.fullmatch(r"heijin_erp_drill_[0-9a-f]{20}", target))):
        raise SystemExit("拒绝在非指定发布库运行王者荣耀训练导入")
    factory = get_session_factory()
    with factory() as db:
        if args.check:
            db.execute(text("SET TRANSACTION READ ONLY"))
        if db.scalar(text("SELECT current_database()")) != target:
            raise SystemExit("训练目标库不匹配")
        result = run(db, apply=not args.check)
        if args.apply:
            db.commit()
        else:
            db.rollback()
    print(BATCH, "正式导入" if args.apply else "演练回滚" if args.drill else "只读预检", result)


if __name__ == "__main__":
    main()
