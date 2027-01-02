"""订单和期间损益共用的金额口径。"""
from decimal import Decimal


def order_net_profit(order_profit: Decimal, personnel_cost: Decimal) -> Decimal:
    return order_profit - personnel_cost


def period_profits(order_profit: Decimal, personnel_cost: Decimal,
                   studio_income: Decimal, studio_expense: Decimal) -> dict[str, Decimal]:
    studio_net = studio_expense - studio_income
    net = order_net_profit(order_profit, personnel_cost)
    return {
        "order_profit": order_profit,
        "order_net_profit": net,
        "studio_net": studio_net,
        "operating_profit": order_profit - studio_net,
        "net_profit": net - studio_net,
    }
