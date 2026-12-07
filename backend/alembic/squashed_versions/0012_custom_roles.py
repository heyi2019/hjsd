"""保存自定义角色，并为已有库补充工作室收入科目。"""
from alembic import op
from sqlalchemy import Boolean, Column, String, inspect, text
from sqlalchemy.orm import Session

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    from app.domain.users import CustomRole

    bind = op.get_bind()
    for check in inspect(bind).get_check_constraints("counterparties"):
        if check["name"] and "counterparty_type_valid" in check["name"]:
            op.drop_constraint(op.f(check["name"]), "counterparties", type_="check")
    column = next(item for item in inspect(bind).get_columns("counterparties") if item["name"] == "type")
    if getattr(column["type"], "length", None) != 64:
        op.alter_column("counterparties", "type", existing_type=column["type"], type_=String(64), existing_nullable=False)
    bind.execute(text("UPDATE option_sets SET editable = true WHERE code = 'COUNTERPARTY_TYPE' AND editable = false"))
    bind.execute(text("""
        INSERT INTO option_sets (code, label, "group", editable, options, created_by, updated_by)
        VALUES ('STUDIO_INCOME_ITEM', '收入科目', 'FUND', true,
                '[{"value":"studio_income_item_01","label":"货款"},{"value":"studio_income_item_02","label":"其他"}]'::json,
                'system', 'system')
        ON CONFLICT (code) DO NOTHING
    """))
    from app.settings.field_definitions.sequences import initialize_editable_option_sequences
    with Session(bind=bind) as session:
        initialize_editable_option_sequences(session)
        session.flush()
    CustomRole.__table__.create(bind, checkfirst=True)
    columns = {item["name"] for item in inspect(bind).get_columns("custom_roles")}
    if "is_active" not in columns:
        op.add_column("custom_roles", Column("is_active", Boolean, nullable=False, server_default=text("true")))
    if "is_deleted" not in columns:
        op.add_column("custom_roles", Column("is_deleted", Boolean, nullable=False, server_default=text("false")))
    checks = {item["name"]: item["sqltext"] for item in inspect(bind).get_check_constraints("users")}
    old = checks.get("ck_users_role_valid", "")
    if "CUSTOM_" not in old:
        op.drop_constraint(op.f("ck_users_role_valid"), "users", type_="check")
        op.create_check_constraint(op.f("ck_users_role_valid"), "users", "role IN ('ADMIN','OPERATOR','FINANCE','AUDITOR','VIEWER','EMPLOYEE') OR role LIKE 'CUSTOM_%'")


def downgrade() -> None:
    raise RuntimeError("不能自动降级；回退需恢复迁移前备份")
