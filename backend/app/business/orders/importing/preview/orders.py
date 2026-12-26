"""订单导入只读预检：校验主表、资金生成条件与明细。"""
from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache

from sqlalchemy.orm import Session

from app.business.orders.exporting.columns import ORDER_DETAIL_EXPORT_COLUMNS
from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser, PERM_FINANCE_ORDER_EVENT_POST, PERM_ORDER_EVENT_POST, PERM_ORDER_UPDATE
from app.domain.enums import CONSIGNMENT_ORDER_TYPE
from app.shared.numbering import ORDER_NUMBER_PATTERN, match_sequence_number
from app.shared.forms.form_field_rules import validate_business_responsible
from app.settings.auth.order_ownership import require_order_owner
from app.settings.field_definitions.classification import BUSINESS_CLASSIFICATION
from app.settings.lists.export_labels import COLUMN_VALUE_LABELS

from app.business.orders.importing.references.account_reference import account_reference_mismatches
from app.business.orders.importing.parsing.custom_columns import configured_order_columns, read_custom_order_values
from app.business.orders.importing.references.operator_reference import resolve_operators
from app.business.orders.importing.parsing.ledger_finance import FINANCE_COLUMNS, FINANCE_TRIGGER_COLUMNS, historical_finance
from app.business.orders.importing.field_definitions import POSTING_OPERATOR_COLUMNS
from ..inventory import imports_inventory, inventory_entry_time, stock_number, verify_existing_order
from app.business.orders.importing.references.ledger_reference import reference_errors, reference_labels
from app.business.orders.importing.parsing.parser import ImportRow, ImportTable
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


@dataclass
class _Validators:
    """单次预检内使用带缓存的引用与权限校验器。"""
    operator_error: Callable[[str, str, bool], str | None]
    resolve_reference: Callable[[str, str | None], tuple[str, str | None]]
    reference_error: Callable[[str, str | None], str | None]
    finance_pool: Callable[[], tuple[str | None, str | None]]
    sale_operator_error: Callable[[str], str | None]


@dataclass
class _PreviewContext:
    session: Session
    user: CurrentUser
    existing: str
    sections: set[str]
    data: object
    validators: _Validators
    numbering_token: str | None
    custom_columns: object
    frequency: Counter
    ledger_labels: dict
    update_only_fields: frozenset[str]
    finance_mode: bool
    inventory_mode: bool
    has_financial_details: bool


def _build_validators(session: Session, user: CurrentUser, pool_id: int | None) -> _Validators:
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

    return _Validators(operator_error, resolve_reference, reference_error, finance_pool, sale_operator_error)


def _check_row_basics(
    ctx: _PreviewContext, record: dict, number: str, match, action: str,
    errors: list[str], warnings: list[str],
) -> str:
    """校验行类型、编号、权限与只读字段，并返回最终处理动作。"""
    if record.get("行类型", "").strip() not in {"", "明细", "ITEM"}:
        errors.append("仅支持导入订单明细行")
    if not match:
        errors.append("订单号应为 HS、TH 或 DG 加至少四位数字，且编号不能为零")
    if ctx.frequency[number] > 1:
        errors.append("文件中订单号重复")
    if ctx.numbering_token and number in ctx.data.all_existing:
        errors.append("自动生成的订单号已被占用，请重新预检")
    if number in ctx.data.all_existing and number not in ctx.data.visible_existing:
        errors.append("订单编号冲突或无权处理")
    elif number in ctx.data.all_existing and ctx.existing in {"update", "inventory"} and not ctx.user.has(PERM_ORDER_UPDATE):
        errors.append("当前角色无权更新订单")

    action = ctx.existing if number in ctx.data.visible_existing else "create"
    if ctx.existing == "inventory" and number not in ctx.data.visible_existing:
        errors.append("补库存只处理已有订单")
        action = "skip"
    order = ctx.data.visible_orders.get(number) if ctx.existing == "inventory" else None
    if action == "inventory" and order and order.account_id is not None:
        account = ctx.data.existing_accounts.get(order.account_id)
        requested_number = record.get("库存编号", "").strip().upper()
        if account is None or (requested_number and account.stock_no != requested_number):
            errors.append("订单已关联其他库存，不能重复补库存")
        action = "skip"
    if ctx.update_only_fields and action != "update":
        errors.append(f"以下只读字段仅可用于更新已有订单：{'、'.join(sorted(ctx.update_only_fields))}")
    return action


def _check_row_fields(
    ctx: _PreviewContext, record: dict, number: str, match, action: str,
    errors: list[str], warnings: list[str],
) -> None:
    """校验业务类型、操作人、自定义列、引用一致性与不支持字段。"""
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
    if action == "skip":
        return
    custom_labels: set[str] = set()
    if match and action != "inventory":
        error = ctx.validators.operator_error(match.group(1), record.get("入库操作人", "").strip(), action == "create")
        if error is not None:
            errors.append(error)
        custom_labels = {label for code, label in ctx.custom_columns if code == match.group(1)}
        try:
            read_custom_order_values(
                record, match.group(1), ctx.custom_columns,
                existing_order=ctx.data.visible_orders.get(number) if action == "update" else None,
            )
        except Validation as exc:
            errors.append(exc.message)
    if action == "update" and number in ctx.data.visible_orders:
        current_order = ctx.data.visible_orders[number]
        current_account = ctx.data.existing_accounts.get(current_order.account_id)
        for column in account_reference_mismatches(current_order, current_account, record, ctx.data.game_labels):
            errors.append(f"{column}与当前账号资料不一致，请在订单详情中修改")
    readonly_labels = ctx.ledger_labels if action == "update" and number in ctx.data.references else set()
    if readonly_labels:
        reference_record = record
        if ctx.data.visible_orders[number].account_id is None and record.get("入库时间", "").strip():
            reference_record = {**record, "入库时间": ""}
            warnings.append("已有订单未关联库存，入库时间仅供参考，不会修改订单日期")
        errors.extend(reference_errors(reference_record, ctx.data.references[number]))
    accepted_finance = FINANCE_COLUMNS | {"业务模式", "库存编号", "库存状态"} if ctx.finance_mode else frozenset()
    ignored_display_fields = {"在手时间"} if action == "update" else set()
    unsupported = [
        key for key, value in record.items()
        if key not in _MASTER_FIELDS and key not in ignored_display_fields and key not in _DETAIL_FIELDS
        and key not in custom_labels and key not in readonly_labels and key not in accepted_finance and value.strip()
    ]
    if unsupported:
        errors.append(f"暂不能安全导入的字段：{'、'.join(unsupported)}")


def _check_row_inventory(
    ctx: _PreviewContext, record: dict, action: str,
    errors: list[str], warnings: list[str],
) -> None:
    """校验库存编号与补库存提示。"""
    if not (ctx.inventory_mode and action in {"create", "inventory"}):
        return
    try:
        number_value = stock_number(record)
        if number_value and ctx.data.stock_frequencies[number_value] > 1:
            errors.append("文件中库存编号重复")
        if number_value and number_value in ctx.data.existing_stock_numbers:
            errors.append("库存编号已存在，不能重复导入")
        if action == "inventory" and inventory_entry_time(record) is None:
            warnings.append("未填写入库时间，将使用订单创建时间")
    except Validation as exc:
        errors.append(exc.message)
    warnings.append("将创建库存并自动判断在库或出库状态" if action == "create" else "将为已有订单补库存，不重复生成订单、事件或流水")


def _check_row_finance(
    ctx: _PreviewContext, record: dict, match, action: str,
    errors: list[str], warnings: list[str],
) -> dict | None:
    """校验主表历史资金生成条件，返回解析出的资金明细或 None。"""
    if not (match and ctx.finance_mode):
        return None
    try:
        finance = historical_finance(record, match.group(1))
    except Validation as exc:
        errors.append(exc.message)
        return None
    if finance is None:
        return None
    if action == "inventory" and finance.postings:
        errors.append("补库存不导入资金收支或返点，请清空收入、支出、买号返点和卖号返点")
    if finance.has_rebates and not ctx.user.has(PERM_ORDER_EVENT_POST):
        errors.append("当前角色无权登记返点")
    if action == "update":
        errors.append("已有订单不能通过主表重复生成资金流水，请跳过或使用资金明细核对")
    if action != "inventory" and ctx.has_financial_details:
        errors.append("主表自动生成流水不能与操作、资金或返点明细同时导入")
    if record.get("售卖操作人", "").strip() and finance.sale_on is None:
        errors.append("填写售卖操作人时须填写售卖时间，回收和提号还须填写售出金额")
    for label in ("售卖操作人", *POSTING_OPERATOR_COLUMNS):
        operator_error_value = ctx.validators.sale_operator_error(record.get(label, ""))
        if operator_error_value is not None:
            errors.append(f"{label}：{operator_error_value}")
    if action != "inventory" and finance.sale_on is not None and not ctx.user.can_change_action("SELL"):
        errors.append("当前角色无权登记售出")
    if action != "inventory" and finance.has_postings:
        pool_name, pool_error = ctx.validators.finance_pool()
        if pool_error:
            errors.append(pool_error)
        else:
            warnings.append(f"将使用所选资金账户 {pool_name} 生成历史订单事件和资金流水")
    if action != "inventory" and match.group(1) == CONSIGNMENT_ORDER_TYPE and finance.sale_on is not None:
        warnings.append("代挂按代挂利润登记收入，售出金额只记录售出事件")
    return finance


def _preview_single_row(ctx: _PreviewContext, source: ImportRow, record: dict, number: str) -> dict:
    """逐行汇总主表预检的错误与提示。"""
    errors: list[str] = []
    warnings: list[str] = []
    match = match_sequence_number(ORDER_NUMBER_PATTERN, number)
    action = _check_row_basics(ctx, record, number, match, "create", errors, warnings)
    _check_row_fields(ctx, record, number, match, action, errors, warnings)
    _check_row_inventory(ctx, record, action, errors, warnings)
    finance = _check_row_finance(ctx, record, match, action, errors, warnings)
    if action == "inventory" and number in ctx.data.visible_orders:
        order = ctx.data.visible_orders[number]
        try:
            game_value = record.get("游戏类型", "").strip()
            resolved_game = ctx.validators.resolve_reference(game_value, None)[0] if game_value else None
            verify_existing_order(
                order, record, finance, ctx.data.events_by_order.get(order.id, []),
                ctx.data.consignment_income.get(order.id, 0), resolved_game or None,
            )
        except Validation as exc:
            errors.append(exc.message)
    warnings.extend(detail_import_warnings(ctx.sections, action))
    for column in _SUMMARY_COLUMNS:
        if finance is None and record.get(column, "").strip():
            warnings.append(f"{column}是汇总值，不能直接作为资金明细导入")
    return {
        "sheet": source.sheet,
        "row": source.row,
        "order_no": number,
        "stock_no": record.get("库存编号") or None,
        "action": "error" if errors else action,
        "errors": errors,
        "warnings": warnings,
    }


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

    records = [dict(zip(main.headers, row.values)) for row in main.rows]
    custom_columns = configured_order_columns(session)
    numbers = [record["订单号"].strip().upper() for record in records]
    frequency = Counter(numbers)
    ledger_labels = reference_labels()
    data = load_preview_data(
        session, records, numbers, existing=existing, inventory_mode=inventory_mode,
        ledger_labels=ledger_labels, user=user,
    )
    ctx = _PreviewContext(
        session=session, user=user, existing=existing, sections=sections, data=data,
        validators=_build_validators(session, user, pool_id), numbering_token=numbering_token,
        custom_columns=custom_columns, frequency=frequency, ledger_labels=ledger_labels,
        update_only_fields=update_only_fields, finance_mode=finance_mode,
        inventory_mode=inventory_mode, has_financial_details=has_financial_details,
    )
    results = [
        _preview_single_row(ctx, source, record, number)
        for source, record, number in zip(main.rows, records, numbers)
    ]

    # 新订单归导入人，表格里的入库操作人只记录业务参与。更新旧单不改归属。
    new_rows = [row for row in results if row["action"] == "create"]
    if new_rows:
        try:
            require_order_owner(session, user.id, lock=False)
        except Validation as exc:
            for row in new_rows:
                row["errors"].append(exc.message)
                row["action"] = "error"

    available, detail_errors, detail_values, actions = preview_details(
        session, tables, records, results, sections, frequency, user,
    )
    _validate_new_references(results, records, detail_values, ctx.validators.reference_error)
    if inventory_mode:
        validate_inventory_duplicates(session, results, records, ctx.validators.resolve_reference)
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
