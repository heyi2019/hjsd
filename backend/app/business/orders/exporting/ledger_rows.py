"""订单台账导出与回流核对共用的派生字段。"""


def prepare_ledger_export_rows(rows: list[dict]) -> None:
    for row in rows:
        if row.get("customers") is not None:
            row["customers"] = [{"name": item["name"], "role": item["role"]} for item in row["customers"]]
        if row.get("profit_rule") is None and row.get("sale_at"):
            row["profit_rule"] = "UNCONFIGURED"
        row["account_game_type"] = row.get("account_game_type_label") or row.get("account_game_type")
        row["party"] = " · ".join(
            part for part in (row.get("party_name"), row.get("party_source_label") or row.get("party_source")) if part
        )
        row["business_mode"] = row.get("business_mode") or row.get("account_business_mode")
        row["inventory_type"] = row.get("business_type")
