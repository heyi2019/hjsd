"""过账前校验交易先后顺序和寄售时间，写入后再按新事件编号复核库存周期。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from typing import Any

from sqlalchemy.orm import Session

from app.business.orders.inventory_dates import validate_inventory_dates
from app.business.shared.installments.sale_dates import validate_full_resale
from app.business.shared.listing_state import check_unlisting_time, validate_listing_stamp
from app.core.errors import Validation
from app.domain.enums import EventType
from app.domain.trade_models.order import Order, OrderEvent


def validate_trade_dates(
    session: Session, order: Order, event_type: str, occurred_on: date, offset: OrderEvent | None,
    *, inventory_refund: bool, installment_sale: bool,
) -> None:
    if event_type == EventType.BUY.value:
        validate_inventory_dates(session, order, buy_on=occurred_on)
    if inventory_refund and (offset is None or offset.event_type != EventType.BUY.value):
        raise Validation("取消入库必须选择本订单的买入流水")
    if event_type == EventType.SELL.value:
        if not installment_sale:
            validate_full_resale(session, order.id, occurred_on)
        validate_inventory_dates(session, order, sale_on=occurred_on, installment_sale=installment_sale)
    if offset is not None and occurred_on < offset.occurred_on:
        raise Validation("退款日期不能早于原交易")


def validate_listing_dates(
    session: Session, order: Order, operation_type: str | None, occurred_on: date, event_form_extra: Mapping[str, Any],
) -> None:
    validate_listing_stamp(operation_type, occurred_on, event_form_extra)
    if operation_type == "UNLIST" and (listing_id := event_form_extra.get("consignment_event_id")) is not None:
        listing = session.get(OrderEvent, listing_id)
        if (listing is None or listing.order_id != order.id or not listing.is_posted
                or (listing.form_extra or {}).get("operation_type") != "CONSIGNMENT"):
            raise Validation("请选择本订单的上架记录")
        check_unlisting_time(listing, occurred_on, event_form_extra)
