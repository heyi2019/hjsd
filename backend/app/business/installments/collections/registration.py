"""读取跟进历史，校验并登记个人跟进与重新约期。"""
from decimal import Decimal
from sqlalchemy.orm import Session
from app.core.errors import Conflict, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.foundation import AuditLog
from app.shared.audit import record_audit
from app.shared.forms.form_field_rules import validate_form_extra
from app.shared.idempotency import reserve_idempotency
from app.shared.orders.installment_amounts import remaining_receivable
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES
from app.shared.user_identity import actor_display_names
from app.business.installments.queries.contract_access import get_installment
from .followups import ACTION, ENTITY, records
from .promises import fulfillment
from ..schemas.followups import FollowupIn, FollowupOut


def _history(installment_id):
    return records().where(AuditLog.entity_id == str(installment_id)).order_by(AuditLog.id.desc())


def _output(row, state, user_id: int):
    return FollowupOut(is_mine=row.after_json.get("user_id") == user_id, fulfillment=state, id=row.id, created_at=row.occurred_at, **row.after_json)


def history(installment_id: int, db: Session, user: CurrentUser):
    item = get_installment(db, installment_id, user)
    rows = db.scalars(_history(installment_id)).all()
    states = fulfillment(db, [item], rows, now_second().date())
    return [_output(row, states.get(row.id), user.id) for row in rows]


def add_followup(installment_id: int, payload: FollowupIn, db: Session, user: CurrentUser, key: str):
    item = get_installment(db, installment_id, user, for_update=True)
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"installment/followup/{item.id}",
                                         key=key, payload=payload)
    if replay is not None:
        return replay
    balance = remaining_receivable(item)
    if item.status not in FOLLOWUP_STATUSES or balance <= 0:
        raise Conflict("合约已结束或没有剩余应收，不能登记催收跟进")
    if db.scalar(_history(item.id).with_only_columns(AuditLog.id).limit(1)) != payload.previous_id:
        raise Conflict("跟进记录已更新，请重新打开合约后再登记")
    now = now_second()
    if payload.next_at and not user.has("notification.read"):
        raise Validation("请先开通工作台消息查看权限，再安排下次提醒")
    if payload.next_at and payload.next_at <= now:
        raise Validation("下次跟进时间必须晚于当前时间")
    if payload.result == "承诺还款":
        if not payload.promised_on or payload.promised_on < now.date():
            raise Validation("承诺还款日期不能早于今天")
        if not payload.promised_amount or (payload.rescheduled_from is None and payload.promised_amount > balance):
            raise Validation("请填写不超过剩余应收的承诺金额")
        # 合约已加锁。所有跟进人的未履约金额共用同一笔应收，失约后也仍参与顺序抵扣。
        promises = db.scalars(_history(item.id).where(AuditLog.after_json["promised_on"].as_string().is_not(None)))
        states = fulfillment(db, [item], promises, now.date())
        if payload.rescheduled_from is not None:
            source = states.get(payload.rescheduled_from)
            if not source or source["status"] != "已失约":
                raise Conflict("原承诺已变化，只有本合约仍未补足的失约记录可以重新约期")
            if payload.promised_amount != source["remaining"]:
                raise Conflict("待催收金额已变化，请重新打开合约确认金额")
        else:
            reserved = sum((state["remaining"] for state in states.values()), Decimal("0.00"))
            available = max(Decimal("0.00"), balance - reserved)
            if payload.promised_amount > available:
                raise Validation(f"已有承诺尚未履约 {reserved:.2f} 元，本次最多可承诺 {available:.2f} 元")
    elif payload.promised_on or payload.promised_amount or payload.rescheduled_from:
        raise Validation("只有承诺还款可以登记承诺日期和金额")
    employee = actor_display_names(db, [user.username]).get(user.username) or user.username
    data = payload.model_dump(mode="json", exclude={"previous_id"})
    data["form_extra"] = validate_form_extra(db, order_type_code="INSTFOLLOW", values=payload.form_extra, context=data)
    if payload.promised_amount:
        data["promised_amount"] = str(to_money(payload.promised_amount))
    row = record_audit(db, action=ACTION, entity_type=ENTITY, entity_id=item.id, actor=user.username,
                       after={**data, "employee": employee, "user_id": user.id, "inst_no": item.inst_no})
    state = {"status": "待履约", "paid": Decimal("0.00"), "remaining": to_money(payload.promised_amount),
             "late": False} if payload.promised_amount else None
    record.response = _output(row, state, user.id).model_dump(mode="json")
    return record.response
