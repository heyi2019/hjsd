"""跨设备短时相同收支提醒。业务写入、回执和提醒标记在同一事务提交。"""
from datetime import timedelta

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, Validation
from app.core.money import to_money
from app.core.request_context import duplicate_confirmation
from app.core.write_revision import write_revision
from app.domain.foundation import IdempotencyRecord


def check_recent_payment(db: Session, record: IdempotencyRecord, payload: BaseModel) -> None:
    scope = record.scope
    if scope.startswith("orders/") and scope.endswith("/cashflows"):
        scope = "cashflows"
    elif scope not in {"transfers", "cashflows", "deposits", "rebates"}:
        # 分期、工资、押金释放按原合约或工资单版本校验，不阻止合法的分笔收付。
        return
    values = payload.model_dump()
    if scope == "cashflows" and record.scope != scope:
        values["order_id"] = int(record.scope.split("/")[1])
    fields = ("order_id", "source_order_id", "pool_id", "source_pool_id", "target_pool_id",
              "ledger_type", "direction", "category", "rebate_type", "counterparty_id", "customer_id",
              "paid_on", "collected_on", "occurred_on", "counterparty_input", "customer_input")
    for field in ("ledger_type", "direction", "category", "rebate_type"):
        if field in values:
            values[field] = values[field].strip().upper()
    try:
        amount = to_money(values["amount"])
    except ValueError as exc:
        raise Validation(str(exc), details={"field": "amount"}) from exc
    signature = write_revision(scope, amount, *(values.get(field) for field in fields))
    # 用户编号均为正。独立的系统命名空间只保存摘要及最近一次回执编号，无账户或人员兜底。
    namespace = "system/recent-payment"
    db.execute(insert(IdempotencyRecord).values(
        user_id=0, scope=namespace, key=signature, payload_hash=signature,
    ).on_conflict_do_nothing(index_elements=["user_id", "scope", "key"]))
    marker = db.scalars(select(IdempotencyRecord).where(
        IdempotencyRecord.user_id == 0, IdempotencyRecord.scope == namespace, IdempotencyRecord.key == signature,
    ).with_for_update().execution_options(populate_existing=True)).one()
    now = db.scalar(select(func.clock_timestamp())).replace(tzinfo=None)
    if marker.response and now - marker.created_at <= timedelta(minutes=2):
        token = write_revision(record.user_id, record.key, record.payload_hash, marker.response["last_id"])
        if duplicate_confirmation.get() != token:
            raise Conflict("近两分钟已有相同账户、金额和业务的登记，请核对是否为另一笔。",
                           code=ErrorCode.POSSIBLE_DUPLICATE, details={"confirmation": token})
    marker.created_at = now
    marker.response = {"last_id": record.id}
