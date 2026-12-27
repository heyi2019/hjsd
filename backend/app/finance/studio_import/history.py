"""工作室收支导入按实际流水核对整批内容，记录原批次和流水号。"""
from decimal import Decimal

from sqlalchemy.orm import Session

from app.core.actor import actor_name
from app.core.money import ZERO
from app.core.security import CurrentUser
from app.core.write_revision import write_revision
from app.finance.shared.importing.history import PreviousImport as ImportHistory, check_batch as check_history
from app.shared.audit import record_audit

SCOPE = "studio-imports"


class PreviousImport(ImportHistory):
    income: Decimal
    expense: Decimal


def batch_signature(entries: list[dict]) -> str:
    # 按实际入账字段比对，不受另存、换行序影响。保留同一批中相同行的出现次数。
    return write_revision(SCOPE, sorted(
        write_revision(row["pool_id"], row["occurred_on"], row["direction"], row["category"],
                       row["amount"], row["note"]) for row in entries
    ))


def check_batch(db: Session, user: CurrentUser, content: bytes, entries: list[dict], *,
                for_update: bool) -> PreviousImport | None:
    previous = check_history(db, user, content, scope=SCOPE, entity_type="studio_import",
                             signature=batch_signature(entries), count=len(entries), for_update=for_update)
    if previous is None:
        return None
    return PreviousImport(
        **previous.model_dump(), reference=previous.reference,
        income=sum((row["amount"] for row in entries if row["direction"] == "IN"), ZERO),
        expense=sum((row["amount"] for row in entries if row["direction"] == "OUT"), ZERO),
    )


def record_batch(db: Session, user: CurrentUser, entries: list[dict], flow_numbers: list[str],
                 previous: PreviousImport | None) -> None:
    record_audit(
        db, action="STUDIO_IMPORT", entity_type="studio_import", entity_id=batch_signature(entries),
        actor=actor_name(user), reason="已核实为另一批业务，确认再次导入" if previous else None,
        after={"count": len(entries), "flow_numbers": flow_numbers,
               "previous_import": previous.reference if previous else None},
    )
