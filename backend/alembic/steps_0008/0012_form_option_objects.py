"""将历史表单字符串选项转为保留原值的标准对象。"""
import json
from alembic import op
import sqlalchemy as sa

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    rows = bind.execute(sa.text("SELECT id, options FROM order_form_fields WHERE options IS NOT NULL FOR UPDATE"))
    for row in rows:
        if row.options is None:
            continue
        if not isinstance(row.options, list):
            raise ValueError(f"表单字段 {row.id} 的选项不是数组，请核查后迁移")
        normalized = []
        seen = set()
        for option in row.options:
            if isinstance(option, str):
                # 不能改写或丢弃旧值：空白或前后空格需要人工核对历史使用情况。
                if not option or option != option.strip():
                    raise ValueError(f"表单字段 {row.id} 存在空白选项或选项前后空格，请核查后迁移")
                item = {"value": option, "label": option}
            elif isinstance(option, dict) and isinstance(option.get("value"), str) and option["value"].strip():
                value = option["value"].strip()
                if option["value"] != value:
                    raise ValueError(f"表单字段 {row.id} 的选项值含前后空格，请核查后迁移")
                label = option.get("label")
                if label is not None and not isinstance(label, str):
                    raise ValueError(f"表单字段 {row.id} 的选项名称格式异常，请核查后迁移")
                item = {**option, "value": value, "label": label or value}
            else:
                raise ValueError(f"表单字段 {row.id} 的选项格式异常，请核查后迁移")
            if item["value"] in seen:
                raise ValueError(f"表单字段 {row.id} 存在重复选项，请核查后迁移")
            seen.add(item["value"])
            normalized.append(item)
        if normalized != row.options:
            bind.execute(sa.text("UPDATE order_form_fields SET options=CAST(:options AS json) WHERE id=:id"), {"id": row.id, "options": json.dumps(normalized, ensure_ascii=False)})


def downgrade() -> None:
    raise RuntimeError("表单选项迁移不能自动降级；回退需恢复迁移前备份")
