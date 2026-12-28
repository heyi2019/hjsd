"""本机找号训练入口。读取统计、实测脱敏话术，或明确指定 add 后新增单条生效样本。"""
import argparse
from collections import Counter
import json
import sys

from erp_server import identity
from erp_session import request, token

SAMPLES = "/ai-finder/samples"
FILTER_FIELDS = {"game", "platform", "region", "price_min", "price_max", "keywords", "exclude_keywords"}


def run(team, action, requirement, expected):
    if action not in ("stats", "probe", "add"):
        raise RuntimeError("未知的找号训练操作。")
    if action == "add":
        if not isinstance(expected, dict):
            raise RuntimeError("预期筛选条件必须是 JSON 对象。")
        unknown = expected.keys() - FILTER_FIELDS
        if unknown:
            raise RuntimeError("未知筛选字段：" + "、".join(sorted(unknown)))
    auth = token()
    if team not in {row["id"] for row in identity(auth)["teams"]}:
        raise RuntimeError("当前账号无此团队。")
    session = dict(auth=auth, team=team)
    if action == "probe":
        result = request("/ai-finder/search", **session,
                         finder_payload={"requirement": requirement, "limit": 1})
        if not result["ai_parsed"]:
            raise RuntimeError("找号未使用 AI，不能计入评测。")
        return result["filters"]

    rows = request(SAMPLES, **session)["items"]
    if action == "stats":
        return {"total": len(rows), "groups": Counter(f'{r["purpose"]}/{r["status"]}' for r in rows),
                "games": Counter(r["expected"].get("game") or "不限" for r in rows)}
    if any(row["requirement"] == requirement for row in rows):
        raise RuntimeError("话术已存在，未写入。")
    payload = {"purpose": "train", "requirement": requirement, "expected": expected}
    created = request(SAMPLES, **session, finder_payload=payload)
    saved = request(SAMPLES, **session)["items"]
    if created not in saved or created["status"] != "approved" or created["purpose"] != "train":
        raise RuntimeError("未能确认生效，请核对样本库后再操作。")
    return created


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("team", type=int)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("stats")
    actions.add_parser("probe").add_argument("requirement")
    add = actions.add_parser("add")
    add.add_argument("requirement")
    add.add_argument("expected", type=json.loads)
    args = parser.parse_args()
    try:
        print(json.dumps(run(args.team, args.action, getattr(args, "requirement", None),
                             getattr(args, "expected", None)), ensure_ascii=False))
    except RuntimeError as error:
        sys.exit(str(error))


if __name__ == "__main__":
    main()
