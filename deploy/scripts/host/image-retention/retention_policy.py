"""只允许淘汰可归属到发布记录的 ERP 镜像和旧演练环境。"""
import re
from collections import defaultdict
from datetime import timedelta

VERSION = re.compile(r"\d+\.\d+\.\d+")
DIGEST = re.compile(r"sha256:[a-f0-9]{64}")
ERP = re.compile(r"heijin-(?:local-)?(?:backend|frontend):(\d+\.\d+\.\d+)(?:-[\w.-]+)?")
DRILL = re.compile(r"heijin-drill-runtime:[a-f0-9]{64}")


def pressure(percent):
    if percent >= 85:
        return 1, "crit"
    if percent >= 75:
        return 6, "warning"
    return (12 if percent >= 65 else 24), "info"


def required_space(archive_bytes):
    # 分层缓存和组装包各预留一份，另留 2 GiB 给镜像导入、备份和系统写入。
    return 2 * archive_bytes + 2 * 1024**3


def checkpoint(stamp, now, tier):
    return {"stamp": stamp, "day": str((now - timedelta(hours=3, minutes=30)).date()), "tier": tier}


def due(state, stamp, now, tier):
    return state != checkpoint(stamp, now, tier)


def plan(refs, records, used, drills, current):
    """记录和演练标签均从新到旧。同一镜像有任意受保护或陌生标签就整组跳过。"""
    # 云端清单没有镜像 ID。只有已验收且前后端标签齐全的版本才计入回滚链。
    normalized = []
    for receipt in records:
        if receipt.get("cloud"):
            v = receipt["version"]
            pair = {s + "_image": refs.get(f"heijin-{s}:{v}") for s in ("backend", "frontend")}
            receipt = dict(receipt, previous_version="cloud", **pair)
        normalized.append(receipt)
    records = normalized
    versions = {}
    increments = defaultdict(list)
    known = defaultdict(set)
    for index, record in enumerate(records):
        v = record["version"]
        if not VERSION.fullmatch(v):
            raise ValueError("invalid release version")
        if not record.get("backend_image") or not record.get("frontend_image"):
            if len(versions) >= 3 and v not in list(versions)[:3]:
                continue
            raise ValueError("incomplete image receipt: " + v)
        ids = {record[k] for k in ("backend_image", "frontend_image")}
        previous = {record[k] for k in ("previous_backend_image", "previous_frontend_image") if record.get(k)}
        if not all(DIGEST.fullmatch(x) for x in ids | previous):
            raise ValueError("invalid image digest")
        known[v].update(ids)
        if record.get("previous_version"):
            if record.get("cloud"):
                prior = next((r for r in records[index+1:] if r["version"] != v), None)
                if prior and len(versions) < 3:
                    previous.update([prior.get("backend_image"), prior.get("frontend_image")])
            versions.setdefault(v, ids | previous)
        else:
            increments[v].append(ids | previous)
    recent = list(versions)[:3]
    if len(recent) < 3 or recent[0] != current or records[0]["version"] != current:
        raise ValueError("missing release history or version mismatch")
    keep = set(used)
    for v in recent:
        latest = next(item for item in records if item["version"] == v)
        for service in ("backend", "frontend"):
            if refs.get(f"heijin-{service}:{v}") != latest[service + "_image"]:
                raise ValueError("release tag differs from receipt: " + v)
        keep.update(versions[v])
        for pair in increments[v][:3]:
            keep.update(pair)
    if not keep.issubset(set(refs.values()) | used):
        raise ValueError("missing rollback image")
    if drills:
        keep.add(refs[drills[0]])
    obsolete_drills = set(drills[1:])
    grouped = defaultdict(list)
    for tag, image in refs.items():
        grouped[image].append(tag)

    def eligible(tag, image):
        if tag in obsolete_drills and DRILL.fullmatch(tag):
            return True
        match = ERP.fullmatch(tag)
        return bool(match and image in known[match[1]])

    return {tag: image for image, tags in grouped.items()
            if image not in keep and all(eligible(t, image) for t in tags) for tag in tags}
