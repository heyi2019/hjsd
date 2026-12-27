"""宜游轩只读 MCP，使用 stdio，不监听网络端口。"""
from typing import Annotated

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import Field

from erp_session import request, token

server = FastMCP("yiyouxuan-erp", log_level="WARNING")
READ = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True)
Team = Annotated[int, Field(gt=0)]
Limit = Annotated[int, Field(ge=1, le=30)]
Offset = Annotated[int, Field(ge=0)]
Keyword = Annotated[str, Field(max_length=64)]
ORDER_FIELDS = (
    "order_no order_type business_mode stock_no status trade_date account_game_type_label "
    "account_channel_region_label account_status inventory_entry_at sale_at sale_amount "
    "cost_amount installment_status allocation_status"
)


def pick(row, fields):
    return {key: row[key] for key in fields.split()
            if key in row and isinstance(row[key], (str, int, type(None)))}


@server.tool(annotations=READ)
def erp_health() -> dict:
    """检查宜游轩生产服务和数据库，免登录。"""
    return pick(request("/health"), "app_name app_env app_version status database_status")


def identity(auth):
    user = request("/auth/me", auth=auth)
    if user.get("must_change_password"):
        raise RuntimeError("请先在网页修改初始密码。")
    return {**pick(user, "username display_name role_name"),
            "teams": [pick(t, "id name") for t in user["team_choices"]]}


@server.tool(annotations=READ)
def erp_me() -> dict:
    """查询 MCP 当前账号及可选团队。业务查询使用返回的团队 ID。"""
    return identity(token())


def query(team_id, path, **params):
    auth = token()
    if team_id not in {t["id"] for t in identity(auth)["teams"]}:
        raise RuntimeError("团队不可用，请用 erp_me 查看可选团队。")
    return request(path, auth=auth, team=team_id, params=params)


@server.tool(annotations=READ)
def erp_workbench(team_id: Team) -> dict:
    """获取指定团队当前账期的工作台汇总，按 ERP 账号权限返回。"""
    data = query(team_id, "/workbench/summary")
    result = pick(data, "personal_orders personal_customers personal_earnings personal_earnings_pending")
    for key, fields in (("period", "from to"), ("orders", "total_count"),
                        ("inventory", "account_count aging_count overdue_count"),
                        ("installments", "total_count overdue_count")):
        result[key] = pick(data[key], fields) if data.get(key) else None
    return result


@server.tool(annotations=READ)
def erp_orders(team_id: Team, keyword: Keyword = "", limit: Limit = 10, offset: Offset = 0) -> dict:
    """按订单号等关键词查询订单台账，最多每页 30 条。"""
    data = query(team_id, "/orders", keyword=keyword, limit=limit, offset=offset)
    return {"total": data["total"], "offset": offset,
            "items": [pick(row, ORDER_FIELDS) for row in data["items"][:limit]]}


@server.tool(annotations=READ)
def erp_inventory(team_id: Team, keyword: Keyword = "", limit: Limit = 10, offset: Offset = 0) -> dict:
    """按库存编号等关键词查询库存，排除游戏账号、密码、手机号、附件及备注。"""
    data = query(team_id, "/stocks/inventory/ledger", keyword=keyword,
                 limit=limit, offset=offset, include_images=False)
    return {"total": data["total"], "offset": offset,
            "items": [{**pick(row["order"], ORDER_FIELDS),
                       **pick(row["account"], "stock_no inventory_type")}
                      for row in data["items"][:limit]]}


if __name__ == "__main__":
    server.run(transport="stdio")
