"""TESTING-07 数据库治理静态检查与暂存范围隔离。"""
import base64
import json
import runpy
import subprocess
import zlib

import pytest

from _repo import REPO_ROOT
from scripts.checks.static_gates import STATIC_GATES

gate = runpy.run_path(str(REPO_ROOT / "scripts/ops/database_governance.py"))
scan = gate["scan"]
main = gate["main"]


def sources():
    return {gate[key]: (REPO_ROOT / gate[key]).read_text()
            for key in ("SEED", "SCOPES", "OPTIONS", "SEQUENCES")} | {
        gate["DOMAIN"] + "example.py": 'class Order:\n    __tablename__ = "orders"\n    amount = mapped_column()',
        "frontend/src/example.ts": "const amount = 10;",
    }


def test_governance_static_entry_and_review_only_findings():
    """未发现引用只提示复核。隔离副本的历史配置不触发删除。"""
    assert STATIC_GATES["数据库治理"][-1] == "--all"
    files = sources()
    files.pop("frontend/src/example.ts")
    result = scan(files, {"format": 1, "revision": "0023", "tables": ["orders", "alembic_version"],
                          "columns": ["orders.id"], "scopes": ["ORDEREDIT"], "options": ["POOL_TYPE"], "sequences": ["IMPORT"]})
    assert not result["errors"]
    assert "副本缺少声明列 orders.amount" in result["review"]
    for key in ("orders.amount", "ORDEREDIT", "POOL_TYPE", "IMPORT"):
        assert any(key in x for x in result["review"])


def test_governance_duplicate_physical_column_and_table():
    """同一物理列映射到两个属性、两次定义一张表均应阻断。"""
    files = sources()
    files[gate["DOMAIN"] + "example.py"] += '\n    old = mapped_column("amount")\nclass Other:\n    __tablename__ = "orders"'
    errors = scan(files)["errors"]
    assert any("物理列" in x and "amount" in x for x in errors)
    assert any("表名" in x and "orders" in x for x in errors)


def test_governance_retired_seed_entries_and_dangling_condition():
    """退役选项、编号、作用域和重复字段不得回流，动态依赖单列。"""
    files = sources()
    data = {"option_sets": [{"code": "POOL_TYPE", "options": []},
                            {"code": "SEQUENCE_KEY", "options": [{"value": "ATTACHMENT"}]}],
            "order_form_fields": [{"order_type_code": "ORDEREDIT", "field_key": "note",
                                   "required_when": {"field": "missing"}}] * 2}
    encoded = base64.b64encode(zlib.compress(json.dumps(data).encode())).decode()
    files[gate["SEED"]] = f'SYSTEM_FORM_FIELDS = {{}}\n_CATALOG_BLOB = "{encoded}"'
    result = scan(files)
    for name in ("POOL_TYPE", "ATTACHMENT", "ORDEREDIT.note", "表单字段重复"):
        assert any(name in x for x in result["errors"])
    assert any("missing" in x for x in result["review"])


def test_governance_staged_changes_ignore_worktree(tmp_path, monkeypatch):
    """暂存冲突不能被工作区修复掩盖，未暂存冲突不阻止独立提交。"""
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
                "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR"):
        monkeypatch.delenv(key, raising=False)

    def git(*args):
        subprocess.run(["git", "-c", "core.hooksPath=/dev/null", *args], cwd=tmp_path, check=True)

    git("init", "-q")
    for name, source in sources().items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source)
    git("add", "--", "backend/app", "frontend/src")
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base")
    path = tmp_path / gate["SCOPES"]
    original = path.read_text()
    broken = original.replace('FormScope("SYSORDER"', 'FormScope("SYSGAME"')
    path.write_text(broken)
    git("add", "--", gate["SCOPES"])
    path.write_text(original)
    assert main(["--staged"], tmp_path) == 1
    path.write_text(original + "\n")
    git("add", "--", gate["SCOPES"])
    path.write_text(broken)
    assert main(["--staged"], tmp_path) == 0
    assert main(["--files", gate["SCOPES"]], tmp_path) == 1
    assert main(["--files", "frontend/src/example.ts"], tmp_path) == 0


@pytest.mark.parametrize("source", ["invalid syntax !", "SYSTEM_FORM_FIELDS = {}\n_CATALOG_BLOB = 'bad'"])
def test_governance_invalid_source_is_not_success(tmp_path, source):
    """损坏的种子和无法解析的源码必须报告检查失败。"""
    for name, text in sources().items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source if name == gate["SEED"] else text)
    assert main(["--all"], tmp_path) == 2
