"""订单领域模型注册；具体模型从所属模块导入。"""

from . import account, account_daily, cashflow, cashflow_totals, check_days, deposit_rebate, form_config, installment, order, order_report_dates, profit_rule

__all__ = ["account", "account_daily", "cashflow", "cashflow_totals", "check_days", "deposit_rebate", "form_config", "installment", "order", "order_report_dates", "profit_rule"]
