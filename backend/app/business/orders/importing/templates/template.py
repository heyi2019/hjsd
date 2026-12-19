"""生成订单导入使用的空白模板。"""
from __future__ import annotations

from collections.abc import Sequence

from openpyxl.styles import Font, PatternFill, Protection
from openpyxl.utils import get_column_letter
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation

from app.business.orders.exporting.columns import (
    CASHFLOW_EXPORT_COLUMNS, DETAIL_COLUMNS_MOVED_TO_SHEETS,
    DETAIL_EXPORT_HEADER_GROUPS, DETAIL_EXPORT_SUB_GROUPS, ORDER_DETAIL_EXPORT_COLUMNS,
    ORDER_EVENT_EXPORT_COLUMNS, REBATE_EXPORT_COLUMNS,
)
from app.core.errors import Validation
from app.domain.enums import AccountingAttribute
from app.settings.lists.xlsx import new_workbook, write_sheet, xlsx_bytes
from app.business.orders.importing.parsing.parser import MAX_COLUMNS, MAX_ROWS, REFERENCE_HEADER
from app.business.orders.importing.templates.template_choices import main_choices
from app.business.orders.importing.templates.template_mapping import template_rules
from app.business.orders.importing.field_definitions import MAIN_FIELDS, MAIN_FIELD_GROUPS, MAIN_FIELD_EXAMPLES


def _write_main_sheet(workbook, games: Sequence[str], operators: Sequence[str]) -> None:
    columns = [("reference", REFERENCE_HEADER, True), *[(key, label, True) for key, label in MAIN_FIELDS]]
    groups = dict(MAIN_FIELD_GROUPS)
    groups["reference"] = "填写说明"
    sheet = write_sheet(workbook, title="主订单信息", rows=[], columns=columns, header_groups=groups)
    operator = operators[0] if operators else "选择操作人"
    examples = tuple(MAIN_FIELD_EXAMPLES[label].format(
        game=games[0] if games else "选择游戏", operator=operator,
    ) for _, label in MAIN_FIELDS)
    sheet.column_dimensions["A"].width = 38
    for row, ((_, label), value) in enumerate(zip(MAIN_FIELDS, examples, strict=True), 3):
        cell = sheet.cell(row, 1, f"{label}：{value}")
        cell.fill = PatternFill("solid", fgColor="EAF2FF")
        cell.font = Font(color="305680")
    unlocked = Protection(locked=False)
    for col, (key, label) in enumerate(MAIN_FIELDS, 2):
        dimension = sheet.column_dimensions[get_column_letter(col)]
        # 给表头筛选按钮留出空间，避免遮住末尾的汉字。
        dimension.width += 4
        dimension.protection = unlocked
        if key == "account_game_account":
            dimension.number_format = "@"
        if label.endswith("时间"):
            dimension.width = 23
        for row in range(3, len(examples) + 3):
            cell = sheet.cell(row, col)
            cell.protection = unlocked
            cell.number_format = dimension.number_format
    headers = {label: index for index, (_, label) in enumerate(MAIN_FIELDS, 2)}
    type_col = get_column_letter(headers["业务类型"])
    for label, kind in (("回收价", "回收"), ("提号价", "提号"), ("代挂利润", "代挂")):
        col = get_column_letter(headers[label])
        formula = f'OR({col}3="",AND(${type_col}3="{kind}",ISNUMBER({col}3),{col}3>=0))'
        validation = DataValidation(type="custom", formula1=formula, allow_blank=True,
                                    showErrorMessage=True, errorStyle="stop", errorTitle="业务类型不匹配",
                                    error=f"{label}仅{kind}订单可填，请填写不小于零的金额，其他类型留空。")
        sheet.add_data_validation(validation)
        validation.add(f"{col}3:{col}{MAX_ROWS + 2}")
    sheet.freeze_panes = "B3"
    sheet.auto_filter.ref = f"B2:{get_column_letter(len(columns))}{MAX_ROWS + 2}"
    sheet.protection.sheet = True
    sheet.protection.autoFilter = False


def build_order_import_template(sections: set[str], *, mapping: str = "", pool_codes: Sequence[str] = (),
                                operators: Sequence[str] = (), games: Sequence[str] = ()) -> bytes:
    if unknown := sections - {"details", "events", "cashflows", "rebates"}:
        raise Validation("导入明细类型无效", details={"sections": sorted(unknown)})
    workbook = new_workbook()
    _write_main_sheet(workbook, games, operators)
    if "details" in sections:
        write_sheet(
            workbook, title="详情信息", rows=[],
            columns=[("order_no", "主表行号", True), *[column for column in ORDER_DETAIL_EXPORT_COLUMNS if column[0] not in DETAIL_COLUMNS_MOVED_TO_SHEETS]],
            header_groups={key: value for key, value in DETAIL_EXPORT_HEADER_GROUPS.items() if key not in DETAIL_COLUMNS_MOVED_TO_SHEETS},
            sub_header_groups=DETAIL_EXPORT_SUB_GROUPS,
        )
    for key, title, definitions in (
        ("events", "操作明细", ORDER_EVENT_EXPORT_COLUMNS),
        ("cashflows", "资金明细", CASHFLOW_EXPORT_COLUMNS),
        ("rebates", "返点明细", REBATE_EXPORT_COLUMNS),
    ):
        if key in sections:
            write_sheet(workbook, title=title, rows=[], columns=[(key, "主表行号" if key == "order_no" else label, visible) for key, label, visible in definitions])
    choices = {
        "主订单信息": main_choices(operators, games),
        "详情信息": {"有无二次": ["有", "无"]},
        "操作明细": {"动作": ["买入", "售出", "交付", "取消", "运营", "返点"],
                     "运营动作": ["寄售", "下架", "更新图片", "更新描述"],
                     "结算方式": ["全款"], "交付方向": ["买号", "卖号"],
                     "金额归属": ["本金", "利润", "总额"], "已过账": ["是"],
                     "资金账户编码": pool_codes, "操作人": operators},
        "资金明细": {"方向": ["收入", "支出"], "资金账户编码": pool_codes,
                     "核算属性": [value for value in AccountingAttribute.values() if value != "REVERSAL"],
                     "来源类型": ["MANUAL", "ORDER_EVENT"], "操作人": operators},
        "返点明细": {"返点类型": ["买号返点", "卖号返点"], "返点状态": ["ACTIVE"], "资金账户编码": pool_codes,
                     "操作人": operators},
    }
    options = workbook["主订单信息"]
    for sheet_name, fields in choices.items():
        if sheet_name not in workbook:
            continue
        sheet = workbook[sheet_name]
        header_row = 3 if sheet_name == "详情信息" else 2 if sheet_name == "主订单信息" else 1
        headers = {cell.value: cell.column for cell in sheet[header_row]}
        for label, values in fields.items():
            values = list(dict.fromkeys(value for value in values if value))
            if label not in headers or not values:
                continue
            option_column = options.max_column + 1
            first_row = 3
            if option_column > MAX_COLUMNS or len(values) > MAX_ROWS:
                raise Validation("模板下拉选项超过工作表容量")
            options.cell(row=2, column=option_column, value=f"__import_options_{option_column}__")
            options.column_dimensions[get_column_letter(option_column)].hidden = True
            for row, value in enumerate(values, first_row):
                options.cell(row=row, column=option_column, value=value)
            name = f"import_options_{option_column}"
            letter = get_column_letter(option_column)
            workbook.defined_names.add(DefinedName(
                name, attr_text=f"'{options.title}'!${letter}${first_row}:${letter}${first_row + len(values) - 1}",
            ))
            validation = DataValidation(
                type="list", formula1=name, allow_blank=label not in {"业务类型", "入库操作人"}, showDropDown=False,
                showErrorMessage=True, errorStyle="stop", errorTitle="选项无效",
                error=f"{label}请从下拉列表中选择。",
            )
            sheet.add_data_validation(validation)
            col = get_column_letter(headers[label])
            validation.add(f"{col}{header_row + 1}:{col}{header_row + MAX_ROWS}")
    aliases, _ = template_rules(mapping)
    for index, (_, label) in enumerate(MAIN_FIELDS, 2):
        if label in aliases:
            options.cell(2, index).value = aliases[label]
    return xlsx_bytes(workbook)
