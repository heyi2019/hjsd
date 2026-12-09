"""orders 域的跨域协作注册点（composition root 回调注册表）。

业务域不能反向依赖资金域；订单导入、初始成本和分期回款等写入需要
在同一事务内调用资金域操作，因此由业务域定义注册点、资金域注册实现。

加载链保证注册生效：
- 生产：api 装配资金流水和返点操作；
- 测试：tests/backend/conftest.py 模块级 import app.api.create_app，
  收集阶段即完成注册。
"""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

# 资金流水创建由资金域提供，调用与业务操作处于同一事务。
_cashflow_creator: Callable[..., Any] | None = None
_rebate_creator: Callable[..., Any] | None = None
_rebate_updater: Callable[..., Any] | None = None


def register_cashflow_operations(creator: Callable[..., Any]) -> None:
    """由资金域注册流水创建操作。"""
    global _cashflow_creator
    _cashflow_creator = creator


def register_rebate_operations(creator: Callable[..., Any], updater: Callable[..., Any]) -> None:
    global _rebate_creator, _rebate_updater
    _rebate_creator, _rebate_updater = creator, updater


def create_rebate(*args: Any, **kwargs: Any) -> Any:
    if _rebate_creator is None:
        raise RuntimeError("返点服务未注册")
    return _rebate_creator(*args, **kwargs)


def update_rebate(*args: Any, **kwargs: Any) -> Any:
    if _rebate_updater is None:
        raise RuntimeError("返点服务未注册")
    return _rebate_updater(*args, **kwargs)


def create_cashflow(*args: Any, **kwargs: Any) -> Any:
    """创建业务资金流水（转发给资金域）。

    未注册即抛错：成本流水是账务写入，静默跳过会造成丢账，必须 fail-fast。
    """
    if _cashflow_creator is None:
        raise RuntimeError(
            "资金流水创建器未注册（注册点 app.business.collaboration）"
        )
    return _cashflow_creator(*args, **kwargs)


__all__ = [
    "create_cashflow",
    "register_cashflow_operations",
    "create_rebate",
    "update_rebate",
    "register_rebate_operations",
]
