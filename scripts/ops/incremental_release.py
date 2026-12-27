#!/usr/bin/env python3
"""增量上线。默认仅计划；常规版本沿用 local_release，文件发布只处理明确列出的文件。"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
APPLIER = HERE / "release" / "apply_files.py"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def package(args):
    config = json.loads(args.manifest.read_text())
    if args.static_dir:
        directory = args.static_dir.resolve(strict=True)
        if config.get("files") or config.get("mount") != "/usr/share/nginx/html/__increment":
            raise ValueError("--static-dir 只从已构建的员工入口生成文件清单")
        config["files"] = {"index.html": str(directory / "index.html")}
        assets = directory / "assets"
        if not assets.is_dir() or assets.is_symlink():
            raise ValueError("构建产物缺少 assets 目录")
        for page in assets.rglob("*"):
            if page.is_symlink() or page.suffix in {".map", ".gz", ".br"}:
                raise ValueError(f"需使用无源码映射、无预压缩的构建产物：{page}")
            if page.is_file():
                config["files"][page.relative_to(directory).as_posix()] = str(page)
        html = (directory / "index.html").read_text()
        refs = re.findall(r'(?:href|src)="/(assets/[^"]+)"', html)
        if not refs or not set(refs) <= config["files"].keys():
            raise ValueError("首页缺少构建资源或引用不完整")
    required = {"project", "service", "mount", "image", "probe", "files"}
    if set(config) - {"previous", "source_commits"} != required or not isinstance(config["files"], dict) or not config["files"]:
        raise ValueError("清单须填写 project、service、mount、image、probe 和非空 files")
    if not re.fullmatch(r"/opt/[\w.-]+(?:/[\w.-]+)*", config["project"]) or ".." in Path(config["project"]).parts:
        raise ValueError("项目目录无效")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", config["service"]):
        raise ValueError("服务名无效")
    if not config["probe"].startswith("https://") or not re.fullmatch(r"sha256:[0-9a-f]{64}", config["image"]):
        raise ValueError("须明确 HTTPS 验收地址和运行镜像 ID")
    files = {}
    for destination, source in config["files"].items():
        path = Path(destination)
        if (path.is_absolute() or str(path) != destination or not path.parts or
                any(not re.fullmatch(r"[\w@+-][\w.@+-]*", part) for part in path.parts)
                or path.suffix.lower() in {".pem", ".key", ".env", ".sql", ".sqlite", ".db", ".p12"}):
            raise ValueError(f"不支持的应用文件路径 {destination}")
        local = args.manifest.resolve().parent / source
        if local.is_symlink() or not local.is_file():
            raise ValueError(f"缺少普通文件 {local}")
        data = local.read_bytes()
        files[destination] = {"sha256": digest(data), "content": base64.b64encode(data).decode()}
    config["files"] = files
    config["commit"] = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    if config["project"] == "/opt/heijin/deploy" and "source_commits" not in config:
        raise ValueError("ERP 增量须明确填写本次变更的 source_commits，禁止按当前分支猜测来源")
    sources = config.setdefault("source_commits", [config["commit"]])
    if not isinstance(sources, list) or not sources:
        raise ValueError("须按应用顺序列出增量源码提交")
    for source in sources:
        if (not isinstance(source, str) or not re.fullmatch("[a-f0-9]{40}", source)
                or subprocess.run(["git", "merge-base", "--is-ancestor", source, "HEAD"], cwd=ROOT).returncode):
            raise ValueError("增量来源必须是当前源码包含的完整提交")
    config["runner"] = digest(APPLIER.read_bytes())
    return json.dumps(config, sort_keys=True, separators=(",", ":")).encode()


def static_config(commit, state, plan):
    import release_warmup as warm

    base = state.get("commit")
    if (not base or plan.get("base") != base or not warm.static_scope(plan)
            or warm.release.git("show", f"{commit}:VERSION") != state["version"]):
        raise ValueError("非同版本员工端局部更新，请走常规发布")
    inventory = state.get("increments") or {}
    if inventory.get("base") != state["version"] or not isinstance(inventory.get("commits"), list):
        raise ValueError("缺少线上增量清单")
    for prior in inventory["commits"]:
        warm.release.git("merge-base", "--is-ancestor", prior, commit)
    sources = warm.release.git("rev-list", "--reverse", base + ".." + commit, "--",
                               "frontend/src", "frontend/H5").splitlines()
    if not sources:
        raise ValueError("无员工端源码变更")
    return {"project": "/opt/heijin/deploy", "service": "frontend",
            "mount": "/usr/share/nginx/html/__increment", "image": state["frontend_image"],
            "probe": "https://jr1y.work/", "source_commits": sources}


def static_release(args):
    """只允许使用经过同批检查的同版本员工入口，复用现有文件发布的锁、备份和回滚。"""
    import release_warmup as warm

    release = warm.release
    commit = release.git("rev-parse", "HEAD")
    if release.git("status", "--porcelain") or release.git("branch", "--show-current") != "dev":
        raise ValueError("需在干净的 dev 提交上检查静态增量")
    state = release.select_production_route("auto", None)
    plan = release.release_test_plan(commit, state)
    config = static_config(commit, state, plan)
    batch, expected = warm.checked_batch(commit, state["version"], plan)
    manifest = batch / "manifest.json"
    runner = APPLIER.read_text()
    ssh = [*release.ssh_command(), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", args.host]

    def prepare():
        warm.CACHE.atomic_json(manifest, config)
        raw = package(argparse.Namespace(manifest=manifest, static_dir=batch / "dist"))
        parsed = json.loads(raw)
        hashes = {name: item["sha256"] for name, item in parsed["files"].items()}
        if (parsed["runner"] != digest(runner.encode()) or parsed["commit"] != commit
                or hashes != expected):
            raise ValueError("预检期间提交、执行器或产物已变化")
        return raw

    def remote(raw, action):
        command = shlex.join(["python3", "-c", runner, digest(raw), action])
        return subprocess.check_output([*ssh, command], input=raw)

    raw = prepare()
    observed = json.loads(remote(raw, "inspect"))
    config["previous"] = observed["previous"]
    if set(config["previous"]) != set(json.loads(raw)["files"]):
        raise ValueError("服务器未完整核对静态文件")
    raw = prepare()
    fingerprint = digest(args.host.encode() + b"\0" + raw)
    print(json.dumps(dict(commit=commit, changed=len(observed["changed"]), fingerprint=fingerprint)))
    if args.apply:
        if args.apply != fingerprint or release.remote_state() != state:
            raise ValueError("静态文件、提交或线上基准已变化，须重新预检")
        warm.checked_batch(commit, state["version"], plan)
        print(remote(raw, "apply").decode())
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["plan", "check", "prepare", "deploy", "files", "static"], nargs="?", default="plan")
    parser.add_argument("bundle", nargs="?")
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--static-dir", type=Path, help="从已验收的员工前端产物固化首页和 assets")
    parser.add_argument("--host", default="heijin-prod")
    parser.add_argument("--apply", metavar="SHA256")
    parser.add_argument("--inspect", action="store_true", help="只读核对服务器上的真实文件和镜像")
    args, rest = parser.parse_known_args()
    if args.action == "static":
        if (rest or args.bundle or args.manifest or args.static_dir or args.host != "heijin-prod"
                or bool(args.inspect) == bool(args.apply)):
            parser.error("static --inspect 或 static --apply <预检摘要>")
        return static_release(args)
    if args.action != "files":
        if args.manifest or args.static_dir or args.apply or args.inspect or args.host != "heijin-prod":
            parser.error("文件模式参数只能用于 files")
        command = [sys.executable, str(HERE / "local_release.py")]
        return subprocess.call(command + (sys.argv[1:] or ["plan"]), cwd=ROOT)
    if rest or args.bundle or not args.manifest or (args.apply and args.inspect):
        parser.error("files --manifest 路径 [--inspect | --apply 预检摘要]")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", args.host):
        parser.error("请使用 SSH 配置别名")
    raw = package(args)
    plan = json.loads(raw)
    plan["files"] = {k: v["sha256"] for k, v in plan["files"].items()}
    fingerprint = digest(args.host.encode() + b"\0" + raw)
    print(json.dumps({"host": args.host, **plan, "fingerprint": fingerprint}, ensure_ascii=False, indent=2), flush=True)
    if not args.apply and not args.inspect:
        print("本地预检完成，未联网或发布。")
        return 0
    if args.apply and args.apply != fingerprint:
        parser.error("候选、主机或文件已变化，请重新预检")
    if args.apply and set(plan.get("previous") or {}) != set(plan["files"]):
        parser.error("请先 --inspect，将核对后的 previous 加入清单")
    script = APPLIER.read_text()
    if digest(script.encode()) != plan["runner"]:
        raise ValueError("执行器已变化")
    remote = shlex.join(["python3", "-c", script, digest(raw), "apply" if args.apply else "inspect"])
    subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", args.host, remote],
                   input=raw, check=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        print("增量发布中止：", exc if not isinstance(exc, subprocess.CalledProcessError) else exc.returncode,
              file=sys.stderr)
        sys.exit(1)
