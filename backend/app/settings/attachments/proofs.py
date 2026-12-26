"""订单付款、售出及分期凭证关联。"""
from __future__ import annotations


from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from .service import create_attachment


def attach_order_payment(session: Session, flow: Cashflow | None, images: list[str] | None, user: CurrentUser) -> None:
    if not images:
        return
    if flow is None:
        raise Validation("支付凭证必须关联本次流水")
    for index, image in enumerate(images, 1):
        create_attachment(session, entity_type="cashflow", entity_id=flow.flow_no, user=user,
                          file_name=f"支付凭证-{index}", content_type="application/octet-stream",
                          content_base64=image, order_payment=True, validate_proof_media=True, allow_duplicate=True)


def attach_sale_business_proofs(session: Session, order_id: int, proofs: list[str] | None, user: CurrentUser) -> None:
    if not proofs:
        return
    order = session.get(Order, order_id)
    if order is None:
        raise NotFound("售出订单不存在")
    for index, proof in enumerate(proofs, 1):
        create_attachment(session, entity_type="order", entity_id=order.order_no, user=user,
                          file_name=f"业务凭证-{index}", content_type="application/octet-stream",
                          content_base64=proof, sale_proof=True, validate_proof_media=True, allow_duplicate=True)


def attach_sale_proofs(session: Session, flow: Cashflow | None, proofs: list[str] | None, user: CurrentUser | None) -> None:
    if not proofs:
        return
    if flow is None or user is None:
        raise Validation("支付凭证必须关联售出收款流水")
    for index, proof in enumerate(proofs, 1):
        create_attachment(session, entity_type="cashflow", entity_id=flow.flow_no, user=user,
                          file_name=f"支付凭证-{index}", content_type="application/octet-stream",
                          content_base64=proof, sale_proof=True, validate_proof_media=True, allow_duplicate=True)
