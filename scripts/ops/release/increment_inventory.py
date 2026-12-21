"""Read ERP increment receipts on the host. No repository or Docker access required."""
import hashlib
import json
import re
from pathlib import Path


def inventory(root):
    if not (root / "VERSION").exists() and not (root / "increments").exists() and not (root / "deploy/.increment-history").exists():
        return {"base": None, "commits": [], "receipts": [], "overlay": None}
    version = (root / "VERSION").read_text().strip()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("无法识别增量所属版本")
    records = []
    history = root / "deploy/.increment-history"
    for folder in history.glob("increment-*"):
        path = folder / "receipt.json"
        if folder.is_symlink() or path.is_symlink() or not path.is_file():
            raise ValueError("增量历史记录不完整")
        raw = path.read_bytes()
        row = json.loads(raw)
        if row["status"] == "rolled_back" or row.get("release_base") not in (None, version):
            continue
        if row["status"] != "verified" or not row.get("source_commits") or not row.get("release_base"):
            raise ValueError(f"增量缺少来源或验收未完成：{path.parent.name}")
        records.append((row["order_ns"], path.parent.name, hashlib.sha256(raw).hexdigest(), row))
    records.sort()
    commits = []
    overlay = root / "increments" / version / "frontend"
    legacy = root / ".increment-history/persist-rank-178/snapshot/index.html"
    if version == "1.7.8" and legacy.exists():
        if hashlib.sha256(legacy.read_bytes()).hexdigest() != "d82197b72b0acd958af9068bedf9db46e3d2cc548e87405f8fe0bb90e5e923b6":
            raise ValueError("首次持久化快照不匹配")
        commits.extend(["3e216b2410cd12e55263e1d4be1597eeea6b6324",
                        "d0c618cb283ac91bed25c3912bf7005ba9d62970",
                        "b79df09863c6507e255537ceb05eec0a2e90229a"])
    expected = {}
    if commits:
        base = legacy.parent
        expected = {str(p.relative_to(base)): hashlib.sha256(p.read_bytes()).hexdigest()
                    for p in base.rglob("*") if p.is_file()}
    for _, _, _, row in records:
        if row["mount"] == "/usr/share/nginx/html/__increment":
            if Path(row["root"]) != overlay:
                raise ValueError("增量版本目录不匹配")
            expected.update(row["files"])
        commits.extend(row["source_commits"])
    actual = {str(p.relative_to(overlay)): hashlib.sha256(p.read_bytes()).hexdigest()
              for p in overlay.rglob("*") if p.is_file()}
    if expected != actual or overlay.is_symlink() or any(p.is_symlink() for p in overlay.rglob("*")):
        raise ValueError("增量目录与验收记录不一致，禁止覆盖")
    if not all(isinstance(c, str) and re.fullmatch("[0-9a-f]{40}", c) for c in commits):
        raise ValueError("增量来源提交格式错误")
    return {"base": version, "commits": list(dict.fromkeys(commits)),
            "receipts": [r[1:3] for r in records],
            "overlay": hashlib.sha256(json.dumps(actual, sort_keys=True).encode()).hexdigest()}


def inventory_digest(state):
    return hashlib.sha256(json.dumps(state, sort_keys=True).encode()).hexdigest()


if __name__ == "__main__":
    print(json.dumps(inventory(Path("/opt/heijin")), sort_keys=True))
