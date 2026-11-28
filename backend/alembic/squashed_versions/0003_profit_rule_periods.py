"""0003：将分润规则按有效期记录，保留已有公司比例配置。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal, InvalidOperation

from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect, select, text
from sqlalchemy.orm import Session

from app.domain.options import OptionSet
from app.domain.trade_models.profit_rule import ProfitAllocationRule

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    ProfitAllocationRule.__table__.create(bind=bind, checkfirst=True)
    if "profit_rule_id" not in {column["name"] for column in inspect(bind).get_columns("orders")}:
        op.add_column("orders", sa.Column("profit_rule_id", sa.Integer(), nullable=True))
        op.create_foreign_key("fk_orders_profit_rule_id_profit_allocation_rules", "orders", "profit_allocation_rules", ["profit_rule_id"], ["id"], ondelete="RESTRICT")
        op.create_index("ix_orders_profit_rule_id", "orders", ["profit_rule_id"])
    with Session(bind=bind) as session:
        if session.scalar(select(ProfitAllocationRule.id).limit(1)) is None:
            existing = session.scalar(select(OptionSet).where(OptionSet.code == "COMPANY_PROFIT_SHARE"))
            values = {item.get("value"): item.get("label") for item in (existing.options or [])} if existing else {}
            try:
                profit = Decimal(values["profit_rate"] if existing else "40")
                loss = Decimal(values["loss_rate"] if existing else "50")
                if any(not value.is_finite() or value < 0 or value > 100 or value.as_tuple().exponent < -2 for value in (profit, loss)):
                    raise ValueError
            except (InvalidOperation, KeyError, TypeError, ValueError) as exc:
                raise RuntimeError("现有公司分润比例无效，请先核对再迁移") from exc
            session.add_all([
                ProfitAllocationRule(rule_type="profit_allocation_rule_01", starts_on=None, ends_on=date(2026, 9, 30), created_by="system", updated_by="system"),
                ProfitAllocationRule(rule_type="profit_allocation_rule_02", starts_on=date(2026, 10, 1), ends_on=None,
                                     profit_rate=profit, loss_rate=loss, created_by="system", updated_by="system"),
            ])
            session.flush()
        # 最新有效售出事件与台账口径一致；仅回填尚未绑定规则的订单。
        session.execute(text("""
            WITH latest_sale AS (
                SELECT DISTINCT ON (o.id) o.id AS order_id, e.occurred_on
                FROM orders o JOIN order_events e ON e.order_id = o.id
                WHERE e.event_type = 'SELL' AND e.is_posted IS TRUE AND o.profit_rule_id IS NULL
                ORDER BY o.id, CASE WHEN o.order_type IN ('HS', 'TH') THEN e.id END DESC NULLS LAST,
                         e.occurred_on DESC, e.id DESC
            )
            UPDATE orders o SET profit_rule_id = r.id
            FROM latest_sale s JOIN profit_allocation_rules r
              ON (r.starts_on IS NULL OR s.occurred_on >= r.starts_on)
             AND (r.ends_on IS NULL OR s.occurred_on <= r.ends_on)
            WHERE o.id = s.order_id
        """))
        session.commit()


def downgrade() -> None:
    raise RuntimeError("分润规则包含业务配置，不能自动降级；回退需恢复迁移前备份")
