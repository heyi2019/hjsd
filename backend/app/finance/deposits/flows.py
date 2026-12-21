"""押金派生流水的共同账簿与来源规则。"""
from datetime import date
from decimal import Decimal

from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.security import CurrentUser
from app.domain.enums import AccountingAttribute, CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.settings.attachments.service import create_attachment
from app.shared.numbering import allocate_flow_no


def new_deposit_flow(
    session: Session, deposit: Deposit, *, direction: str, category: str,
    amount: Decimal, occurred_on: date, note: str | None, actor: str,
) -> Cashflow:
    return Cashflow(
        flow_no=allocate_flow_no(session, direction),
        pool_id=deposit.pool_id,
        occurred_on=occurred_on,
        ledger_type=deposit.ledger_type,
        accounting_attribute=AccountingAttribute.DEPOSIT.value,
        category=category,
        direction=direction,
        amount=amount,
        order_id=deposit.source_order_id,
        source_type=CashflowSourceType.DEPOSIT.value,
        source_id=str(deposit.id),
        note=note,
        created_by=actor,
        updated_by=actor,
    )


def attach_deposit_proofs(
    session: Session, flow: Cashflow, proof_images: list[str] | None, user: CurrentUser | None,
) -> None:
    """把押金录入时附的凭证写入派生的资金流水附件。"""
    if not proof_images:
        return
    if user is None:
        raise Validation("上传凭证需要有效的登录用户", details={"field": "proof_images"})
    for index, proof in enumerate(proof_images, 1):
        create_attachment(
            session,
            entity_type="cashflow",
            entity_id=flow.flow_no,
            file_name=f"押金凭证-{index}",
            content_type="application/octet-stream",
            content_base64=proof,
            user=user,
            validate_proof_media=True,
            allow_duplicate=True,
        )
