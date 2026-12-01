"""Excel 分组表头布局与文本单元格写入。"""
from __future__ import annotations

from typing import Any

from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.worksheet import Worksheet

_HEADER_FONT = Font(color="FFFFFF", bold=True, size=10)
_HEADER_ALIGN = Alignment(horizontal="center", vertical="center", wrap_text=True)
_GROUP_FILL = PatternFill("solid", fgColor="2E75B6")
_SUBGROUP_FILL = PatternFill("solid", fgColor="5B9BD5")


def _literal_cell(sheet: Worksheet, *, row: int, column: int, value: Any):
    cell = sheet.cell(row=row, column=column, value=value)
    # openpyxl 默认把 '=' 开头的字符串标成公式；业务输入应保持原始文本。
    if isinstance(value, str) and cell.data_type == "f":
        cell.data_type = "s"
    return cell


def _style_group_cell(cell: WriteOnlyCell[Any], fill: PatternFill) -> None:
    cell.fill = fill
    cell.font = _HEADER_FONT
    cell.alignment = _HEADER_ALIGN


def _write_group_rows(
    sheet: Worksheet,
    groups: list[str],
    subgroups: list[str],
    *,
    has_sub_row: bool,
) -> None:
    """写一级（第 1 行）与二级（第 2 行）分组表头，按连续同组做横向合并。

    `has_sub_row` 为 False 时只有一级分组，第 2 行留给列名，不得占用。

    - 一级块内**存在二级分组**时：第 1 行整块合并，第 2 行按二级分块合并；
      块内没有二级的列（如有）在第 2 行留空，归属由上一行的合并区表达。
    - 一级块内**不存在二级分组**时：第 1 行整块合并显示组名，第 2 行同范围留空，
      让所有列的表头高度一致（列名统一在最后一行）。
    """
    total = len(groups)
    start = 0
    for index in range(1, total + 1):
        is_last = index == total
        if not is_last and groups[index] == groups[start]:
            continue

        name = groups[start]
        block_has_sub = has_sub_row and any(
            subgroups[position] for position in range(start, index)
        )

        if name:
            if index - start > 1:
                sheet.merge_cells(
                    start_row=1, start_column=start + 1, end_row=1, end_column=index
                )
            # 无二级时第 2 行留空但同样合并，保证表头区视觉连续
            if has_sub_row and not block_has_sub and index - start > 1:
                sheet.merge_cells(
                    start_row=2, start_column=start + 1, end_row=2, end_column=index
                )
            _style_group_cell(_literal_cell(sheet, row=1, column=start + 1, value=name), _GROUP_FILL)

        if block_has_sub:
            sub_start = start
            for position in range(start + 1, index + 1):
                if position == index or subgroups[position] != subgroups[sub_start]:
                    sub_name = subgroups[sub_start]
                    if sub_name:
                        if position - sub_start > 1:
                            sheet.merge_cells(
                                start_row=2,
                                start_column=sub_start + 1,
                                end_row=2,
                                end_column=position,
                            )
                        _style_group_cell(
                            _literal_cell(sheet, row=2, column=sub_start + 1, value=sub_name),
                            _SUBGROUP_FILL,
                        )
                    sub_start = position

        start = index


