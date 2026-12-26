"""订单导入写入：复用订单事务与审计，按确认的规则生成历史收支。"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session, defer

from app.business.orders.creation.create import create_order
from app.business.inventory.identity import lock_inventory_account
from app.business.orders.editing.mutations import update_order
from app.core.errors import Conflict, ErrorCode, Validation
from app.core.write_revision import check_revision, write_revision
from app.core.security import CurrentUser
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.settings.field_definitions.pools import require_pool_id
from app.shared.games.game_references import game_reference_labels

from app.business.orders.importing.references.account_reference import account_reference_mismatches
from app.business.orders.importing.parsing.parser import ImportTable
from .preview.orders import preview_order_import
from app.business.orders.importing.parsing.custom_columns import configured_order_columns, read_custom_order_values
from app.business.orders.importing.writes.cashflows import import_cashflows, prepare_cashflows
from app.business.orders.importing.writes.events import import_events
from app.business.orders.importing.references.operator_reference import resolve_operators
from app.business.orders.importing.parsing.ledger_finance import historical_finance
from app.business.orders.importing.field_definitions import PRICE_COLUMNS
from app.business.orders.importing.writes.historical_finance_write import create_historical_finance
from .inventory import create_order_inventory, imports_inventory, inventory_entry_time, stock_number
from .number_reservations import prepare_template_numbers, preview_token, reserve_order_numbers, reserve_stock_numbers
from .history.batches import record_import
from .history.snapshot import capture_before
from app.shared.forms.form_field_rules import validate_business_responsible
from app.business.orders.importing.references.details import read_details
from app.business.orders.importing.writes.rebates import import_rebates
from app.business.orders.importing.references.reference_codes import resolve_new_account_references


@dataclass
class _ImportCounts:
    created: int = 0
    updated: int = 0
    skipped: int = 0
    inventories_created: int = 0
    auto_events: int = 0
    auto_flows: int = 0
    auto_rebates: int = 0

    def as_dict(self, preview_rows: list[dict], flow_renumbered: list[dict[str, str]],
                rebate_created: int, rebate_updated: int, events_created: int, events_matched: int,
                flow_created: int, flow_matched: int) -> dict:
        return {
            "created": self.created, "updated": self.updated, "skipped": self.skipped,
            "inventories_created": self.inventories_created,
            "events_created": events_created, "events_matched": events_matched,
            "cashflows_created": flow_created, "cashflows_matched": flow_matched,
            "cashflows_renumbered": flow_renumbered,
            "rebates_created": rebate_created, "rebates_updated": rebate_updated,
            "rows": preview_rows,
        }


def execute_order_import(
    session: Session, tables: dict[str, ImportTable], *, existing: str,
    sections: set[str], user: CurrentUser, file_name: str = "订单文件", numbering_token: str | None = None,
    edited: bool = False, pool_id: int | None = None, expected_revision: str | None = None,
) -> dict:
    # 一个文件作为一个工作单元；即使调用方捕获校验异常，已处理的行也不会残留。
    with session.begin_nested():
        source_token = preview_token(tables, sections, existing, pool_id) if expected_revision else None
        tables, planned = prepare_template_numbers(session, tables, sections, existing=existing, pool_id=pool_id)
        expected = planned
        if not planned and edited:
            expected = preview_token(tables, sections, existing, pool_id)
        if expected != numbering_token:
            raise Validation("导入内容、选项或预排编号已变化，请重新预检")
        main = tables["main"]
        numbers = [dict(zip(main.headers, row.values)).get("订单号", "").strip().upper() for row in main.rows]
        before = capture_before(session, numbers)
        if expected_revision is not None:
            check_revision(expected_revision, write_revision(source_token, before), "导入内容或预检关联数据")
        result = _execute_order_import(
            session, tables, existing=existing, sections=sections, user=user, generated=bool(planned),
            pool_id=pool_id, locked_numbers=set(before),
        )
        result["batch_id"] = record_import(session, before=before, result=result, file_name=file_name, user=user)
        return result


def _assert_import_ready(
    session: Session, tables: dict[str, ImportTable], *, existing: str,
    sections: set[str], user: CurrentUser, locked_numbers: set[str],
    generated: bool, pool_id: int | None, records: list[dict[str, str]],
) -> tuple[dict, dict[str, Order]]:
    """锁序列并二次预检，确保预检结论在并发写入前仍成立。"""
    preview = preview_order_import(session, tables, existing=existing, sections=sections, user=user, pool_id=pool_id)
    if generated and any(row["action"] in {"skip", "update", "inventory"} for row in preview["rows"]):
        raise Validation("订单编号已被占用，请重新预检")
    if preview["detail_errors"] or any(row["errors"] for row in preview["rows"]):
        raise Validation("导入预检未通过，请修正后重试", details={"preview": preview})
    inventory_mode = imports_inventory(tables["main"].headers)
    inventory_rows = [(row, record) for row, record in zip(preview["rows"], records, strict=True)
                      if inventory_mode and row["action"] in {"create", "inventory"}]
    if inventory_rows:
        # 与普通建单保持同一锁顺序：账号在库存编号序列之前；多账号按名称排序。
        for identifier in sorted({record.get("游戏账号/产品", "").strip() for _row, record in inventory_rows} - {""}):
            lock_inventory_account(session, identifier)
        reserve_stock_numbers(session, [number for _row, record in inventory_rows if (number := stock_number(record))])
    # 先锁全部涉及的序列，再重新检查重号与权限，避免预检后被并发建单抢占。
    reserve_order_numbers(session, [row["order_no"] for row in preview["rows"] if row["action"] == "create"])
    preview = preview_order_import(session, tables, existing=existing, sections=sections, user=user, pool_id=pool_id)
    if generated and any(row["action"] in {"skip", "update", "inventory"} for row in preview["rows"]):
        raise Validation("订单编号已被占用，请重新预检")
    if preview["detail_errors"] or any(row["errors"] for row in preview["rows"]):
        raise Validation("导入期间订单状态发生变化，请重新预检", details={"preview": preview})
    # 新编号在第一次快照时无行可锁。等序列锁期间若被别人占用，不能转成更新或跳过。
    if any(row["action"] in {"skip", "update", "inventory"} and row["order_no"] not in locked_numbers
           for row in preview["rows"]):
        raise Conflict("导入期间订单编号已被占用，请重新预检", code=ErrorCode.VERSION_CONFLICT)
    update_numbers = [row["order_no"] for row in preview["rows"] if row["action"] in {"update", "inventory"}]
    locked_orders: dict[str, Order] = {}
    if update_numbers:
        orders = session.scalars(select(Order).where(Order.order_no.in_(update_numbers)).order_by(Order.id).with_for_update()
                                 .execution_options(populate_existing=True)).all()
        locked_orders = {order.order_no: order for order in orders}
        locked_preview = preview_order_import(session, tables, existing=existing, sections=sections, user=user, pool_id=pool_id)
        if (locked_preview["detail_errors"] or any(row["errors"] for row in locked_preview["rows"])
                or [row["action"] for row in locked_preview["rows"]] != [row["action"] for row in preview["rows"]]):
            raise Validation("导入期间订单状态发生变化，请重新预检", details={"preview": locked_preview})
        preview = locked_preview
    return preview, locked_orders


def _update_imported_order(
    session: Session, order: Order, *, number: str, record: dict[str, str], details: dict,
    note: str, operators: list[int] | None, custom_values: dict, account_fields: set[str],
    accounts: dict[int, Account], game_labels: dict, channel_labels: dict, user: CurrentUser,
) -> None:
    """校验账号资料未被改动后更新订单备注与自定义字段。"""
    snapshot = order.account_snapshot or {}
    account = accounts.get(order.account_id)
    mismatches = account_reference_mismatches(order, account, record, game_labels)
    if mismatches:
        raise Validation("更新订单的账号资料需在订单详情中处理", details={"order_no": number, "field": mismatches[0]})
    for key in ("channel_region", "bound_phone", "has_secondary", "account_description"):
        current = getattr(account, key, None) if account else snapshot.get(key)
        accepted = {current}
        if key == "channel_region":
            if snapshot.get(key) == current:
                accepted.add(snapshot.get("channel_region_label"))
            accepted.add(channel_labels.get(current))
        if key in details and details[key] not in accepted:
            raise Validation("更新订单的账号资料需在订单详情中处理", details={"order_no": number, "field": key})
    for key in account_fields:
        current_extras = (account.form_extra or {}) if account else (snapshot.get("extra_values") or {})
        if custom_values[key] != current_extras.get(key):
            raise Validation("更新订单的账号资料需在订单详情中处理", details={"order_no": number, "field": key})
        custom_values.pop(key)
    changes = {}
    if note:
        changes["note"] = note
    if custom_values or operators is not None:
        changes["form_extra"] = {**(order.form_extra or {}), **custom_values}
        if operators is not None:
            changes["form_extra"]["business_responsible_ids"] = operators
    if changes:
        update_order(session, order.id, actor=user.username, user=user, **changes)


def _create_imported_order(
    session: Session, *, number: str, record: dict[str, str], details: dict, note: str,
    operators: list[int] | None, custom_values: dict, account_fields: set[str],
    user: CurrentUser, inventory_mode: bool, pool_id: int | None, counts: _ImportCounts,
) -> None:
    """按主表创建订单、库存与历史资金，并累加写入计数。"""
    account = record.get("游戏账号/产品", "").strip()
    game_type = record.get("游戏类型", "").strip()
    snapshot_extra = {key: details[key] for key in ("channel_region", "bound_phone", "has_secondary", "account_description") if key in details}
    if game_type or snapshot_extra.get("channel_region"):
        game_type, channel = resolve_new_account_references(session, game_type, snapshot_extra.get("channel_region"))
        if channel:
            snapshot_extra["channel_region"] = channel
    snapshot = {
        **({"game_account": account} if account else {}),
        **({"game_type": game_type} if game_type else {}),
        **snapshot_extra,
    } if account or game_type or snapshot_extra or account_fields else None
    if operators is not None:
        custom_values["business_responsible_ids"] = operators
    source_reference = ({key: record[key].strip() for key in ("库存编号", "业务模式", "库存状态")
                         if record.get(key, "").strip()} if PRICE_COLUMNS.intersection(record) else {})
    entry_time = inventory_entry_time(record)
    order = create_order(session, order_type=number[:2], trade_date=entry_time.date() if entry_time else date.today(),
                         account_snapshot=snapshot, actor=user.username, note=note or None, user=user,
                         imported_order_no=number, bind_inventory=False,
                         historical_import_reference=source_reference or None,
                         form_extra=custom_values or None)
    finance = historical_finance(record, number[:2])
    created_account = None
    if inventory_mode:
        created_account = create_order_inventory(session, order, record, actor=user.username,
                                                 finance=finance, existing_order=False)
        counts.inventories_created += 1
    if finance is not None and finance.has_postings:
        event_count, flow_count, rebate_count = create_historical_finance(
            session, order, record, finance, user=user, inventory_operators=operators, pool_id=require_pool_id(pool_id),
        )
        counts.auto_events += event_count
        counts.auto_flows += flow_count
        counts.auto_rebates += rebate_count
    if created_account is not None and finance is not None and finance.buy_on is not None:
        created_account.buy_date = finance.buy_on
    counts.created += 1


def _import_detail_sections(
    session: Session, tables: dict[str, ImportTable], records: list[dict[str, str]],
    actions: dict[str, str], sections: set[str], user: CurrentUser, counts: _ImportCounts,
) -> tuple[int, int, int, int, int, int, list[dict[str, str]]]:
    """按返点 → 事件 → 资金顺序导入明细，返回汇总计数与改号清单。"""
    # 返点服务会生成对应事件与流水，先恢复来源凭证，再匹配文件中的事件和流水。
    batch = prepare_cashflows(session, tables, records, actions, user) if "cashflows" in sections else None
    rebate_created, rebate_updated = counts.auto_rebates, 0
    if "rebates" in sections:
        detail_rebates, rebate_updated = import_rebates(session, tables, records, actions, user,
                                                        include_events="events" in sections, include_cashflows="cashflows" in sections)
        rebate_created += detail_rebates
    events_created, events_matched = counts.auto_events, 0
    deferred_events: set[str] = set()
    if "events" in sections:
        detail_events, events_matched, deferred_events = import_events(session, tables, records, actions, user,
                                                                      include_cashflows="cashflows" in sections)
        events_created += detail_events
    flow_created, flow_matched = counts.auto_flows, 0
    flow_renumbered: list[dict[str, str]] = []
    if "cashflows" in sections:
        detail_flows, flow_matched, flow_renumbered = import_cashflows(session, tables, records, actions, user,
                                                                     deferred_events=deferred_events, batch=batch)
        flow_created += detail_flows
    return rebate_created, rebate_updated, events_created, events_matched, flow_created, flow_matched, flow_renumbered


def _execute_order_import(
    session: Session, tables: dict[str, ImportTable], *, existing: str,
    sections: set[str], user: CurrentUser, locked_numbers: set[str], generated: bool = False, pool_id: int | None = None,
) -> dict:
    records = [dict(zip(tables["main"].headers, row.values)) for row in tables["main"].rows]
    preview, locked_orders = _assert_import_ready(
        session, tables, existing=existing, sections=sections, user=user,
        locked_numbers=locked_numbers, generated=generated, pool_id=pool_id, records=records,
    )
    actions = {row["order_no"]: row["action"] for row in preview["rows"]}
    detail_values = read_details(session, tables, records, actions, user) if "details" in sections else {}
    custom_columns = configured_order_columns(session)
    game_labels, channel_labels = game_reference_labels(session)
    account_ids = {order.account_id for number, order in locked_orders.items()
                   if actions.get(number) == "update" and order.account_id is not None}
    accounts = {account.id: account for account in session.scalars(
        select(Account).where(Account.id.in_(account_ids)).options(
            defer(Account.secondary_images), defer(Account.wallet_realname_images), defer(Account.account_images),
        ).execution_options(populate_existing=True)
    )} if account_ids else {}
    resolved_operators: dict[str, list[int] | None] = {}
    counts = _ImportCounts()
    inventory_mode = imports_inventory(tables["main"].headers)
    for result, record in sorted(zip(preview["rows"], records, strict=True), key=lambda item: item[0]["order_no"]):
        number = result["order_no"]
        if result["action"] == "skip":
            counts.skipped += 1
            continue
        if result["action"] == "inventory":
            order = locked_orders.get(number)
            if order is None:
                raise Validation("订单状态已变化，请重新预检", details={"order_no": number})
            create_order_inventory(session, order, record, actor=user.username,
                                   finance=historical_finance(record, number[:2]), existing_order=True)
            counts.inventories_created += 1
            continue
        details = detail_values.get(number, {})
        main_note = record.get("订单备注", "").strip()
        detail_note = str(details.get("note") or "")
        if main_note and detail_note and main_note != detail_note:
            raise Validation("主订单与详情中的订单备注不一致", details={"order_no": number})
        note = main_note or detail_note
        operator_text = record.get("入库操作人", "").strip()
        if operator_text not in resolved_operators:
            resolved_operators[operator_text] = resolve_operators(
                session, operator_text, {"sheet": result["sheet"], "row": result["row"]},
            )
        operators = resolved_operators[operator_text]
        order = locked_orders.get(number) if result["action"] == "update" else None
        custom_values, account_fields = read_custom_order_values(record, number[:2], custom_columns, existing_order=order)
        if operators is not None and result["action"] == "update":
            validate_business_responsible(session, order_type_code=number[:2], values={"business_responsible_ids": operators})
        if result["action"] == "update":
            if order is None:
                raise Validation("订单状态已变化，请重新预检", details={"order_no": number})
            _update_imported_order(
                session, order, number=number, record=record, details=details, note=note,
                operators=operators, custom_values=custom_values, account_fields=account_fields,
                accounts=accounts, game_labels=game_labels, channel_labels=channel_labels, user=user,
            )
            counts.updated += 1
            continue
        _create_imported_order(
            session, number=number, record=record, details=details, note=note,
            operators=operators, custom_values=custom_values, account_fields=account_fields,
            user=user, inventory_mode=inventory_mode, pool_id=pool_id, counts=counts,
        )
    rebate_created, rebate_updated, events_created, events_matched, flow_created, flow_matched, flow_renumbered = _import_detail_sections(
        session, tables, records, actions, sections, user, counts,
    )
    session.flush()
    return counts.as_dict(
        preview["rows"], flow_renumbered, rebate_created, rebate_updated,
        events_created, events_matched, flow_created, flow_matched,
    )
