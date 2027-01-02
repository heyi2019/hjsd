"""流水凭证异常与核实。只比较已识别的凭证，处理不改变资金账。"""
from collections import defaultdict
from decimal import Decimal
from hashlib import sha256
from typing import Literal

from sqlalchemy import String, and_, case, any_, bindparam, or_, select, update
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.core.actor import actor_name
from app.core.errors import Conflict, PermissionDenied, Validation
from app.core.money import ZERO, to_money
from app.core.security import ROLE_OPERATOR, CurrentUser
from app.domain.attachments import Attachment
from app.domain.foundation import AuditLog, Pool
from app.domain.notifications import Notification
from app.shared.notification_rules import accepts, rule_for
from app.shared.reminder_config import read_reminder_config
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.form_config import OrderFormField
from app.domain.trade_models.order import Order
from app.finance.shared.cashflow_filters import _apply_cashflow_filters, reversal_exists
from app.shared.payroll_cashflows import payroll_flow_filter
from app.shared.audit import record_audit
from app.shared.notification_writes import create_notifications
from app.domain.users import User
from app.settings.auth.session import current_for_account
from app.shared.user_identity import former_active_user_ids, own_actor_names

from .proof_scan import SCAN

READ = "PROOF_READ"
UNREAD = "PROOF_UNREAD"
REVIEW = "PROOF_REVIEW"
NOTIFY = "PROOF_NOTIFY"
Action = Literal["notify", "confirm"]


def can_check(user: CurrentUser) -> bool:
    return user.has("finance.read") and user.has("reconciliation.read") and user.has_any(
        ("cashflow.read", "cashflow.read.studio"))


def _own_proofs_only(user: CurrentUser) -> bool:
    return ROLE_OPERATOR in user.roles and not user.has("reconciliation.resolve")


def _scope(row):
    # 只在能从流水明确还原表单入口时应用必填规则，导入及历史流水不倒推。
    if row.entry_source == "STUDIO_IMPORT":
        return None
    if row.entry_source == "PAYROLL":
        return "FUNDPAYROLL" if row.direction == "OUT" else None
    if row.entry_source == "ORDER_CASHFLOW":
        return "REFUND"
    if row.source_type == "TRANSFER":
        return "FUNDTRANSFER"
    if row.source_type == "MANUAL":
        return "STUDIOEXP" if row.ledger_type == "STUDIO" else None
    if row.category == "BUY" and row.order_type in ("HS", "TH"):
        return row.order_type
    if row.category == "SELL":
        return {"HS": "SALEREC", "TH": "SALETH", "DG": "SALEDG"}.get(row.order_type)
    return {"DEPOSIT_HOLD": "FUNDDEPOSIT", "DEPOSIT_RELEASE": "FUNDRELEASE",
            "DEPOSIT_LOSS": "FUNDLOSS", "REBATE": "INVREBATE",
            "INSTALLMENT_PAYMENT": "INSTPAY"}.get(row.category)


def _candidates(db, user, numbers=None):
    required = dict(db.execute(select(OrderFormField.order_type_code, OrderFormField.updated_at).where(
        OrderFormField.field_key == "proof_images", OrderFormField.is_active,
        OrderFormField.required, ~OrderFormField.is_custom,
    )).all())
    stmt = select(
        Cashflow.id, Cashflow.created_by, Cashflow.flow_no, Cashflow.pool_id, Pool.name.label("pool_name"),
        Cashflow.ledger_type, Cashflow.occurred_on, Cashflow.amount, Cashflow.direction,
        Cashflow.order_id, Order.order_type, Order.order_no, Order.account_id, Cashflow.created_at,
        Cashflow.source_type, Cashflow.source_id,
        case((payroll_flow_filter(), "PAYROLL"), else_=Cashflow.entry_source).label("entry_source"), Cashflow.category,
        Attachment.id.label("file_id"), Attachment.file_name, Attachment.sha256,
    ).select_from(Cashflow).outerjoin(Order, Order.id == Cashflow.order_id).join(
        Pool, Pool.id == Cashflow.pool_id,
    ).outerjoin(Attachment, and_(
        Attachment.team_id.is_not_distinct_from(Cashflow.team_id),
        Attachment.entity_type == "cashflow", Attachment.entity_id == Cashflow.flow_no,
        Attachment.deleted_at.is_(None), Attachment.content_type.like("image/%"),
    )).where(Cashflow.source_type != "REVERSAL", ~reversal_exists())
    if not user.has("payroll.read") or not user.has("payroll.read.all"):
        stmt = stmt.where(~payroll_flow_filter())
    if not user.has("cashflow.read"):
        stmt = stmt.where(Cashflow.ledger_type == "STUDIO")
    if not user.has("cashflow.read.studio"):
        stmt = stmt.where(Cashflow.ledger_type == "BUSINESS")
    attached = Attachment.id.is_not(None)
    if required:
        missing = Cashflow.created_at >= min(required.values())
        if numbers is not None:
            missing &= Cashflow.flow_no.in_(numbers)
        # 只有入库表单要求凭证时，其他业务类型不会产生缺失项。
        # 有图流水始终保留，跨页重复和最终表单归属仍由原规则核对。
        if required.keys() <= {"HS", "TH"}:
            missing &= (Cashflow.category == "BUY") & Order.order_type.in_(required)
        stmt = stmt.where(or_(attached, missing))
    else:
        stmt = stmt.where(attached)
    stmt = _apply_cashflow_filters(stmt, session=db, user=user)
    creators = own_actor_names(db, user) if _own_proofs_only(user) else None
    groups = {}
    owners = defaultdict(set)
    for row in db.execute(stmt.order_by(Cashflow.id.desc(), Attachment.id)):
        if not row.file_id:
            since = required.get(_scope(row))
            if since is None or row.created_at < since:
                continue
        else:
            # 一次划转两条腿共用一份凭证。
            source = ("transfer", row.source_id) if row.source_type == "TRANSFER" else ("flow", row.id)
            owners[row.sha256].add(source)
        # 重复图仍在原授权范围内判定，只将本人录入的流水送入分页、详情和已读校验。
        if creators is not None and row.created_by not in creators:
            continue
        if numbers is None or row.flow_no in numbers:
            groups.setdefault(row.flow_no, []).append(row)
    return groups, owners


def _compare(files, scans, amount: Decimal):
    totals = {ZERO}
    for file in files:
        values = scans[file.file_id]
        if not values:
            return None, ["unreadable"]
        totals = {total + to_money(value) for total in totals for value in values}
        if len(totals) > 512:
            return None, ["unreadable"]
    if amount in totals:
        return amount, []
    return (next(iter(totals)) if len(totals) == 1 else None), ["mismatch"]


def proof_checks(db: Session, user: CurrentUser, *, reviewed=False, flow_numbers: set[str] | None = None):
    rows, _ = proof_check_page(db, user, reviewed=reviewed, flow_numbers=flow_numbers)
    return rows


def proof_check_page(db: Session, user: CurrentUser, *, reviewed=False, flow_numbers: set[str] | None = None,
                     issue: str | None = None, offset: int = 0, limit: int | None = None):
    """所有入口共用可见范围和判定。扫描结果及处理记录批量读取，禁止逐笔回查。"""
    if not can_check(user):
        raise PermissionDenied("无权核对支付凭证")
    if flow_numbers is not None and not flow_numbers:
        return [], 0
    groups, owners = _candidates(db, user, flow_numbers)
    if not groups:
        return [], 0
    scan_times = {}
    scans, reviews, notices, reads = {}, {}, {}, {}
    numbers = list(groups)
    # 同一工作室内的长列表使用一个数组参数，避免分块展开数千个占位符。
    array_numbers = bindparam("proof_flow_numbers", numbers, type_=ARRAY(String))
    logs = db.execute(select(AuditLog.entity_id, AuditLog.action, AuditLog.after_json,
                             AuditLog.actor, AuditLog.occurred_at, AuditLog.reason).where(
        AuditLog.entity_type == "cashflow", or_(
            AuditLog.action.in_((SCAN, REVIEW, NOTIFY)),
            and_(AuditLog.action.in_((READ, UNREAD)), AuditLog.after_json["user_id"].as_string() == str(user.id)),
        ),
        AuditLog.entity_id == any_(array_numbers),
    ).order_by(AuditLog.id))
    for log in logs:
        if log.action == SCAN:
            scan_times[log.after_json["attachment_id"]] = log.occurred_at
            scans[log.after_json["attachment_id"]] = log.after_json["amounts"]
        elif log.action == UNREAD:
            reads.pop((log.entity_id, log.after_json["version"]), None)
        elif log.action == READ:
            reads[log.entity_id, log.after_json["version"]] = log.occurred_at
        elif log.action == REVIEW:
            reviews[log.entity_id] = log
        else:
            notices[log.entity_id] = log.after_json["version"]
    results = []
    total = 0
    for number, group in groups.items():
        row = group[0]
        files = group if row.file_id else []
        # 未处理的缺失项无需为翻过的页计算证据版本，也不构造整份明细。
        review = reviews.get(number)
        if not files and not review:
            if reviewed or issue not in (None, "missing"):
                continue
            total += 1
            if total <= offset or (limit is not None and len(results) >= limit):
                continue
        if any(file.file_id not in scans for file in files):
            continue
        proof, issues = _compare(files, scans, row.amount) if files else (None, ["missing"])
        hashes = {file.sha256 for file in files}
        if len(hashes) < len(files) or any(len(owners[key]) > 1 for key in hashes):
            issues.append("duplicate")
        if not issues or (issue and issue not in issues):
            continue
        evidence = [(file.file_id, scans[file.file_id], sorted(owners[file.sha256])) for file in files]
        version = sha256(repr((row.id, row.amount, row.pool_id, row.direction, evidence, issues)).encode()).hexdigest()
        done = bool(review and review.after_json["version"] == version)
        if reviewed != done:
            continue
        if files or review:
            total += 1
            if total <= offset or (limit is not None and len(results) >= limit):
                continue
        results.append(dict(
            flow_no=number, amount=str(row.amount), occurred_on=row.occurred_on,
            pool_name=row.pool_name, pool_id=row.pool_id, ledger_type=row.ledger_type,
            order_no=row.order_no if user.has("order.read") else None,
            order_id=row.order_id if user.has("order.read") else None,
            account_id=row.account_id if user.has("order.read") and user.has("order.update") else None,
            proof_files=[dict(id=f.file_id, file_name=f.file_name, amounts=scans[f.file_id]) for f in files],
            proof_amount=str(proof) if proof is not None else None,
            difference=str(to_money(proof - row.amount)) if proof is not None else None,
            issues=issues, version=version, notified=notices.get(number) == version,
            scanned_at=max((scan_times[file.file_id] for file in files), default=None),
            read_at=reads.get((number, version)),
            reviewed_by=review.actor if done else None, reviewed_at=review.occurred_at if done else None,
            reason=review.reason if done else None,
        ))
    return results, total


def mark_proof_read(db: Session, user: CurrentUser, number: str, version: str, reviewed: bool):
    if not user.has("reconciliation.resolve") and not (_own_proofs_only(user) and user.has("notification.read")):
        raise PermissionDenied("无权标记凭证提醒已读")
    # 按用户串行校验版本和已读记录，重复点击不追加审计，也不核销异常。
    db.scalar(select(User.id).where(User.id == user.id).with_for_update())
    rows = proof_checks(db, user, reviewed=reviewed, flow_numbers={number})
    row = next((item for item in rows if item["flow_no"] == number and item["version"] == version), None)
    if row is None:
        raise Conflict("凭证异常已变化，请刷新消息")
    if row["read_at"]:
        return row["read_at"]
    return record_audit(db, action=READ, entity_type="cashflow", entity_id=number, actor=actor_name(user),
                        after={"user_id": user.id, "version": version}).occurred_at


def handle_proof(db: Session, user: CurrentUser, number: str, action: Action, version: str, reason: str):
    if not can_check(user) or not user.has("reconciliation.resolve"):
        raise PermissionDenied("无权处理凭证异常")
    visible = _apply_cashflow_filters(
        select(Cashflow).outerjoin(Order, Order.id == Cashflow.order_id),
        session=db, user=user,
    ).where(Cashflow.flow_no == number)
    flow = db.scalar(visible.with_for_update(of=Cashflow))
    row = next((item for item in proof_checks(db, user, flow_numbers={number}) if item["flow_no"] == number), None)
    if not flow or not row or row["version"] != version:
        raise Conflict("该异常已处理或凭证已变化，请刷新后核对")
    actor = actor_name(user)
    snapshot = {key: row[key] for key in ("amount", "proof_amount", "difference", "issues", "version")}
    snapshot["attachment_ids"] = [file["id"] for file in row["proof_files"]]
    if action == "notify" and row["notified"]:
        return
    # 保留消息历史，只撤下当前流水的旧提醒。
    db.execute(update(Notification).where(
        Notification.notification_type == NOTIFY, Notification.entity_type == "cashflow",
        Notification.entity_id == number,
    ).values(notification_type="PROOF_CLOSED", updated_by=actor))
    if action == "notify":
        ids = former_active_user_ids(db, [flow.created_by]).get(flow.created_by, set())
        recipient_user = db.scalars(select(User).where(
            User.is_active, or_(User.username == flow.created_by, User.id.in_(ids)),
        )).all()
        if len(recipient_user) != 1:
            raise Validation("无法唯一确定在职的流水录入人，未发送通知")
        account = recipient_user[0]
        target = current_for_account(account, db)
        rule = rule_for(read_reminder_config(db), "proof")
        if not rule.get("enabled", True) or not accepts(rule, target):
            raise Validation("凭证通知已关闭或录入人不在接收范围内，未发送通知")
        if not target.has("notification.read"):
            raise Validation("录入人没有首页消息查看权限，未发送通知")
        recipient = account.id
        notice, = create_notifications(
            db, notification_type=NOTIFY, title="支付凭证待核实", entity_type="cashflow", actor=actor,
            deliveries=[(recipient, number, f"请核实你录入的流水 {number} 的支付凭证，并反馈核实结果。")],
        )
        after = dict(snapshot, recipient_user_id=recipient, notification_id=notice.id)
    else:
        after = dict(snapshot, status="已核实")
    record_audit(db, action=NOTIFY if action == "notify" else REVIEW, entity_type="cashflow",
                 entity_id=number, actor=actor, before=snapshot, after=after, reason=reason.strip() or None)
