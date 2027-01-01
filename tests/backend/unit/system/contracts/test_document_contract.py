"""TESTING-07 现行文档的接口、角色授权、迁移审查与数据结构须和项目同步。"""
from __future__ import annotations

import re
from importlib import import_module
from pkgutil import iter_modules
from urllib.parse import unquote, urlsplit

from alembic.config import Config
from alembic.script import ScriptDirectory

from _repo import BACKEND_DIR, REPO_ROOT

DOCS = REPO_ROOT / "docs"


def test_documented_endpoints_are_registered():
    """端点表中每项都要写全方法和路径，禁止重新列出已下线接口。"""
    from app.main import app

    routes = {(method, route.path) for route in app.routes for method in getattr(route, "methods", ())}
    contract = (DOCS / "接口与权限契约.md").read_text(encoding="utf-8")
    table = contract.split("## 2. 端点", 1)[1].split("### 2.1 ", 1)[0]
    documented = set()
    for row in table.strip().splitlines()[2:]:
        if not row.startswith("|"):
            continue
        for item in re.split("[、；]", row.split("|")[2].replace("`", "")):
            parts = item.strip().split()
            assert len(parts) == 2, f"请写全方法与路径 {item}"
            methods, path = parts
            path = urlsplit(path).path
            for method in methods.split("/"):
                documented.add((method, path if path == "/" else "/api" + path))
    assert ("GET", "/api/health") in documented
    assert documented <= routes, sorted(documented - routes)


def test_http_permission_index_matches_registered_dependencies():
    """逐条核对 HTTP 接口的会话和固定授权条件，包括任一授权与多重依赖。"""
    from inspect import getclosurevars

    from app.core.security import ALL_PERMISSIONS
    from app.main import app
    from app.settings.auth.session import get_current_user, require_permissions

    def dependencies(node):
        for child in node.dependencies:
            yield child.call
            yield from dependencies(child)

    factory_code = require_permissions("order.read").dependency.__code__
    actual = {}
    for route in app.routes:
        if not hasattr(route, "dependant") or not getattr(route, "methods", None):
            continue
        calls = list(dependencies(route.dependant))
        grants = set()
        for call in calls:
            if getattr(call, "__code__", None) is factory_code:
                rule = getclosurevars(call).nonlocals
                assert rule["codes"] and set(rule["codes"]) <= ALL_PERMISSIONS, route.path
                if rule["require_all"]:
                    grants.update(rule["codes"])
                else:
                    grants.add("/".join(sorted(rule["codes"])))
        if grants:
            assert get_current_user in calls, route.path
        gate = " + ".join(sorted(grants)) or ("会话" if get_current_user in calls else "独立")
        for method in route.methods:
            key = f"{method} {route.path.removeprefix('/api') or '/'}"
            assert key not in actual, key
            actual[key] = gate

    documented = {}
    for line in (DOCS / "接口授权索引.md").read_text(encoding="utf-8").splitlines():
        if line.startswith("| `"):
            gate, endpoints, *conditions = (cell.strip() for cell in line.strip("|").split("|"))
            if gate == "`会话`":
                assert len(conditions) == 1 and conditions[0], f"缺少会话接口的业务条件 {endpoints}"
                for code in re.findall(r"`([a-z][a-z0-9.-]*\.[a-z0-9.-]+)`", conditions[0]):
                    assert code in ALL_PERMISSIONS, f"业务条件引用未知权限 {code}"
            else:
                assert not conditions, line
            for endpoint in endpoints.split("、"):
                key = endpoint.strip("`")
                assert key not in documented, key
                documented[key] = gate.strip("`")
    assert documented == actual


def test_documented_role_permissions_match_backend():
    """权限表应完整且无重复，各预设角色的默认授权与后端逐项一致。"""
    from app.core.security import ALL_PERMISSIONS, ROLE_PERMISSIONS, ROLE_SUPER_ADMIN

    contract = (DOCS / "接口与权限契约.md").read_text(encoding="utf-8")
    section = contract.split("### 8.2 预设角色权限", 1)[1].split("\n### ", 1)[0]
    tables = [block for block in section.split("\n\n") if re.match(r"\|\s*#\s*\|\s*权限点\s*\|", block)]
    assert len(tables) == 1, "§8.2 应有一张预设角色权限表"
    header, _, *rows = tables[0].splitlines()
    roles = [cell.strip() for cell in header.strip("|").split("|")[2:-1]]
    assert sorted(roles) == sorted(ROLE_PERMISSIONS.keys() - {ROLE_SUPER_ADMIN})
    documented = {}
    for row in rows:
        cells = [cell.strip() for cell in row.strip("|").split("|")]
        assert len(cells) == len(roles) + 3, row
        code = cells[1].strip("`")
        assert code not in documented, f"权限重复 {code}"
        marks = cells[2:-1]
        assert set(marks) <= {"✔", "—"}, row
        documented[code] = {role for role, mark in zip(roles, marks) if mark == "✔"}
    assert documented.keys() == ALL_PERMISSIONS
    assert ROLE_PERMISSIONS[ROLE_SUPER_ADMIN] == documented.keys()
    for code, grants in documented.items():
        expected = {role for role in roles if code in ROLE_PERMISSIONS[role]}
        assert grants == expected, f"{code} 授权差异 {sorted(grants ^ expected)}"


def test_dictionary_matches_orm_tables_and_columns():
    """核对表集合、物理列分类及标注了字段数量的核心表。"""
    from app.domain.base import Base

    # 显式注册模型，独立执行时不依赖其他测试的导入顺序。
    for module in iter_modules([str(BACKEND_DIR / "app/domain")]):
        import_module(f"app.domain.{module.name}")
    tables = Base.metadata.tables
    dictionary = (DOCS / "数据字典.md").read_text(encoding="utf-8")
    inventory = dictionary.split("## 2. ", 1)[1].split("**已下线", 1)[0]
    listed = re.findall(r"`(\w+)(?:（[^）]+）)?`", inventory.split("| 域", 1)[1])
    assert sorted(listed) == sorted(tables), set(listed) ^ tables.keys()
    audit = {"id", "created_by", "updated_by", "created_at", "updated_at"}
    total = sum(len(table.c) for table in tables.values())
    common = sum(len(audit.intersection(table.c.keys())) for table in tables.values())
    teams = sum("team_id" in table.c for table in tables.values())
    counts = inventory.split("**字段计数", 1)[1].split("（`id`", 1)[0]
    reported = [int(value) for value in re.findall(r"\d+", counts)]
    assert reported == [len(tables), total, total - common, teams, common]
    core = dictionary.split("## 4. ", 1)[1].split("## 5. ", 1)[0]
    rows = re.findall(r"^\| `(\w+)`（(\d+)）\s*\|([^|]+)\|", core, re.M)
    assert {"orders", "cashflow", "deposits"} <= {name for name, _, _ in rows}
    for name, count, fields in rows:
        expected = set(tables[name].c.keys()) - audit - {"team_id"}
        assert sorted(re.findall(r"(\w+)（", fields)) == sorted(expected), name
        assert int(count) == len(expected), name


def test_dictionary_tracks_active_migration_chain():
    """仅核对仓库中的迁移链，不连接数据库。"""
    migrations = ScriptDirectory.from_config(Config(str(BACKEND_DIR / "alembic.ini")))
    chain = [migration.revision for migration in migrations.walk_revisions("base", "head")]
    dictionary = (DOCS / "数据字典.md").read_text(encoding="utf-8")
    summary = dictionary.split("9. 迁移活动链", 1)[1].split("。", 1)[0]
    assert re.findall(r"`(\d{4})`", summary) == chain[::-1]
    policy = dictionary.split('id="migration-policy"', 1)[1].split("\n\n", 1)[0]
    assert re.findall(r"目标版本\s*=\s*线上版本\s*\+\s*(\d+)", policy) == ["1"]
    assert chain[::-1] == [f"{number:04d}" for number in range(1, len(chain) + 1)]


def test_review_and_pr_follow_migration_and_permission_contracts():
    """审查清单与 PR 模板须引用现行迁移和权限规则，拦截旧禁令与过期权限数。"""
    from app.core.security import ALL_PERMISSIONS

    review = DOCS / "代码审查规范.md"
    template = REPO_ROOT / ".github/pull_request_template.md"
    for page in (review, template):
        body = page.read_text(encoding="utf-8")
        obsolete = re.search(r"(?:禁止?|不得|不允许|不|或)\s*(?:新增)?增量迁移", body)
        assert not obsolete, f"{page.name} 仍有旧迁移限制 {obsolete.group()}"
        for count in re.findall(r"权限点\s*[（(]?\s*(\d+)\s*项", body):
            assert int(count) == len(ALL_PERMISSIONS), page
        links = [urlsplit(unquote(link)) for link in re.findall(r"\]\(([^)]+)\)", body)]
        targets = {((page.parent / link.path).resolve(), link.fragment) for link in links if not link.scheme}
        assert (DOCS / "数据字典.md", "migration-policy") in targets, page
        assert (DOCS / "接口与权限契约.md", "82-预设角色权限") in targets, page


def test_document_index_and_relative_links():
    """从总目录直达现行规范，检查本地文件链接，忽略外站、锚点与代码片段。"""
    index = (DOCS / "README.md").read_text(encoding="utf-8")
    current = set(DOCS.glob("*.md")) - {DOCS / "README.md"}
    current.update(p for p in (DOCS / "testing").glob("*.md") if not re.search(r"_\d{8}", p.name))
    missing = [str(p.relative_to(DOCS)) for p in current if f"({p.relative_to(DOCS)})" not in index]
    assert not missing, sorted(missing)
    broken = []
    for page in DOCS.rglob("*.md"):
        if page.name == "测试用例库.md" or (DOCS / "archive" in page.parents and page.name != "README.md"):
            continue
        body = re.sub(r"```.*?```|`[^`\n]*`", "", page.read_text(encoding="utf-8"), flags=re.S)
        for target in re.findall(r"\]\((<[^>]+>|[^)\s]+)\)", body):
            url = urlsplit(target.strip("<>"))
            if url.scheme or url.netloc or not url.path:
                continue
            path = (page.parent / unquote(url.path)).resolve()
            # 本机巡检产物不会进入 Git 快照，即使开发机存在也不能作为文档链接。
            if path.is_relative_to(DOCS.parent / "outputs" / "performance") or not path.exists():
                broken.append((str(page.relative_to(DOCS)), target))
    assert not broken, broken
