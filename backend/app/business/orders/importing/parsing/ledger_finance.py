"""从新版主订单列解析历史业务金额；预检与执行使用同一套规则。"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from app.core.errors import Validation
from app.core.money import to_money
from app.domain.enums import CONSIGNMENT_ORDER_TYPE, IN_STOCK_ORDER_TYPES, OrderType
from app.settings.field_definitions.classification import classification_for_order_type

from app.business.orders.importing.field_definitions import POSTING_FIELDS, PRICE_COLUMNS, PostingField
from .date_values import parse_import_timestamp

FINANCE_TRIGGER_COLUMNS = PRICE_COLUMNS | frozenset(
    label for field in POSTING_FIELDS for label in (field.amount, field.timestamp, field.operator)
)
FINANCE_COLUMNS = FINANCE_TRIGGER_COLUMNS | frozenset({
    "入库时间", "售卖时间", "售卖操作人", "售出金额", "代挂利润", "订单状态", "库存状态",
})


@dataclass(frozen=True)
class HistoricalPosting:
    field: PostingField
    amount: Decimal
    timestamp: datetime
    operator_text: str


@dataclass(frozen=True)
class HistoricalFinance:
    buy_amount: Decimal | None
    entry_at: datetime | None
    sale_amount: Decimal | None
    sale_at: datetime | None
    profit: Decimal | None
    postings: tuple[HistoricalPosting, ...]

    @property
    def buy_on(self) -> date | None:
        return self.entry_at.date() if self.entry_at else None

    @property
    def sale_on(self) -> date | None:
        return self.sale_at.date() if self.sale_at else None

    @property
    def has_postings(self) -> bool:
        return self.buy_amount is not None or self.sale_on is not None or bool(self.postings)

    @property
    def has_rebates(self) -> bool:
        return any(posting.field.rebate_type for posting in self.postings)


def _money(record: dict[str, str], label: str) -> Decimal | None:
    raw = record.get(label, "").strip()
    if not raw:
        return None
    try:
        amount = to_money(raw, field=label)
        if abs(amount) >= Decimal("10000000000000000"):
            raise ValueError("金额超过系统范围")
        return amount
    except (ValueError, InvalidOperation) as exc:
        raise Validation(f"{label}不是有效金额") from exc


def historical_finance(record: dict[str, str], order_type: str) -> HistoricalFinance | None:
    """解析主表买卖金额、额外收支和返点，不从旧成本汇总生成流水。"""
    if not FINANCE_TRIGGER_COLUMNS.intersection(record):
        return None
    mode = record.get("业务模式", "").strip()
    classification = classification_for_order_type(order_type)
    mode_values = {"自营": "SELF", "分销": "DISTRIBUTION", "SELF": "SELF", "DISTRIBUTION": "DISTRIBUTION"}
    if mode and (classification is None or mode_values.get(mode) != classification["business_mode"]):
        raise Validation("业务模式与业务类型不一致")
    if order_type in IN_STOCK_ORDER_TYPES and record.get("代挂利润", "").strip():
        raise Validation("回收和提号订单不填写代挂利润")
    finance_columns = FINANCE_COLUMNS if order_type == CONSIGNMENT_ORDER_TYPE else FINANCE_COLUMNS - {"代挂利润"}
    if not any(record.get(key, "").strip() for key in finance_columns):
        return None
    recovery = _money(record, "回收价")
    pickup = _money(record, "提号价")
    sale = _money(record, "售出金额")
    profit = _money(record, "代挂利润") if order_type == CONSIGNMENT_ORDER_TYPE else None
    postings = []
    for field in POSTING_FIELDS:
        amount = _money(record, field.amount)
        if amount is not None and amount < 0:
            raise Validation(f"{field.amount}不能为负数")
        if order_type == CONSIGNMENT_ORDER_TYPE and field.rebate_type == "BUY" and amount:
            raise Validation("买号返点只能关联回收、提号订单")
        operator_text = record.get(field.operator, "").strip()
        if operator_text and not amount:
            raise Validation(f"填写{field.operator}时须填写对应金额")
        if bool(record.get(field.timestamp, "").strip()) != bool(amount):
            raise Validation(f"有金额时须填写{field.timestamp}，无金额时须留空")
        timestamp = parse_import_timestamp(record.get(field.timestamp, ""), field.timestamp)
        if amount:
            assert timestamp is not None
            postings.append(HistoricalPosting(field, amount, timestamp, operator_text))
    entry_at = parse_import_timestamp(record.get("入库时间", ""), "入库时间")
    sale_at = parse_import_timestamp(record.get("售卖时间", ""), "售卖时间")
    buy_on = entry_at.date() if entry_at else None
    sale_on = sale_at.date() if sale_at else None
    if any(value is not None and value < 0 for value in (recovery, pickup, sale)):
        raise Validation("回收价、提号价和售出金额不能为负数")
    if order_type == OrderType.HS.value:
        if record.get("提号价", "").strip():
            raise Validation("仅提号订单可填写提号价")
        if recovery is None:
            raise Validation("回收订单须填写回收价")
        buy = recovery
    elif order_type == OrderType.TH.value:
        if record.get("回收价", "").strip():
            raise Validation("仅回收订单可填写回收价")
        if pickup is None:
            raise Validation("提号订单须填写提号价")
        buy = pickup
    elif order_type == CONSIGNMENT_ORDER_TYPE:
        if record.get("回收价", "").strip() or record.get("提号价", "").strip():
            raise Validation("代挂订单的回收价和提号价须留空")
        buy = None
    else:
        raise Validation("无法识别订单类型")
    if buy is not None and buy_on is None:
        raise Validation("生成入库支出须填写入库时间")
    if sale is not None and sale <= 0:
        raise Validation("售出金额必须大于 0")
    if order_type == CONSIGNMENT_ORDER_TYPE:
        if sale is not None and sale_on is None:
            raise Validation("填写售出金额时须填写售卖时间")
    elif (sale is None) != (sale_on is None):
        raise Validation("售出金额和售卖时间须同时填写")
    if sale_on and buy_on and sale_on < buy_on:
        raise Validation("售卖时间不能早于入库时间")
    if profit is not None and sale_on is None:
        raise Validation("登记代挂利润须填写售卖时间")
    if order_type == CONSIGNMENT_ORDER_TYPE and sale_on is not None and (profit is None or profit < 0):
        raise Validation("代挂售出须填写不小于 0 的代挂利润")
    status = record.get("订单状态", "").strip()
    status_sold = {"已完成": True, "COMPLETED": True, "进行中": False, "ACTIVE": False}
    if status and (status not in status_sold or status_sold[status] != (sale_on is not None)):
        raise Validation("订单状态与售出信息不一致或不支持导入")
    stock_status = record.get("库存状态", "").strip()
    stock_sold = {"已售": True, "SOLD": True, "出库": True, "OUT_OF_STOCK": True,
                  "在库": False, "待售": False, "WAITING": False, "IN_STOCK": False}
    if stock_status and (stock_status not in stock_sold or stock_sold[stock_status] != (sale_on is not None)):
        raise Validation("库存状态与售出信息不一致或不支持导入")
    return HistoricalFinance(buy_amount=buy, entry_at=entry_at, sale_amount=sale, sale_at=sale_at,
                             profit=profit, postings=tuple(postings))
