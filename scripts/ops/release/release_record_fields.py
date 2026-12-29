"""候选提交的迁移编号与待发布章节组件版本字段。"""
from __future__ import annotations

import ast
from configparser import ConfigParser, Error as ConfigError
from pathlib import Path, PurePosixPath
import re
import subprocess


def _revision_pair(source: str) -> tuple[str, str | None]:
    """仅读取声明，不导入或执行迁移。"""
    values = {}
    for node in ast.parse(source).body:
        if isinstance(node, ast.Assign):
            targets = node.targets
        elif isinstance(node, ast.AnnAssign):
            targets = [node.target]
        else:
            continue
        for target in targets:
            if not isinstance(target, ast.Name) or target.id not in ("revision", "down_revision"):
                continue
            if target.id in values:
                raise ValueError("迁移编号重复声明")
            values[target.id] = ast.literal_eval(node.value)
    revision, parent = values.get("revision"), values.get("down_revision")
    if not isinstance(revision, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", revision):
        raise ValueError("Alembic 迁移须声明有效的 revision")
    if parent is not None and not isinstance(parent, str):
        raise ValueError("仅支持单链迁移")
    return revision, parent


def candidate_migration_revision(commit: str) -> str:
    """沿候选提交的活动迁移单链核对唯一 head，无需连接数据库。"""
    def git(*args: str) -> str:
        return subprocess.run(
            ["git", *args], check=True, capture_output=True, encoding="utf-8",
        ).stdout

    try:
        config = ConfigParser(defaults={"here": "backend"})
        config.read_string(git("show", f"{commit}:backend/alembic.ini"))
        location = config.get("alembic", "version_locations")
        active = PurePosixPath(location)
        if not location or active.is_absolute() or ".." in active.parts:
            raise ValueError("Alembic 活动迁移目录须位于仓库内")

        names = git("ls-tree", "-z", "--name-only", f"{commit}:{active}").split("\0")
        files = [name for name in names if name.endswith(".py") and not name.startswith("_")]
        parents = dict(_revision_pair(git("show", f"{commit}:{active / name}")) for name in files)
        heads = set(parents).difference(parents.values())
        if len(parents) != len(files) or len(heads) != 1:
            raise ValueError("迁移编号及活动链末端必须唯一")
        head = current = heads.pop()
        while current is not None:
            if current not in parents:
                raise ValueError("迁移链断开或循环")
            current = parents.pop(current)
        if parents:
            raise ValueError("迁移文件未全部接入活动链")
        return head
    except (ConfigError, OSError, subprocess.CalledProcessError, SyntaxError, ValueError) as exc:
        raise SystemExit(f"✗ 无法从候选提交 {commit} 读取数据库迁移编号：{exc}") from exc


# 仅排除明确位于桌面容器内的单选择器平铺规则。混合选择器、嵌套等保留给共用判断。
_DESKTOP_RULE = re.compile(
    r"(?:\A|(?<=\}))\s*\.(?:settings-desktop|finance-desktop|operations-desktop|customers-desktop|page-content--desktop)"
    r"(?=[\s.:\[>#])[^,{}]*\{[^{}]*\}"
)


def _desktop_styles_only(base: str, head: str, path: str) -> bool:
    def source(commit: str) -> str:
        if not subprocess.check_output(["git", "ls-tree", "--name-only", commit, "--", path]):
            return ""
        return subprocess.check_output(["git", "show", f"{commit}:{path}"], text=True)

    before, after = source(base), source(head)
    return before != after and _DESKTOP_RULE.sub("", before).strip() == _DESKTOP_RULE.sub("", after).strip()


def _platform_notes(base: str, head: str) -> str:
    """仅公开已知功能名称。提交标题、路径和内部测试细节留在审查摘要。"""
    domains = {
        "business": "业务中心", "customers": "客户中心", "finance": "资金中心",
        "operations": "经营中心", "settings": "设置", "workbench": "工作台",
        "app": "应用导航与启动", "shared": "公共组件", "core": "系统服务",
    }
    features = {
        "business/orders": "订单台账", "business/inventory": "库存台账", "business/installments": "分期与回款",
        "finance/overview": "资金总览", "finance/cashflow": "资金明细", "finance/studio": "工作室运营",
        "finance/reconciliation": "资金对账", "finance/deposits": "押金", "finance/payroll": "工资发放",
        "settings/users": "人员与权限", "settings/version_history": "版本记录", "app/version_update": "更新通知",
    }
    groups = {"PC": set(), "H5": set(), "双端共用": set()}
    paths = subprocess.check_output(["git", "diff", "--name-only", "-z", "--no-renames", base, head, "--",
                                     "frontend/src", "frontend/H5", "backend/app"], text=True)
    for path in paths.split("\0"):
        parts = PurePosixPath(path).parts
        if len(parts) < 4 or not path.endswith((".ts", ".tsx", ".css", ".py")):
            continue
        area = features.get("/".join(parts[2:4]), domains.get(parts[2]))
        if not area:
            continue
        # src 下的共享业务逻辑也服务 H5，只有显式桌面实现才单列为 PC。
        scope = "双端共用"
        if parts[1] == "H5":
            scope = "H5"
        elif parts[0] == "frontend" and (
            any(p.lower().startswith("desktop") or p.lower() == "pc" for p in parts[2:])
            or (path.endswith(".css") and _desktop_styles_only(base, head, path))
        ):
            scope = "PC"
        groups[scope].add(area)
    sections = []
    for scope, areas in groups.items():
        if not areas:
            continue
        title = "双端共用更新内容" if scope == "双端共用" else f"{scope} 更新内容"
        sections.append(f"**{title}**\n\n- 【{scope}】调整了{'、'.join(sorted(areas))}。")
    return "\n\n".join(sections)


def _client_version(commit: str, path: str) -> str | None:
    if not subprocess.check_output(["git", "ls-tree", "--name-only", commit, "--", path]):
        return None
    value = subprocess.check_output(["git", "show", f"{commit}:{path}"], text=True).strip()
    if not re.fullmatch(r"\d+\.\d+\.\d+", value):
        raise SystemExit(f"✗ {path} 版本号无效")
    return value


def _updated_clients(public: str) -> set[str]:
    """与版本记录页一致，逐条标记优先于分组标题，未分端的旧说明两端可见。"""
    scopes = set()
    group = None
    for line in public.splitlines():
        if line.startswith("**"):
            heading = re.fullmatch(r"\*\*(PC|H5|双端共用|两端共用)(?:\s*更新内容)?\*\*", line.strip())
            group = heading[1] if heading else None
            continue
        item = re.fullmatch(r"-\s+(?:【(PC|H5|双端共用|两端共用)】)?\s*(.*)", line.rstrip())
        if not item or not item[2] or re.fullmatch(r"本次(?:无独立|无共用|未)更新。?", item[2]):
            continue
        scope = item[1] or group
        scopes.update((scope,) if scope in ("PC", "H5") else ("PC", "H5"))
    return scopes


def _client_versions(public: str, base: str, head: str, write: bool) -> dict[str, str]:
    """只推进有更新的端，显式升版优先。重复生成始终相对同一基线。"""
    scopes = _updated_clients(public)
    versions = {}
    changes = {}
    for client, filename in (("PC", "frontend/VERSION"), ("H5", "frontend/H5/VERSION")):
        current = _client_version(head, filename)
        if current is None:
            continue
        previous = _client_version(base, filename)
        if previous and client in scopes and current == previous:
            prefix, patch = previous.rsplit(".", 1)
            current = f"{prefix}.{int(patch) + 1}"
            if write:
                path = Path(filename)
                if path.read_text().strip() not in (previous, current):
                    raise SystemExit(f"✗ {filename} 有其他未提交版本，不能覆盖")
                changes[path] = current
        elif previous and client not in scopes and current != previous:
            raise SystemExit(f"✗ {client} 没有更新，应保留 {previous}")
        versions[f"{client} 版本"] = f"V{current}"
    for path, value in changes.items():
        path.write_text(value + "\n", encoding="utf-8")
    return versions


def with_release_component_versions(section: str, version: str, revision: str, *, base: str, head: str,
                                    write_versions: bool = False) -> str:
    """按候选生成版本字段和分端草稿，保留已核对的业务说明。"""
    versions = {
        "前端版本": f"V{version}",
        "后端版本": f"V{version}",
        "数据库迁移编号": f"`{revision}`",
    }
    metadata, separator, details = section.partition("\n#### ")
    heading, _, body = details.partition("\n")
    public = re.split(r"^#### |^<!-- release-commits:start -->", body, maxsplit=1, flags=re.M)[0]
    if heading.strip() == "本次更新内容" and public.strip() in ("", "- 待结合本轮提交核对、补充业务更新说明。"):
        suffix = body[len(public):]
        public = _platform_notes(base, head)
        details = heading + "\n\n" + public + "\n\n" + suffix
    versions.update(_client_versions(public, base, head, write_versions))
    names = "|".join(map(re.escape, versions))
    metadata = re.sub(rf"^\*\*(?:{names})：\*\*[^\n]*\n\n?", "", metadata, flags=re.M)
    block = "\n\n".join(f"**{name}：** {value}" for name, value in versions.items())
    metadata = re.sub(
        r"^\*\*发布日期：\*\* 待发布[^\S\n]*$",
        lambda date: f"{block}\n\n{date[0]}", metadata, count=1, flags=re.M,
    )
    return metadata + separator + details
