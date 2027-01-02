"""Mac LaunchAgent 只读拉取生产联合备份，验证完整后保留三个日期。"""
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path.home() / "heijin_backups" / "recovery-points"
TZ = ZoneInfo("Asia/Shanghai")
MIB = 1024 ** 2
MAX_BYTES = 512 * MIB
RESERVE = 5 * 1024 * MIB
SSH = ["/usr/bin/ssh", "-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
       "-oConnectTimeout=12", "-oServerAliveInterval=20", "-oServerAliveCountMax=3",
       "-oForwardAgent=no", "-oClearAllForwardings=yes", "heijin-prod"]
REMOTE = "/var/backups/heijin-recovery"
DAY = re.compile(r"\d{4}-\d\d-\d\d")
DUMP = re.compile(r"heijin_erp_pg_\d{8}_\d{6}\.dump")
KEY = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*")
FORMAT = "heijin-recovery-v1"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(MIB), b""):
            h.update(chunk)
    return h.hexdigest()


def checked_folder(folder, day):
    require(not folder.is_symlink() and folder.is_dir(), "invalid folder")
    actual = set()
    for path in folder.rglob("*"):
        require(not path.is_symlink() and (path.is_file() or path.is_dir()), "unsafe file")
        if path.is_file():
            actual.add(path.relative_to(folder).as_posix())
    record = json.loads((folder / "verified.json").read_bytes())
    dump = record["dump"]
    require(record["format"] == FORMAT and record["date"] == day and DUMP.fullmatch(dump),
            "wrong recovery point")
    require(digest(folder / dump) == record["sha256"], "database checksum")
    with (folder / dump).open("rb") as stream:
        require(stream.read(5) == b"PGDMP", "database format")
    require((folder / (dump + ".sha256")).read_text().split() == [record["sha256"], dump],
            "database sidecar")
    manifest = folder / "files.json"
    require(digest(manifest) == record["manifest_sha256"], "manifest checksum")
    files = json.loads(manifest.read_bytes())
    require(len(files) == record["files"], "attachment count")
    expected = {"verified.json", "files.json", dump, dump + ".sha256"}
    for key, (size, sha) in files.items():
        require(KEY.fullmatch(key), "invalid storage key")
        path = folder / "attachments" / key
        require(path.stat().st_size == size and digest(path) == sha, "attachment checksum")
        expected.add("attachments/" + key)
    require(expected == actual, "unexpected file set")
    return len(files)


def receive(stream, stage, limit):
    """只写入白名单内的普通文件，禁止链接、绝对路径和重复成员。"""
    total = 0
    with tarfile.open(fileobj=stream, mode="r|") as archive:
        for item in archive:
            name = item.name
            require(KEY.fullmatch(name), "invalid member")
            if item.isdir():
                require(name == "attachments" or name.startswith("attachments/"), "invalid directory")
                (stage / name).mkdir(parents=True, exist_ok=True)
                continue
            require(item.isfile() and not item.issparse() and item.size >= 0, "invalid member type")
            require(name in ("verified.json", "files.json") or DUMP.fullmatch(name.removesuffix(".sha256"))
                    or name.startswith("attachments/"), "unmanaged member")
            total += item.size
            require(total <= limit, "size limit")
            target = stage / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as out:
                shutil.copyfileobj(archive.extractfile(item), out, MIB)
    return total


def download(day, stage):
    require(DAY.fullmatch(day), "invalid date")
    limit = min(MAX_BYTES, shutil.disk_usage(stage).free - RESERVE)
    require(limit > 0, "low local disk space")
    remote = (f"cd {REMOTE}/{day} && "
              "tar --format=ustar --hard-dereference -cf - verified.json files.json "
              "heijin_erp_pg_*.dump heijin_erp_pg_*.dump.sha256 attachments")
    with subprocess.Popen(SSH + [remote], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as proc:
        try:
            size = receive(proc.stdout, stage, limit)
            while proc.stdout.read(65536):
                pass
            require(proc.wait(timeout=30) == 0, "SSH download failed")
        except BaseException:
            proc.kill()
            raise
    return size


def receipt(day):
    return ROOT / (".verified-" + day)


def managed():
    points = []
    for path in ROOT.iterdir():
        if not DAY.fullmatch(path.name) or path.is_symlink() or not path.is_dir():
            continue
        mark = receipt(path.name)
        meta = path / "verified.json"
        if (mark.is_file() and not mark.is_symlink() and meta.is_file() and not meta.is_symlink()
                and mark.read_text().strip() == digest(meta)):
            points.append(path.name)
    return sorted(points)


def sync(now):
    local = managed()
    today = now.date()
    if local and local[-1] == today.isoformat() and len(local) <= 3:
        return {"status": "current", "day": local[-1], "files": checked_folder(ROOT / local[-1], local[-1])}
    result = subprocess.check_output(SSH + [
        f"cd {REMOTE} && find . -mindepth 2 -maxdepth 2 -type f -name verified.json -printf '%h\\n'"],
        stdin=subprocess.DEVNULL, text=True, timeout=45)
    dates = [line[2:] for line in result.splitlines() if line.startswith("./") and DAY.fullmatch(line[2:])]
    require(dates, "no recovery points")
    day = max(dates)
    require(date.fromisoformat(day) <= today and (not local or day >= local[-1]), "invalid server date")
    target = ROOT / day
    info = {"day": day, "status": "current"}
    if day not in local:
        require(not target.exists() and not target.is_symlink(), "unmanaged destination")
        with tempfile.TemporaryDirectory(prefix=".incoming-", dir=ROOT) as temp:
            stage = Path(temp)
            info["bytes"] = download(day, stage)
            info["files"] = checked_folder(stage, day)
            info["status"] = "downloaded"
            stamp = ROOT / ".receipt.tmp"
            stamp.write_text(digest(stage / "verified.json"))
            stamp.replace(receipt(day))
            stage.rename(target)
    points = managed()
    if len(points) > 3:
        # 删除前一次性核验全部受管日期，避免以损坏的副本替换最后可用的旧备份。
        for point in points:
            checked_folder(ROOT / point, point)
        for old in points[:-3]:
            shutil.rmtree(ROOT / old)
            receipt(old).unlink()
    elif day in local:
        info["files"] = checked_folder(target, day)
    if date.fromisoformat(day) < today - timedelta(days=int((now.hour, now.minute) < (3, 35))):
        info["status"] = "waiting_for_new_backup"
    return info


def main():
    os.umask(0o077)
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(not ROOT.is_symlink() and ROOT.stat().st_uid == os.getuid(), "unsafe root")
    ROOT.chmod(0o700)
    with (ROOT / ".sync.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_NB | fcntl.LOCK_EX)
        now = datetime.now(TZ)
        try:
            info = sync(now)
            code = int(info["status"] == "waiting_for_new_backup")
        except Exception as exc:
            info = {"status": "failed", "error": type(exc).__name__}
            if isinstance(exc, ValueError):
                info["reason"] = str(exc)[:100]
            code = 1
        info.update(checked_at=datetime.now(TZ).isoformat(), retained=managed(),
                    pending=sum(1 for _ in ROOT.glob(".incoming-*")))
        status = ROOT / ".status.tmp"
        status.write_text(json.dumps(info, indent=2) + "\n")
        status.replace(ROOT / ".status.json")
        return code


if __name__ == "__main__":
    raise SystemExit(main())
