"""分期建档准入校验。订单和库存规则在调用方持有订单行锁期间检查。"""
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, Validation
from app.domain.enums import (
    AccountStatus, EventType, IN_STOCK_ORDER_TYPES, InstallmentContractType,
    InstallmentStatus, OrderStatus, SaleMode,
)
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent


# PICKUP_SALE 保留提号服务端建档规则，代挂合约仅供历史读取。
_CONTRACT_ALLOWED_ORDER_TYPES = {
    InstallmentContractType.STOCK_SALE.value: IN_STOCK_ORDER_TYPES,
    InstallmentContractType.PICKUP_SALE.value: frozenset({"TH"}),
    InstallmentContractType.CONSIGNMENT_SALE.value: frozenset(),
}


def validate_contract_input(contract_type: str, first_due_on: date) -> None:
    if first_due_on is None:
        raise Validation("首期应还日期必填", details={"field": "first_due_on"})
    try:
        InstallmentContractType(contract_type)
    except ValueError as exc:
        raise Validation(
            f"合约类型必须为 {InstallmentContractType.values()}",
            code=ErrorCode.INSTALLMENT_TYPE_INVALID,
            details={"contract_type": contract_type},
        ) from exc


def _stock_sale_ready(session: Session, order: Order, account: Account | None) -> bool:
    if account is None or account.status not in {AccountStatus.WAITING.value, AccountStatus.SOLD.value}:
        return False
    # 采购按库存账号追溯，分期售出只认本单。仅判断是否存在，不加载历次售出明细。
    conditions = []
    if account.inventory_type != "CONSIGNMENT":
        conditions.append(select(OrderEvent.id).join(Order, Order.id == OrderEvent.order_id).where(
            Order.account_id == account.id,
            OrderEvent.event_type == EventType.BUY.value,
            OrderEvent.is_posted.is_(True),
        ).exists())
    if account.status == AccountStatus.SOLD.value:
        conditions.append(select(OrderEvent.id).where(
            OrderEvent.order_id == order.id,
            OrderEvent.event_type == EventType.SELL.value,
            OrderEvent.is_posted.is_(True),
            OrderEvent.form_extra["sale_mode"].as_string() == SaleMode.INSTALLMENT.value,
        ).exists())
    return not conditions or all(session.execute(select(*conditions)).one())


def validate_contract_order(session: Session, order: Order, contract_type: str) -> Account | None:
    existing_no = session.scalar(select(Installment.inst_no).where(
        Installment.order_id == order.id, Installment.status != InstallmentStatus.CANCELLED.value,
    ).limit(1))
    if existing_no is not None:
        raise Conflict(
            f"订单 {order.order_no} 已存在分期合约 {existing_no}",
            code=ErrorCode.INSTALLMENT_TYPE_INVALID,
            details={"inst_no": existing_no},
        )
    if order.status != OrderStatus.ACTIVE.value:
        raise Conflict(
            f"订单 {order.order_no} 当前状态 {order.status}，不能创建分期合约",
            code=ErrorCode.ORDER_STATUS_CONFLICT,
            details={"order_no": order.order_no, "status": order.status},
        )
    allowed_order_types = _CONTRACT_ALLOWED_ORDER_TYPES.get(contract_type)
    if allowed_order_types is None:
        raise Validation(
            "分期合约类型未配置适用订单",
            code=ErrorCode.INSTALLMENT_TYPE_INVALID,
            details={"contract_type": contract_type},
        )
    if order.order_type not in allowed_order_types:
        if not allowed_order_types or (
            contract_type == InstallmentContractType.STOCK_SALE.value and order.order_type == "DG"
        ):
            raise Validation(
                "代挂售出仅全款，不提供分期出售",
                code=ErrorCode.INSTALLMENT_TYPE_INVALID,
                details={"order_no": order.order_no, "contract_type": contract_type},
            )
        allowed_order_label = "、".join(sorted(allowed_order_types))
        raise Validation(
            f"{contract_type} 只能用于 {allowed_order_label} 订单",
            code=ErrorCode.INSTALLMENT_TYPE_INVALID,
            details={"order_no": order.order_no, "order_type": order.order_type},
        )

    account = session.get(Account, order.account_id) if order.account_id is not None else None
    if contract_type == InstallmentContractType.STOCK_SALE.value and not _stock_sale_ready(session, order, account):
        raise Validation(
            "STOCK_SALE 要求账号已入库且已在库",
            code=ErrorCode.INSTALLMENT_TYPE_INVALID,
            details={"account_status": account.status if account else None},
        )
    return account
