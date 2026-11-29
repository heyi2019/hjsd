"""REBATE-01 返点生命周期契约 + 分次结算模型层下线守卫。

2026-11-12 裁决：返点登记即确认收入，生命周期收窄为「登记 + 编辑」，
不再有删除/作废（delete_rebate 已移除，退回走资金中心录入 OUT 支出）。
"""

import importlib.util

from app.shared import business_numbering
from app.domain.base import Base
from app.domain.trade_models import deposit_rebate
from app.finance import rebates, router, schemas


def test_rebate_has_only_register_and_edit_lifecycle():
    """返点生命周期 = 登记 + 编辑；删除/作废与分次结算均属下线能力。"""
    legacy_names = (
        "settle_rebate",
        "list_rebate_settlements",
        "reverse_rebate_settlement",
        "settled_net_total",
        "void_rebate",
        # delete_rebate 不是遗留：它是现行「误登记撤销」，保留原凭证 + 生成冲销流水
        # （rebates.py:339，数据字典 §8.4）。下线的是分次结算，不是撤销。
        "SettlementCreate",
        "SettlementOut",
        "SettlementReverse",
        "RebateVoid",
    )

    for module in (rebates, router, schemas):
        for name in legacy_names:
            assert not hasattr(module, name), f"{module.__name__}.{name} is obsolete"
    # 2026-11-12 去兼容：finance.service 再导出门面已删除
    assert importlib.util.find_spec("app.finance.service") is None
    # 误登记撤销 = 冲销而非物理删除，符合数据字典 §8.4（勿再按旧守卫判它 obsolete）
    assert callable(rebates.delete_rebate)


def test_rebate_settlement_model_layer_is_removed():
    """2026-11-05 裁决：返点分次结算表 / ORM / 编号器整体下线。

    全新库由活动基线 `create_all` 按 ORM 建表，所以 metadata 里不能再出现这张表，
    否则新装环境会又长出一张无人写入的死表。
    """
    assert "rebate_records" in Base.metadata.tables  # 前置：trade 模型已加载
    assert "rebate_settlements" not in Base.metadata.tables
    assert not hasattr(deposit_rebate, "RebateSettlement")
    assert not hasattr(business_numbering, "rebate_settlement_no")
    assert "rebate_settlement_no" not in business_numbering.__all__


def test_business_numbering_never_reuses_gaps():
    """从属编号取「已用最大序号 +1」，号段有洞也不复用（2026-11-29 口径）。"""
    next_suffix = business_numbering._next_suffix
    prefix = "HS0001-RB"
    # 空号段从 01 起；已用 01、02 则发 03。
    assert next_suffix(set(), prefix, f"{prefix}01") == f"{prefix}01"
    assert next_suffix({f"{prefix}01", f"{prefix}02"}, prefix, f"{prefix}01") == f"{prefix}03"
    # 中间有洞（01、03 已用，02 被清理）仍发 04，不回填 02。
    assert next_suffix({f"{prefix}01", f"{prefix}03"}, prefix, f"{prefix}01") == f"{prefix}04"
    # 不同前缀/非数字后缀不干扰取号。
    assert next_suffix({"HS0002-RB01", f"{prefix}XX"}, prefix, f"{prefix}01") == f"{prefix}01"
