"""微博助手本机库存。按登录身份保留可同步的商品字段，不保存整份工作台或图片。"""
import json
import os
from pathlib import Path
import tempfile

_CAPTURE = ("original", "cost", "display", "game", "camp", "listedAt", "shelfStatus",
            "syncIssue", "capturedAt", "priceUpdatedAt")
_PRODUCT = ("updatedAt", "peerCode", "camp", "floorPrice", "floorPriceAuto", "system",
            "peer", "crab", "privatePrice", "platform", "price")


def _path(root, identity):
    return Path(root) / f"inventory-{int(identity['team'] or 0)}-{int(identity['user'])}.json"


def read(root, identity):
    path = _path(root, identity)
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []


def remember(root, identity, state):
    """完整快照只合并新版本，筛选范围外和临时未命中的商品不判为下架。"""
    path = _path(root, identity)
    entries = {item["goods"]: item for item in read(root, identity)}
    changed = False
    for row in state.get("captures", []):
        data = row["payload"]
        stamp = row["syncedAt"]
        if not stamp or not data.get("warehouse") or not data.get("discounted") or data.get("error"):
            continue
        item = entries.setdefault(row["goods"], {"goods": row["goods"]})
        if stamp > item.get("capture", {}).get("syncedAt", 0):
            fields = {k: data[k] for k in _CAPTURE if data.get(k) not in (None, "")}
            item["capture"] = {**fields, "syncedAt": stamp}
            changed = True
    for row in state.get("archives", []):
        data = row["payload"]
        stamp = data.get("updatedAt")
        if type(stamp) is not int or stamp <= 0:
            continue
        item = entries.setdefault(row["goods"], {"goods": row["goods"]})
        if stamp > item.get("product", {}).get("updatedAt", 0):
            fields = {k: data[k] for k in _PRODUCT if data.get(k) not in (None, "")}
            item["product"] = {**fields, "code": row["code"]}
            changed = True
    if changed:
        with tempfile.NamedTemporaryFile("w", dir=path.parent, encoding="utf-8", delete=False) as output:
            json.dump(list(entries.values()), output, ensure_ascii=False, separators=(",", ":"))
        os.replace(output.name, path)
