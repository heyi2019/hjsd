"""保存自定义角色并允许账号引用其编码。"""
from alembic import op
from sqlalchemy import Boolean, Column, inspect, text

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    from app.domain.users import CustomRole

    bind = op.get_bind()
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
