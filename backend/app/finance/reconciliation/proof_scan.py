"""异步识别流水凭证。每张图只追加一次金额结果，不保留 OCR 文本。"""
import base64
import logging
from threading import Event, Thread

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_session_factory
from app.core.errors import NotFound, Validation
from app.domain.attachments import Attachment
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.settings.attachments.files import attachment_path
from app.settings.attachments.ocr import proof_candidates, recognize_amount
from app.shared.audit import record_audit
from app.shared.team_scope import active_team_filter, bind_team

logger = logging.getLogger(__name__)
SCAN = "PROOF_SCAN"


def scan_one(db: Session) -> bool:
    scanned = select(AuditLog.id).where(
        AuditLog.team_id.is_not_distinct_from(Attachment.team_id),
        AuditLog.entity_type == "cashflow", AuditLog.entity_id == Attachment.entity_id,
        AuditLog.action == SCAN, AuditLog.after_json["attachment_id"].as_integer() == Attachment.id,
    ).exists()
    item = db.scalar(select(Attachment).join(Cashflow, (
        (Cashflow.flow_no == Attachment.entity_id) &
        Cashflow.team_id.is_not_distinct_from(Attachment.team_id)
    )).where(
        active_team_filter(Attachment.team_id), Attachment.entity_type == "cashflow",
        Attachment.deleted_at.is_(None), Attachment.content_type.like("image/%"),
        Cashflow.deleted_at.is_(None), Cashflow.source_type != "REVERSAL", ~scanned,
    ).order_by(Attachment.id.desc()).limit(1).with_for_update(of=Attachment, skip_locked=True))
    if item is None:
        return False
    bind_team(db, item.team_id)
    auxiliary = False
    try:
        payload = attachment_path(item).read_bytes()
        amounts, auxiliary = proof_candidates(recognize_amount(base64.b64encode(payload).decode("ascii")))
    except Validation as exc:
        # 引擎缺失时暂停重试，不能将部署故障记成每笔凭证异常。
        if isinstance(exc.__cause__, FileNotFoundError):
            raise
        amounts = ()
    except NotFound:
        amounts = ()
    record_audit(db, action=SCAN, entity_type="cashflow", entity_id=item.entity_id,
                 after={"attachment_id": item.id, "amounts": list(amounts), "auxiliary": auxiliary})
    return True


def start_proof_worker() -> Event:
    stop = Event()

    def run():
        delay = 5
        while not stop.wait(delay):
            try:
                with get_session_factory().begin() as db:
                    delay = 1 if scan_one(db) else 60
            except Exception:
                logger.exception("资金凭证识别任务暂停，稍后重试")
                delay = 120

    Thread(target=run, daemon=True, name="proof-scan").start()
    return stop
