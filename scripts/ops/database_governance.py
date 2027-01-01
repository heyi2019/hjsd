"""ERP 数据库治理检查。只解析源文件和脱敏快照，不加载应用或连接数据库。"""
from __future__ import annotations

import argparse
import ast
import base64
from collections import Counter
import json
from pathlib import Path
import re
import subprocess
import sys
import zlib

ROOT = Path(__file__).resolve().parents[2]
DOMAIN = "backend/app/domain/"
SCOPES = DOMAIN + "form_scopes.py"
SEED = "backend/app/settings/field_definitions/catalog_seed.py"
OPTIONS = "backend/app/shared/options/fixed_option_codes.py"
SEQUENCES = "backend/app/settings/field_definitions/option_sequences.py"
SOURCES = ("backend/app", "frontend/src", "frontend/H5")
TOOL = "scripts/ops/database_governance.py"


def relevant(path):
    return path.startswith(tuple(d + "/" for d in SOURCES)) and path.endswith((".py", ".ts", ".tsx"))


def git(root, *args, data=None):
    return subprocess.run(["git", *args], cwd=root, input=data, stdout=subprocess.PIPE,
                          check=True).stdout


def git_sources(root, staged):
    """只读实际 Git 索引（含部分暂存），不创建临时提交，不读取未暂存内容。"""
    cmd = ("ls-files", "-s", "-z") if staged else ("ls-tree", "-rz", "HEAD")
    records = git(root, *cmd, "--", *SOURCES).split(b"\0")
    objects = {}
    for record in filter(None, records):
        info, path = record.split(b"\t", 1)
        path = path.decode()
        if not relevant(path):
            continue
        mode, second, third = info.split()
        if mode not in (b"100644", b"100755") or (staged and third != b"0"):
            raise ValueError(f"请核对源码类型或解决冲突 {path}")
        objects[path] = second if staged else third
    raw = git(root, "cat-file", "--batch", data=b"".join(v + b"\n" for v in objects.values()))
    result = {}
    pos = 0
    for path, oid in objects.items():
        end = raw.index(b"\n", pos)
        actual, kind, size = raw[pos:end].split()
        if actual != oid or kind != b"blob":
            raise ValueError(f"无法读取 {path}")
        pos = end + 1
        result[path] = raw[pos:pos + int(size)].decode()
        pos += int(size) + 1
    return result


def work_sources(root, files=None):
    if files is None:
        return {p.relative_to(root).as_posix(): p.read_text(encoding="utf-8")
                for d in SOURCES for p in (root / d).rglob("*")
                if p.is_file() and not p.is_symlink() and relevant(p.relative_to(root).as_posix())}
    result = git_sources(root, False)
    for name in files:
        path = (root / name).resolve()
        key = path.relative_to(root).as_posix()
        if relevant(key):
            if path.exists():
                result[key] = path.read_text(encoding="utf-8")
            else:
                result.pop(key, None)
    return result


def binding(tree, name):
    for node in tree.body:
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            target = node.targets[0] if isinstance(node, ast.Assign) else node.target
            if isinstance(target, ast.Name) and target.id == name:
                return node.value
    raise ValueError(f"缺少注册定义 {name}")


def retired(tree, name):
    value = binding(tree, name)
    if not isinstance(value, ast.Call) or not value.args or not isinstance(value.args[0], ast.Set):
        raise ValueError(f"无法识别退役清单 {name}")
    keys = set()
    for item in value.args[0].elts:
        if isinstance(item, ast.Call) and name == "RETIRED_SEQUENCE_KEYS" and ast.unparse(item.func) == "option_sequence_key":
            continue  # 动态选项编号由编号契约测试覆盖
        keys.add(ast.literal_eval(item))
    return keys


def scan(src, snapshot=None):
    errors, review = set(), set()

    def unique(title, values):
        counts = Counter(values)
        for key, n in counts.items():
            if n > 1:
                errors.add(f"{title}重复 {key} × {n}")
        return set(counts)

    trees = {p: ast.parse(s, filename=p) for p, s in src.items()
             if p.startswith(DOMAIN) or p in (SEED, OPTIONS, SEQUENCES)}
    forms = binding(trees[SCOPES], "FORM_SCOPES")
    scopes = unique("表单作用域", [ast.literal_eval(x.args[0]) for x in forms.elts])
    old_forms = retired(trees[SCOPES], "RETIRED_FORM_SCOPES")
    old_options = retired(trees[OPTIONS], "RETIRED_OPTION_CODES")
    old_numbers = retired(trees[SEQUENCES], "RETIRED_SEQUENCE_KEYS")
    seed = trees[SEED]
    blob = ast.literal_eval(binding(seed, "_CATALOG_BLOB"))
    data = json.loads(zlib.decompress(base64.b64decode(blob, validate=True)))
    definitions = data["option_sets"]
    options = unique("初始化字典", [r["code"] for r in definitions])
    for row in definitions:
        unique(row["code"] + " 选项", [x["value"] for x in row["options"]])
    numbers = {x["value"] for row in definitions if row["code"] == "SEQUENCE_KEY" for x in row["options"]}
    for name, codes in (("作用域", scopes & old_forms), ("字典", options & old_options),
                        ("编号", numbers & old_numbers)):
        errors.update(f"退役{name}重新启用 {v}" for v in codes)

    system = binding(seed, "SYSTEM_FORM_FIELDS")
    unique("系统表单配置", map(ast.literal_eval, system.keys))
    pairs = [(scope, r[0]) for scope, rows in ast.literal_eval(system).items() for r in rows]
    fields = data["order_form_fields"]
    pairs.extend((r["order_type_code"], r["field_key"]) for r in fields)
    keys = unique("表单字段", pairs)
    for scope, key in keys:
        if scope not in scopes:
            errors.add(f"未注册表单字段 {scope}.{key}")
    for row in fields:
        scope = row["order_type_code"]
        condition = row.get("required_when") or {}
        for dep in ("field", "second_field"):
            key = condition.get(dep)
            if key and (scope, key) not in keys:
                review.add(f"核对动态条件依赖 {scope}.{row['field_key']} → {key}")

    tables, columns, storage = [], [], set()
    for path, tree in trees.items():
        if not path.startswith(DOMAIN):
            continue
        for cls in (x for x in tree.body if isinstance(x, ast.ClassDef)):
            attrs = [x for x in cls.body if isinstance(x, (ast.Assign, ast.AnnAssign))]
            names = [(x.targets[0] if isinstance(x, ast.Assign) else x.target, x.value) for x in attrs]
            table = next((ast.literal_eval(v) for k, v in names if isinstance(k, ast.Name)
                          and k.id == "__tablename__"), None)
            if not table:
                continue
            tables.append(table)
            mapped = [(k.id, v) for k, v in names if isinstance(k, ast.Name) and isinstance(v, ast.Call)
                      and ast.unparse(v.func).split(".")[-1] == "mapped_column"]
            unique(table + " 属性", [k for k, _ in mapped])
            physical = [v.args[0].value if v.args and isinstance(v.args[0], ast.Constant)
                        and isinstance(v.args[0].value, str) else k for k, v in mapped]
            unique(table + " 物理列", physical)
            storage.update(f"{table}.{k}" for k in physical)
            columns.extend((table, k) for k, _ in mapped)
    tables = unique("ORM 表名", tables)
    if not tables or not scopes or not options:
        raise ValueError("核心注册表为空，不能判定通过")
    words = set(re.findall(r"[A-Za-z_]\w*", "\n".join(
        s for p, s in src.items() if not p.startswith(DOMAIN) and p not in (SEED, OPTIONS, SEQUENCES)
        and "/api/types/" not in p and "/api/guest/" not in p)))
    for path, source in src.items():
        if not path.startswith(("frontend/src/", "frontend/H5/")):
            continue
        for code in re.findall(r"""\b(?:useOptionSet(?:WithHistory)?|configurableLabel)\(\s*["']([A-Z_0-9]+)["']""", source):
            if code in old_options:
                review.add(f"核对退役字典引用 {path} {code}")
        if path.startswith("frontend/src/shared/api/types/"):
            for key in re.findall(r"^  (\w+_\w+)\??:", source, re.M):
                if key not in words:
                    review.add(f"核对接口类型 {path} {key}")
    for table, key in columns:
        if key not in words:
            review.add(f"未找到业务侧同名引用 {table}.{key}")
    for code in options - words:
        review.add(f"核对字典动态使用 {code}")
    for row in fields:
        if not row.get("is_custom") and row["field_key"] not in words:
            review.add(f"核对表单动态使用 {row['order_type_code']}.{row['field_key']}")

    counts = dict(tables=len(tables), mapped=len(columns), scopes=len(scopes),
                  fields=len(keys), dictionaries=len(options))
    if snapshot is not None:
        if snapshot["format"] != 1 or not snapshot["revision"] or not snapshot["tables"]:
            raise ValueError("无效的数据库快照")
        counts["revision"] = snapshot["revision"]
        actual = set(snapshot["tables"]) - {"alembic_version"}
        for key in tables - actual:
            review.add(f"副本缺少 ORM 表 {key}")
        for key in actual - tables:
            review.add(f"副本额外表 {key}")
        if not snapshot["columns"]:
            raise ValueError("副本缺少物理列清单")
        for column in storage - set(snapshot["columns"]):
            if column.split(".", 1)[0] in actual:
                review.add(f"副本缺少声明列 {column}")
        for kind, old in (("options", old_options), ("sequences", old_numbers), ("scopes", old_forms)):
            for key in set(snapshot[kind]) & old:
                review.add(f"副本仍有退役配置 {kind} {key}")
        for key in set(snapshot["scopes"]) - scopes - old_forms:
            review.add(f"副本未注册作用域 {key}")
    return {"counts": counts, "errors": sorted(errors), "review": sorted(review)}


def main(argv=None, root=ROOT):
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--all", action="store_true", help="全量扫描工作目录，适用于独立发布快照")
    mode.add_argument("--staged", action="store_true", help="仅检查暂存树引入的问题")
    mode.add_argument("--files", nargs="+", help="只用指定工作区文件覆盖 HEAD")
    parser.add_argument("--snapshot", type=Path, help="隔离副本的元数据 JSON")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.staged:
            changed = git(root, "diff", "--cached", "--name-only", "--no-renames", "-z").decode().split("\0")
            if not args.snapshot and not any(relevant(p) or p == TOOL for p in changed):
                print('{"skipped":true}' if args.json else "数据库治理未涉及运行时代码")
                return 0
        snapshot = json.loads(args.snapshot.read_text()) if args.snapshot else None
        sources = git_sources(root, True) if args.staged else work_sources(root, args.files)
        result = scan(sources, snapshot)
        if not args.all and subprocess.run(["git", "rev-parse", "--verify", "--quiet", "HEAD"],
                                           cwd=root, stdout=subprocess.DEVNULL).returncode == 0:
            base = git_sources(root, False)
            if all(key in base for key in (SCOPES, SEED, OPTIONS, SEQUENCES)):
                previous = scan(base)
                for key in ("errors", "review"):
                    result[key] = sorted(set(result[key]) - set(previous[key]))
        if args.json:
            print(json.dumps(result, ensure_ascii=False))
        else:
            print("数据库治理", result["counts"])
            for key, title in (("errors", "阻断"), ("review", "复核")):
                print(title, len(result[key]))
                for item in result[key]:
                    print("  " + item)
        return int(bool(result["errors"]))
    except (OSError, subprocess.CalledProcessError, SyntaxError, ValueError, AttributeError,
            KeyError, TypeError, IndexError, zlib.error) as exc:
        print(f"数据库治理检查未完成，{exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
