"""独立 SSH 执行器。仅更新运行容器已声明的只读应用目录挂载。"""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit


def digest(data):
    return hashlib.sha256(data).hexdigest()


def command(*args):
    return subprocess.check_output(args, text=True, timeout=120).strip()


def target(plan):
    service = plan["service"]
    cid = command("docker", "compose", "ps", "-q", service)
    if not cid or "\n" in cid:
        raise ValueError("服务必须有且只有一个运行实例")
    info = json.loads(command("docker", "inspect", "--format",
                              '{"id":"{{.Image}}","mounts":{{json .Mounts}}}', cid))
    if info["id"] != plan["image"]:
        raise ValueError("运行镜像已变化")
    mount = next((row for row in info["mounts"] if row["Destination"] == plan["mount"]
                  and row["Type"] == "bind" and not row["RW"]), None)
    if not mount:
        raise ValueError("未找到只读应用目录挂载，改用常规镜像增量通道")
    root = Path(mount["Source"]).resolve(strict=True)
    if not root.is_dir() or not root.is_relative_to("/opt") or root == Path("/opt"):
        raise ValueError("应用挂载必须位于 /opt 的子目录")
    return cid, root


def write_file(path, data, original=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
        tmp.flush()
        os.fsync(tmp.fileno())
        if original:
            os.fchown(tmp.fileno(), original.st_uid, original.st_gid)
        os.fchmod(tmp.fileno(), original.st_mode & 0o777 if original else 0o644)
    os.replace(tmp.name, path)


def verify(plan, cid, *, restored=False):
    # 静态目录通过 try_files 即时生效。其他服务重启后再检查。
    if plan["mount"] != "/usr/share/nginx/html/__increment":
        command("docker", "restart", "-t", "10", cid)
    for _ in range(15):
        try:
            if (command("docker", "inspect", "--format", "{{.State.Running}}", cid) == "true"
                    and command("curl", "-s", "--max-time", "5", "-o", "/dev/null",
                                "-w", "%{http_code}", plan["probe"]).startswith("2")):
                if (not restored and plan["mount"] == "/usr/share/nginx/html/__increment"
                        and "index.html" in plan["files"]):
                    html = subprocess.check_output(["curl", "-fsS", "--max-time", "5", plan["probe"]])
                    if digest(html) != plan["files"]["index.html"]["sha256"]:
                        raise RuntimeError("公网首页与候选文件不一致")
                return
        except subprocess.CalledProcessError:
            pass
        time.sleep(2)
    raise RuntimeError("容器或 HTTPS 验收未通过")


def apply(plan, root, cid, history, inspect_only):
    if plan["mount"] == "/usr/share/nginx/html/__increment":
        if any(n != "index.html" and not n.startswith("assets/") for n in plan["files"]):
            raise ValueError("员工静态入口只能发布 index.html 和 assets 下的资源")
    records = {}
    prior = {}
    for name in sorted(plan["files"], key=lambda entry: (entry.endswith("index.html"), entry)):
        item = plan["files"][name]
        path = root / name
        if not name or Path(name).is_absolute() or ".." in Path(name).parts or path.resolve() != path or not path.is_relative_to(root) or path == root:
            raise ValueError("目标不能越界或经过符号链接")
        data = base64.b64decode(item["content"], validate=True)
        if digest(data) != item["sha256"]:
            raise ValueError("文件摘要不一致")
        old = path.stat() if path.exists() else None
        prior[name] = digest(path.read_bytes()) if old else None
        if prior[name] != item["sha256"]:
            records[name] = path, data, old
    print(json.dumps({"previous": prior, "changed": list(records)}, ensure_ascii=False), flush=True)
    if inspect_only or not records:
        return
    if prior != plan.get("previous"):
        raise ValueError("缺少或不匹配的线上文件基准，请先 --inspect 并核对 previous")
    history.mkdir(mode=0o700, parents=True, exist_ok=True)
    backup = Path(tempfile.mkdtemp(prefix="increment-", dir=history))
    for name, (path, _, old) in records.items():
        if old:
            saved = backup / "original" / name
            saved.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, saved)
            if digest(saved.read_bytes()) != prior[name]:
                raise ValueError("备份期间目标已变化")
    receipt = {**plan, "files": {k: v["sha256"] for k, v in plan["files"].items()},
               "root": str(root), "time": int(time.time()), "status": "prepared"}
    if history.parent == Path("/opt/heijin/deploy"):
        receipt["release_base"] = (history.parent.parent / "VERSION").read_text().strip()
        receipt["order_ns"] = time.time_ns()
    def record(status):
        receipt["status"] = status
        write_file(backup / "receipt.json", json.dumps(receipt, indent=2).encode())
    record("prepared")
    print("备份与记录", backup, flush=True)
    if target(plan) != (cid, root):
        raise ValueError("服务实例已变化")
    touched = []
    try:
        for name, (path, data, old) in records.items():
            write_file(path, data, old)
            touched.append(name)
            if digest(path.read_bytes()) != plan["files"][name]["sha256"]:
                raise ValueError("落盘校验失败")
        verify(plan, cid)
        record("verified")
    except BaseException:
        for name in reversed(touched):
            path, _, old = records[name]
            if old:
                write_file(path, (backup / "original" / name).read_bytes(), old)
            else:
                path.unlink(missing_ok=True)
        record("restored_pending_health")
        verify(plan, cid, restored=True)
        record("rolled_back")
        raise


def main():
    raw = sys.stdin.buffer.read()
    if digest(raw) != sys.argv[1] or sys.argv[2] not in ("inspect", "apply"):
        raise ValueError("传输校验失败")
    plan = json.loads(raw)
    project = Path(plan["project"]).resolve(strict=True)
    if not project.is_relative_to("/opt") or urlsplit(plan["probe"]).scheme != "https":
        raise ValueError("项目目录或验收地址无效")
    os.chdir(project)
    if sys.argv[2] == "inspect":
        cid, root = target(plan)
        apply(plan, root, cid, None, True)
        return
    with (project / ".local-cd.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        cid, root = target(plan)
        apply(plan, root, cid, project / ".increment-history", False)


if __name__ == "__main__":
    main()
