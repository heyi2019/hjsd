"""订单导入只读预检：校验主表、资金生成条件与明细。"""
from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from functools import lru_cache

from sqlalchemy.orm import Session

from app.business.orders.exporting.columns import ORDER_DETAIL_EXPORT_COLUMNS
from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser, PERM_FINANCE_ORDER_EVENT_POST, PERM_ORDER_EVENT_POST, PERM_ORDER_UPDATE
from app.domain.enums import CONSIGNMENT_ORDER_TYPE
from app.shared.numbering import ORDER_NUMBER_PATTERN, match_sequence_number
from app.shared.forms.form_field_rules import validate_business_responsible
from app.settings.field_definitions.classification import BUSINESS_CLASSIFICATION
from app.settings.lists.export_labels import COLUMN_VALUE_LABELS

from app.business.orders.importing.references.account_reference import account_reference_mismatches
from app.business.orders.importing.parsing.custom_columns import configured_order_columns, read_custom_order_values
from app.business.orders.importing.references.operator_reference import resolve_operators
from app.business.orders.importing.parsing.ledger_finance import FINANCE_COLUMNS, FINANCE_TRIGGER_COLUMNS, historical_finance
from app.business.orders.importing.field_definitions import POSTING_OPERATOR_COLUMNS
from ..inventory import imports_inventory, inventory_entry_time, stock_number, verify_existing_order
from app.business.orders.importing.references.ledger_reference import reference_errors, reference_labels
from app.business.orders.importing.parsing.parser import ImportTable
from ..number_reservations import prepare_template_numbers
from .data import load_preview_data
from .details import SECTION_LABELS, detail_import_warnings, preview_details
from .financial import validate_financial_details
from .inventory import validate_inventory_duplicates
from app.business.orders.importing.references.reference_codes import resolve_new_account_references
from app.settings.field_definitions.pools import assert_pool_usable, require_pool_id

_SUMMARY_COLUMNS = ("成本", "售出金额", "利润")
_SECTIONS = frozenset(SECTION_LABELS)
_MASTER_FIELDS = frozenset({"行类型", "订单号", "业务类型", "游戏账号/产品", "游戏类型", "订单备注", "入库操作人", "入库时间"})
_UPDATE_ONLY_FIELDS = frozenset({"业务操作人", "在手时间", "出库时间", "利润"})
_DETAIL_FIELDS = frozenset(label for _key, label, _visible in ORDER_DETAIL_EXPORT_COLUMNS)


def preview_order_import(
    session: Session,
    tables: dict[str, ImportTable],
    *,
    existing: str,
    sections: set[str],
    user: CurrentUser,
    pool_id: int | None = None,
) -> dict:
    if existing not in {"skip", "update", "inventory"} or sections - _SECTIONS:
        raise Validation("导入选项无效")
    if existing == "inventory" and "订单号" not in tables["main"].headers:
        raise Validation("已有订单补库存需要提供订单号，请使用已有订单台账")
    tables, numbering_token = prepare_template_numbers(session, tables, sections, existing=existing, pool_id=pool_id)
    has_financial_details = any(
        key not in tables or tables[key].rows for key in sections & {"events", "cashflows", "rebates"}
    )
    main = tables["main"]
    update_only_fields = _UPDATE_ONLY_FIELDS.intersection(main.headers)
    finance_mode = bool(FINANCE_TRIGGER_COLUMNS.intersection(main.headers))
    inventory_mode = imports_inventory(main.headers)
    if existing == "inventory" and (not inventory_mode or sections):
        raise Validation("补库存须使用包含库存列和价格列的主表，不能同时选择明细")
    if "订单号" not in main.headers:
        raise Validation("主订单信息缺少订单号列")
    if not main.rows:
        raise Validation("导入文件没有订单数据")

    @lru_cache(maxsize=None)
    def operator_error(order_type: str, raw: str, creating: bool) -> str | None:
        try:
            operators = resolve_operators(session, raw, {})
            if creating or operators is not None:
                validate_business_responsible(session, order_type_code=order_type, values={"business_responsible_ids": operators})
        except Validation as exc:
            return exc.message
        return None

    @lru_cache(maxsize=None)
    def resolve_reference(game_type: str, channel: str | None) -> tuple[str, str | None]:
        return resolve_new_account_references(session, game_type, channel)

    @lru_cache(maxsize=None)
    def reference_error(game_type: str, channel: str | None) -> str | None:
        try:
            resolve_reference(game_type, channel)
        except Validation as exc:
            return exc.message
        return None

    @lru_cache(maxsize=1)
    def finance_pool() -> tuple[str | None, str | None]:
        if not (user.has(PERM_ORDER_EVENT_POST) or user.has(PERM_FINANCE_ORDER_EVENT_POST)):
            return None, "当前角色无权登记订单资金流水"
        try:
            selected = require_pool_id(pool_id)
            if not user.can_see_pool(selected):
                return None, "当前用户无权使用所选资金账户"
            pool = assert_pool_usable(session, selected)
        except (Validation, NotFound) as exc:
            return None, exc.message
        return pool.name, None

    @lru_cache(maxsize=None)
    def sale_operator_error(raw: str) -> str | None:
        try:
            resolve_operators(session, raw, {})
        except Validation as exc:
            return exc.message
        return None

    records = [dict(zip(main.headers, row.values)) for row in main.rows]
    custom_columns = configured_order_columns(session)
    numbers = [record["订单号"].strip().upper() for record in records]
    frequency = Counter(numbers)
    ledger_labels = reference_labels()
    data = load_preview_data(
        session, records, numbers, existing=existing, inventory_mode=inventory_mode,
        ledger_labels=ledger_labels, user=user,
    )

    results = []
    for source, record, number in zip(main.rows, records, numbers):
        errors: list[str] = []
        warnings: list[str] = []
        if record.get("行类型", "").strip() not in {"", "明细", "ITEM"}:
            errors.append("仅支持导入订单明细行")
        match = match_sequence_number(ORDER_NUMBER_PATTERN, number)
        if not match:
            errors.append("订单号应为 HS、TH 或 DG 加至少四位数字，且编号不能为零")
        if frequency[number] > 1:
            errors.append("文件中订单号重复")
        if numbering_token and number in data.all_existing:
            errors.append("自动生成的订单号已被占用，请重新预检")
        if number in data.all_existing and number not in data.visible_existing:
            errors.append("订单编号冲突或无权处理")
        elif number in data.all_existing and existing in {"update", "inventory"} and not user.has(PERM_ORDER_UPDATE):
            errors.append("当前角色无权更新订单")

        action = existing if number in data.visible_existing else "create"
        if existing == "inventory" and number not in data.visible_existing:
            errors.append("补库存只处理已有订单")
            action = "skip"
        order = data.visible_orders.get(number) if existing == "inventory" else None
        if action == "inventory" and order and order.account_id is not None:
            account = data.existing_accounts.get(order.account_id)
            requested_number = record.get("库存编号", "").strip().upper()
            if account is None or (requested_number and account.stock_no != requested_number):
                errors.append("订单已关联其他库存，不能重复补库存")
            action = "skip"
        if update_only_fields and action != "update":
            errors.append(f"以下只读字段仅可用于更新已有订单：{'、'.join(sorted(update_only_fields))}")
        finance = None
        type_text = record.get("业务类型", "").strip()
        if type_text and match:
            code = match.group(1)
            business_type = BUSINESS_CLASSIFICATION[code]["business_type"]
            if type_text not in {code, business_type, COLUMN_VALUE_LABELS["inventory_type"][business_type]}:
                errors.append("业务类型与订单编号不一致")
        if action == "create" and not type_text:
            errors.append("新订单缺少业务类型")
        if action == "create":
            try:
                if inventory_entry_time(record) is None:
                    warnings.append("未填写入库时间，将使用订单创建时间作为订单日期和入库时间")
            except Validation as exc:
                errors.append(exc.message)
        if action != "skip":
            inventory_operator = record.get("入库操作人", "").strip()
            if match and action != "inventory":
                error = operator_error(match.group(1), inventory_operator, action == "create")
                if error is not None:
                    errors.append(error)
            custom_labels = {label for code, label in custom_columns if match and code == match.group(1)}
            if match and action != "inventory":
                try:
                    read_custom_order_values(record, match.group(1), custom_columns,
                                             existing_order=data.visible_orders.get(number) if action == "update" else None)
                except Validation as exc:
                    errors.append(exc.message)
            if action == "update" and number in data.visible_orders:
                current_order = data.visible_orders[number]
                current_account = data.existing_accounts.get(current_order.account_id)
                for column in account_reference_mismatches(current_order, current_account, record, data.game_labels):
                    errors.append(f"{column}与当前账号资料不一致，请在订单详情中修改")
            readonly_labels = ledger_labels if action == "update" and number in data.references else set()
            if readonly_labels:
                reference_record = record
                if data.visible_orders[number].account_id is None and record.get("入库时间", "").strip():
                    reference_record = {**record, "入库时间": ""}
                    warnings.append("已有订单未关联库存，入库时间仅供参考，不会修改订单日期")
                errors.extend(reference_errors(reference_record, data.references[number]))
            accepted_finance = FINANCE_COLUMNS | {"业务模式", "库存编号", "库存状态"} if finance_mode else frozenset()
            ignored_display_fields = {"在手时间"} if action == "update" else set()
            unsupported = [key for key, value in record.items() if key not in _MASTER_FIELDS and key not in ignored_display_fields and key not in _DETAIL_FIELDS and key not in custom_labels and key not in readonly_labels and key not in accepted_finance and value.strip()]
            if unsupported:
                errors.append(f"暂不能安全导入的字段：{'、'.join(unsupported)}")
            if inventory_mode and action in {"create", "inventory"}:
                try:
                    number_value = stock_number(record)
                    if number_value and data.stock_frequencies[number_value] > 1:
                        errors.append("文件中库存编号重复")
                    if number_value and number_value in data.existing_stock_numbers:
                        errors.append("库存编号已存在，不能重复导入")
                    if action == "inventory" and inventory_entry_time(record) is None:
                        warnings.append("未填写入库时间，将使用订单创建时间")
                except Validation as exc:
                    errors.append(exc.message)
                warnings.append("将创建库存并自动判断在库或出库状态" if action == "create" else "将为已有订单补库存，不重复生成订单、事件或流水")
            if match and finance_mode:
                try:
                    finance = historical_finance(record, match.group(1))
                except Validation as exc:
                    errors.append(exc.message)
                if finance is not None:
                    if action == "inventory" and finance.postings:
                        errors.append("补库存不导入资金收支或返点，请清空收入、支出、买号返点和卖号返点")
                    if finance.has_rebates and not user.has(PERM_ORDER_EVENT_POST):
                        errors.append("当前角色无权登记返点")
                    if action == "update":
                        errors.append("已有订单不能通过主表重复生成资金流水，请跳过或使用资金明细核对")
                    if action != "inventory" and has_financial_details:
                        errors.append("主表自动生成流水不能与操作、资金或返点明细同时导入")
                    if record.get("售卖操作人", "").strip() and finance.sale_on is None:
                        errors.append("填写售卖操作人时须填写售卖时间，回收和提号还须填写售出金额")
                    for label in ("售卖操作人", *POSTING_OPERATOR_COLUMNS):
                        operator_error_value = sale_operator_error(record.get(label, ""))
                        if operator_error_value is not None:
                            errors.append(f"{label}：{operator_error_value}")
                    if action != "inventory" and finance.sale_on is not None and not user.can_change_action("SELL"):
                        errors.append("当前角色无权登记售出")
                    if action != "inventory" and finance.has_postings:
                        pool_name, pool_error = finance_pool()
                        if pool_error:
                            errors.append(pool_error)
                        else:
                            warnings.append(f"将使用所选资金账户 {pool_name} 生成历史订单事件和资金流水")
                    if action != "inventory" and match.group(1) == CONSIGNMENT_ORDER_TYPE and finance.sale_on is not None:
                        warnings.append("代挂按代挂利润登记收入，售出金额只记录售出事件")
            if action == "inventory" and order:
                try:
                    game_value = record.get("游戏类型", "").strip()
                    resolved_game = resolve_reference(game_value, None)[0] if game_value else None
                    verify_existing_order(order, record, finance, data.events_by_order.get(order.id, []),
                                          data.consignment_income.get(order.id, 0), resolved_game or None)
                except Validation as exc:
                    errors.append(exc.message)
            warnings.extend(detail_import_warnings(sections, action))
            for column in _SUMMARY_COLUMNS:
                if finance is None and record.get(column, "").strip():
                    warnings.append(f"{column}是汇总值，不能直接作为资金明细导入")
        results.append({
            "sheet": source.sheet,
            "row": source.row,
            "order_no": number,
            "stock_no": record.get("库存编号") or None,
            "action": "error" if errors else action,
            "errors": errors,
            "warnings": warnings,
        })

    available, detail_errors, detail_values, actions = preview_details(
        session, tables, records, results, sections, frequency, user,
    )
    _validate_new_references(results, records, detail_values, reference_error)
    if inventory_mode:
        validate_inventory_duplicates(session, results, records, resolve_reference)
    validate_financial_details(session, user, tables, records, sections, actions, detail_errors)
    return {"numbering_token": numbering_token, "rows": results, "available_sections": available, "selected_sections": sorted(sections), "detail_errors": detail_errors}


def _validate_new_references(
    results: list[dict],
    records: list[dict],
    detail_values: dict,
    reference_error: Callable[[str, str | None], str | None],
) -> None:
    """按请求内缓存校验新订单的游戏和渠道引用。"""
    for result, record in zip(results, records, strict=True):
        if result["action"] != "create":
            continue
        game_type = record.get("游戏类型", "").strip()
        channel = detail_values.get(result["order_no"], {}).get("channel_region")
        if game_type or channel:
            error = reference_error(game_type, channel)
            if error is not None:
                result["errors"].append(error)
                result["action"] = "error"
