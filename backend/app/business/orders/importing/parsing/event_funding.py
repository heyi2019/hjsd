"""完整订单回流中核对买卖、退款和同批拆分流水，预检与写入共用。"""
from collections import defaultdict
from decimal import Decimal

from app.core.errors import Validation
from app.core.money import to_money

from .date_values import parse_date_only
from .event_codes import EVENT_CODES, PORTION_CODES

DetailRow = tuple[str, int, dict[str, str]]


def event_cashflow_totals(events: list[DetailRow], flows: list[DetailRow]) -> dict[str, Decimal]:
    """只有同批提供的关联流水才替代事件自动记账。按原交易核对后再用合计计算可退额。"""
    by_event: dict[str, list[DetailRow]] = defaultdict(list)
    totals: dict[str, Decimal] = defaultdict(Decimal)
    for sheet, number, row in flows:
        if row.get("来源类型", "").strip().upper() != "ORDER_EVENT":
            continue
        source = row.get("来源编号", "").strip().upper()
        by_event[source].append((sheet, number, row))
        try:
            totals[source] += to_money(row.get("金额", ""))
        except ValueError as exc:
            raise Validation("资金明细金额无效", details={"sheet": sheet, "row": number}) from exc

    # 尚未落库的原交易流水无法由退款服务查询。先找出同批的实际退款，零退款仍允许回库。
    refunded: dict[str, Decimal] = defaultdict(Decimal)
    trades = []
    for sheet, number, row in events:
        kind = EVENT_CODES.get(row.get("动作", "").strip().upper())
        source = row.get("事件号", "").strip().upper()
        if kind not in {"BUY", "SELL", "CANCEL"}:
            continue
        try:
            amount = to_money(row.get("金额", ""))
            day = parse_date_only(row.get("动作时间", ""))
        except ValueError as exc:
            raise Validation("交易金额或日期无效", details={"sheet": sheet, "row": number}) from exc
        if kind == "CANCEL" and amount > 0:
            offset = row.get("退款关联事件号", "").strip() or row.get("冲销来源事件号", "").strip()
            refunded[offset.upper()] += amount
        if source in by_event:
            trades.append((source, row, kind, amount, day))

    for source, row, kind, amount, day in trades:
        order_no = row.get("订单号", "").strip().upper()
        pool = row.get("资金账户编码", "").strip()
        pools = set()
        for sheet, number, flow in by_event[source]:
            details = {"sheet": sheet, "row": number}
            if flow.get("订单号", "").strip().upper() != order_no:
                raise Validation("资金明细与来源事件不属于同一订单", details=details)
            try:
                occurred = parse_date_only(flow.get("时间", ""))
            except ValueError as exc:
                raise Validation("资金明细日期无效", details=details) from exc
            if occurred != day:
                raise Validation("资金明细日期与来源事件不一致", details=details)
            code = flow.get("资金账户编码", "").strip()
            if code != pool and (kind == "CANCEL" or source in refunded):
                raise Validation("资金明细与交易事件账户不一致，请先核对再退款", details=details)
            pools.add(code)
        first_sheet, first_number, _ = by_event[source][0]
        details = {"sheet": first_sheet, "row": first_number}
        if pool not in pools:
            raise Validation("资金明细缺少来源事件的资金账户", details=details)
        # 历史代挂的总额是售价，实际收入只计代挂利润。在线售出登记的利润仍须核对合计。
        gross = PORTION_CODES.get(row.get("金额归属", "").strip().upper()) == "GROSS"
        if not (order_no.startswith("DG") and kind == "SELL" and gross) and totals[source] != amount:
            raise Validation("资金明细金额合计与来源事件不一致", details=details)
        if refunded.get(source, 0) > totals[source]:
            raise Validation("同批退款金额合计超过原交易的实际收支", details=details)
    return totals
