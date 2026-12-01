"""合并尚未发布的 0008 至 0018；原步骤按顺序在同一事务执行。"""
from pathlib import Path
from runpy import run_path

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None

RELEASE_FORM_FIELD_REMOVALS = (("SYSORDER", "code"), ("SYSORDER", "sequence_prefix"))
_STEPS = (
    "0008_business_dictionary_keys.py",
    "0009_game_channel_array.py",
    "0010_audit_action_labels.py",
    "0011_rebate_replay_time.py",
    "0012_form_option_objects.py",
    "0013_form_date_validation.py",
    "0014_multiselect_validation.py",
    "0015_sale_form_scope_check.py",
    "0016_reconciliation_exact_difference.py",
    "0017_list_custom_source_scope.py",
    "0018_remove_order_type_creation_fields.py",
)


def upgrade() -> None:
    steps_dir = Path(__file__).resolve().parents[1] / "steps_0008"
    for filename in _STEPS:
        run_path(str(steps_dir / filename))["upgrade"]()


def downgrade() -> None:
    raise RuntimeError("合并迁移不能自动降级；回退需恢复迁移前备份")
