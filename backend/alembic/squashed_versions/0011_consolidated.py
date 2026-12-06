"""合并尚未上线的 0011 至 0022，按原顺序在同一事务执行。"""
from pathlib import Path
from runpy import run_path

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None

_STEPS = (
    "0011_remove_unused_option_sets.py",
    "0012_editable_lead_type.py",
    "0013_pool_sort_order.py",
    "0014_editable_pool_type.py",
    "0015_pool_status_labels.py",
    "0016_deposit_customer.py",
    "0017_payroll.py",
    "0019_payroll_deduction.py",
    "0020_payroll_periods.py",
    "0021_remove_external_funding.py",
    "0022_remove_service_revenue.py",
)


def upgrade() -> None:
    steps_dir = Path(__file__).resolve().parents[1] / "steps_0011"
    for filename in _STEPS:
        run_path(str(steps_dir / filename))["upgrade"]()


def downgrade() -> None:
    raise RuntimeError("合并迁移不能自动降级；回退需恢复迁移前备份")
