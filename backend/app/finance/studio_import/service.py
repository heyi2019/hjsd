"""工作室运营导入预检与批量入账。"""
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.actor import actor_name
from app.core.errors import AppError, Validation
from app.core.security import CurrentUser
from app.domain.enums import PoolStatus
from app.domain.foundation import Pool
from app.domain.options import OptionSet
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.attributes import STUDIO_CAPITAL
from app.finance.cashflow.writes.studio_validation import normalize_studio_cashflow_fields
from app.finance.studio_import.history import PreviousImport, check_batch, record_batch
from app.finance.shared.importing.workbook import occurred_on
from app.finance.studio_import.workbook import DIRECTIONS, read_rows
from app.shared.forms.form_field_rules import validate_form_extra

CATEGORY_SETS = {"IN": "STUDIO_INCOME_ITEM", "OUT": "STUDIO_EXPENSE_ITEM"}


class ImportRow(BaseModel):
    row: int
    occurred_on: date
    direction: str
    pool_name: str
    category: str
    amount: Decimal
    note: str | None


class ImportIssue(BaseModel):
    row: int
    message: str


class ImportPreview(BaseModel):
    rows: list[ImportRow]
    errors: list[ImportIssue]
    duplicate: PreviousImport | None = None


@dataclass
class StudioReferences:
    pools: dict[str, Pool]
    categories: dict[str, dict[str, str]]


def references(db: Session, user: CurrentUser) -> StudioReferences:
    pools = db.scalars(select(Pool).where(Pool.status == PoolStatus.ACTIVE.value).order_by(Pool.sort_order, Pool.id))
    options = {
        row.code: {item["value"]: item["label"] for item in row.options or [] if not item.get("disabled")}
        for row in db.scalars(select(OptionSet).where(OptionSet.code.in_(CATEGORY_SETS.values())))
    }
    for items in options.values():
        for category in STUDIO_CAPITAL:
            items.pop(category, None)
    return StudioReferences(
        pools={pool.code: pool for pool in pools if user.can_see_pool(pool.id)},
        categories={direction: options.get(code, {}) for direction, code in CATEGORY_SETS.items()},
    )


def _prepare_row(db: Session, number: int, cells: tuple, refs: StudioReferences) -> tuple[ImportRow, dict]:
    raw_date, raw_direction, raw_pool, raw_category, raw_amount, raw_note = cells
    day = occurred_on(raw_date)
    direction = DIRECTIONS.get(str(raw_direction).strip().upper())
    if direction is None:
        raise Validation("收支方向请填写收入或支出")
    pool = refs.pools.get(str(raw_pool).strip())
    if pool is None:
        raise Validation("资金账户编码不存在、已停用或无权使用")
    category = str(raw_category).strip()
    categories = refs.categories[direction]
    if category not in categories:
        raise Validation("请填写与收支方向对应的启用科目编码")
    direction, attribute, category, amount = normalize_studio_cashflow_fields(
        direction=direction, accounting_attribute=None, category=category, amount=raw_amount,
    )
    if Decimal(amount) >= Decimal("10000000000000000"):
        raise Validation("金额超出允许范围")
    note = str(raw_note).strip() or None if raw_note is not None else None
    values = {
        "pool_id": pool.id, "occurred_on": day, "direction": direction,
        "accounting_attribute": attribute, "category": category, "amount": amount, "note": note,
    }
    validate_form_extra(db, order_type_code="STUDIOEXP", values=None, context={**values, "operator_user_ids": None})
    return ImportRow(row=number, occurred_on=day, direction=direction, pool_name=pool.name,
                     category=categories.get(category, category), amount=amount, note=note), values


def prepare_import(db: Session, user: CurrentUser, content: bytes, *, for_update: bool = False) -> tuple[ImportPreview, list[dict]]:
    rows = read_rows(content)
    refs = references(db, user)
    preview = ImportPreview(rows=[], errors=[])
    entries = []
    for number, cells in rows:
        try:
            item, values = _prepare_row(db, number, cells, refs)
        except AppError as exc:
            preview.errors.append(ImportIssue(row=number, message=exc.message))
            continue
        preview.rows.append(item)
        entries.append({"row": number, **values})
    if not preview.errors:
        preview.duplicate = check_batch(db, user, content, entries, for_update=for_update)
    return preview, entries


def write_import(db: Session, user: CurrentUser, content: bytes) -> int:
    preview, entries = prepare_import(db, user, content, for_update=True)
    if preview.errors:
        first = preview.errors[0]
        raise Validation(f"第 {first.row} 行：{first.message}。请重新预检文件。")
    # 同方向连续入账，避免两个批次以相反顺序获取科目和流水编号锁。
    flow_numbers = []
    for entry in sorted(entries, key=lambda row: row["direction"]):
        number = entry.pop("row")
        try:
            flow = create_cashflow(db, **entry, ledger_type="STUDIO", user=user, actor=actor_name(user),
                                   entry_source="STUDIO_IMPORT")
            flow_numbers.append(flow.flow_no)
        except AppError as exc:
            raise Validation(f"第 {number} 行：{exc.message}。整批未入账。") from exc
    record_batch(db, user, entries, flow_numbers, preview.duplicate)
    return len(entries)
