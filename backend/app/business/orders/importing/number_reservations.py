"""预排订单和库存编号，正式导入时锁定并推进序列。"""
from __future__ import annotations

from collections import Counter
from hashlib import sha256
from json import dumps

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.enums import SequenceKey
from app.domain.foundation import DocumentSequence
from app.settings.field_definitions.classification import BUSINESS_CLASSIFICATION
from app.settings.field_definitions.order_types import get_order_type_by_code

from app.business.orders.importing.parsing.ledger_finance import PRICE_COLUMNS
from app.business.orders.importing.parsing.parser import ImportRow, ImportTable
from app.business.orders.importing.templates.template_choices import ORDER_CODES, validate_main_choices


def reserve_order_numbers(session: Session, numbers: list[str]) -> None:
    """按类型稳定顺序锁序列；显式导入号码不让后续普通建单再次发出。"""
    grouped: dict[str, list[int]] = {}
    for number in numbers:
        grouped.setdefault(number[:2], []).append(int(number[2:]))
    for code in sorted(grouped):
        definition = get_order_type_by_code(session, code)
        if definition is None:
            raise Validation("业务类型不存在", details={"order_type": code})
        sequence = session.scalar(select(DocumentSequence).where(
            DocumentSequence.sequence_key == definition.sequence_key
        ).with_for_update().execution_options(populate_existing=True))
        if sequence is None or sequence.prefix != code:
            raise Validation("订单编号序列配置无效", details={"order_type": code})
        sequence.current_value = max(sequence.current_value, max(grouped[code]))
    session.flush()


def reserve_stock_numbers(session: Session, numbers: list[str]) -> None:
    """锁住库存序列并前移至显式导入号码之后，空号码由原编号器分配。"""
    sequence = session.scalar(select(DocumentSequence).where(
        DocumentSequence.sequence_key == SequenceKey.STOCK_NO.value,
    ).with_for_update().execution_options(populate_existing=True))
    if sequence is None or sequence.prefix != "KU_" or sequence.padding != 5:
        raise Validation("库存编号序列配置无效")
    if numbers:
        sequence.current_value = max(sequence.current_value, *(int(number[3:]) for number in numbers))
    session.flush()


def preview_token(tables: dict[str, ImportTable], sections: set[str], existing: str, pool_id: int | None = None) -> str:
    """逐行核对实际导入内容和预排编号，忽略工作簿格式与保存时间。"""
    digest = sha256()
    digest.update(dumps([existing, sorted(sections), pool_id]).encode())
    for key in ["main", *sorted(sections)]:
        table = tables.get(key)
        if table is None:
            continue
        digest.update(dumps([key, table.headers], ensure_ascii=False).encode())
        for row in table.rows:
            digest.update(dumps([row.sheet, row.row, row.values], ensure_ascii=False).encode())
    return digest.hexdigest()


def prepare_template_numbers(
    session: Session, tables: dict[str, ImportTable], sections: set[str], *, existing: str, pool_id: int | None = None,
) -> tuple[dict[str, ImportTable], str | None]:
    """按主表物理行建立关联。预检只读取序列，确认时再由导入事务锁定编号。"""
    main = tables["main"]
    if "订单号" in main.headers:
        return tables, None
    if "业务类型" not in main.headers:
        raise Validation("主订单信息缺少业务类型列", details={"field": "业务类型"})
    if "库存编号" in main.headers:
        raise Validation("新订单模板无需填写库存编号，请使用下载的模板")
    validate_main_choices(session, main)
    sequences = {item.sequence_key: item for item in session.scalars(
        select(DocumentSequence).where(DocumentSequence.sequence_key.in_(
            [SequenceKey.STOCK_NO.value, *(f"ORDER_{code}" for code in BUSINESS_CLASSIFICATION)]
        )).execution_options(populate_existing=True)
    )}
    offsets: Counter[str] = Counter()

    def number(key: str, prefix: str) -> str:
        seq = sequences.get(key)
        if not seq or seq.prefix != prefix:
            raise Validation("编号序列配置无效", details={"sequence_key": key})
        offsets[key] += 1
        return f"{prefix}{seq.current_value + offsets[key]:0{seq.padding}d}"

    index = main.headers.index("业务类型")
    price_fields = {"HS": "回收价", "TH": "提号价"}
    price_indices = {field: main.headers.index(field) for field in PRICE_COLUMNS.intersection(main.headers)}
    links: dict[str, str] = {}
    rows = []
    for row in main.rows:
        code = ORDER_CODES.get(row.values[index].strip())
        if not code:
            raise Validation("请选择回收、提号或代挂", details={"sheet": row.sheet, "row": row.row, "field": "业务类型"})
        field = price_fields.get(code)
        if field and (field not in price_indices or not row.values[price_indices[field]].strip()):
            raise Validation(f"请填写{field}", details={"sheet": row.sheet, "row": row.row, "field": field})
        if not price_indices:
            raise Validation("请保留模板的回收价和提号价列，代挂订单两项留空", details={"sheet": row.sheet})
        order = number(f"ORDER_{code}", code)
        stock = number(SequenceKey.STOCK_NO.value, "KU_")
        links[str(row.row)] = order
        rows.append(ImportRow(row.sheet, row.row, (*row.values, order, stock)))
    prepared = dict(tables)
    prepared["main"] = ImportTable((*main.headers, "订单号", "库存编号"), tuple(rows))
    for section in sections:
        table = tables.get(section)
        if not table:
            continue
        if "主表行号" not in table.headers or "订单号" in table.headers:
            raise Validation("明细请填写主表行号", details={"sheet": table.rows[0].sheet if table.rows else section})
        col = table.headers.index("主表行号")
        details = []
        for row in table.rows:
            linked = links.get(row.values[col].strip())
            if not linked:
                raise Validation("主表行号未对应到订单", details={"sheet": row.sheet, "row": row.row, "field": "主表行号"})
            details.append(ImportRow(row.sheet, row.row, (*row.values[:col], linked, *row.values[col + 1:])))
        prepared[section] = ImportTable((*table.headers[:col], "订单号", *table.headers[col + 1:]), tuple(details))
    return prepared, preview_token(prepared, sections, existing, pool_id)
