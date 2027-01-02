"""同范围、同数据版本的性能历史。仅保存指标，不保存请求参数或金额。"""
import json
from collections import Counter


def metrics(rows, policy):
    values = {}
    for row in rows:
        device = row["device"]
        phase = row["phase"]
        prefix = " · ".join(row[k] for k in ("device", "center", "label", "phase"))
        page = row.get("ready" if phase.startswith("弹窗") else "data")
        values[prefix] = (page, policy["targets"][policy["phases"][phase]][device])
        counts = Counter()
        for request in row["requests"]:
            path = request["path"]
            counts[path] += 1
            suffix = "" if counts[path] == 1 else f" #{counts[path]}"
            for field, limit in {"serverMs": policy["targets"]["api"][device], **policy["sql"]}.items():
                if request.get(field) is not None:
                    values[f"{prefix} · {path}{suffix} · {field}"] = (request[field], limit)
    return values


def compare(rows, policy, prior):
    changes, blocking = {}, []
    for name, (value, limit) in metrics(rows, policy).items():
        previous = prior.get(name)
        if value <= limit and (previous is None or value <= previous):
            continue
        severe = value > limit * policy["grades"]["pass"]
        if value <= limit:
            state = "达标内变慢"
        elif previous is None:
            state = "无基线"
        elif previous > limit:
            state = "历史超标"
        else:
            state = "新增严重退化" if severe else "新增超标"
            if severe:
                blocking.append(name)
        changes[name] = dict(before=previous, after=value, limit=limit, state=state)
    return changes, blocking


def history(path, profile):
    try:
        record = json.loads(path.read_text())
        if record["profile"] == profile and isinstance(record["metrics"], dict):
            return record
    except (ValueError, OSError, KeyError, TypeError):
        pass
    return {}


def update_history(path, out, profile, rows, policy, previous):
    """保留已达标参照，避免轻微超标掩盖后续的严重退化。"""
    values = metrics(rows, policy)
    old = previous.get("metrics", {})
    saved = {k: old[k] if k in old and old[k] <= limit < v else v for k, (v, limit) in values.items()}
    record = dict(profile=profile, folder=out.name, metrics={**old, **saved})
    temp = out / "history.tmp"
    temp.write_text(json.dumps(record, ensure_ascii=False))
    temp.replace(path)
