"""补齐返点幂等响应的业务时间，保持原请求重试结果。"""
import json
from datetime import date, datetime

from alembic import op
import sqlalchemy as sa

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    rows = bind.execute(sa.text("SELECT id, response FROM idempotency_records WHERE scope='rebates' AND response IS NOT NULL FOR UPDATE"))
    for row in rows:
        response = row.response
        if not isinstance(response, dict):
            raise ValueError(f"返点幂等响应 {row.id} 格式异常，请核查后迁移")
        if response.get("collected_at") is not None:
            continue
        try:
            day = date.fromisoformat(response["collected_on"])
            created = datetime.fromisoformat(response["created_at"])
            business_time = created.replace(year=day.year, month=day.month, day=day.day).isoformat()
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError(f"返点幂等响应 {row.id} 缺少有效业务日期或创建时间，请核查后迁移") from exc
        updated = {**response, "collected_at": business_time}
        bind.execute(sa.text("UPDATE idempotency_records SET response=CAST(:response AS json) WHERE id=:id"), {"id": row.id, "response": json.dumps(updated, ensure_ascii=False)})


def downgrade() -> None:
    raise RuntimeError("返点幂等响应时间迁移不能自动降级；回退需恢复迁移前备份")
