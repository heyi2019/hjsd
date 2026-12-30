"""TESTING-07 现行文档的接口、数据结构与阅读入口须和项目同步。"""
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
            if not (page.parent / unquote(url.path)).exists():
                broken.append((str(page.relative_to(DOCS)), target))
    assert not broken, broken
