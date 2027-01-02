#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""宜游轩 ERP 测试用例库生成器（A—F + SYS 测试编号体系）。

扫描后端 pytest、前端 Vitest 和 Playwright 测试文件，自动生成：
  - docs/testing/测试用例库.csv   （12 核心字段 + 测试名称/功能名称/关联旧编号/流程编号/备注）
  - docs/testing/测试场景映射.csv（复用流程、场景编号与断言）
  - docs/testing/测试用例库.md    （只刷新自动化区块，保留手工章节）
  - tests/backend/_report/case_index.json   （nodeid -> 测试用例编号，供执行记录器关联）
  - tests/backend/_report/case_number_map.json（本地持久化序号；不入库）

编号规则：<类型>-<功能编号>-<至少三位的序号>，类型=UT/IT/E2E，功能编号见《测试元数据台账.csv》的 FEATURE 记录。
类型判定：后端落在 run_regression.py 的 unit 组 -> UT，其余 -> IT；前端 vitest -> IT。
幂等：重复运行只追加新用例序号，已分配编号冻结。该 map 不入库，全新 checkout /
CI 缺失时由 _load_number_map() 从用例主表和场景映射自举恢复，否则按排序
重排编号会与入库快照错位（实测 2666 条里 1640 条漂移）。

文件 -> 功能 -> 模块(A/B/C/D/E/F/SYS) 的映射统一取自 tests/config/catalog.py（单一事实源）。
"""
from __future__ import annotations

import ast
import csv
import json
import os
import re
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

if __package__:
    from . import _case_logic as logic
else:
    import _case_logic as logic

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # /Users/aries/黑金时代
BACKEND = os.path.join(REPO, "backend")
FRONTEND = os.path.join(REPO, "frontend")
# 功能编号由 catalog.load_registry() 从合并台账 FEATURE 记录读取，本脚本不直接引用台账路径。
OUT_CSV = os.path.join(REPO, "docs/testing", "测试用例库.csv")
OUT_MD = os.path.join(REPO, "docs/testing", "测试用例库.md")
AUTO_BEGIN = "<!-- CASE_LIBRARY_AUTO_BEGIN -->"
AUTO_END = "<!-- CASE_LIBRARY_AUTO_END -->"
REPORT_DIR = os.path.join(REPO, "tests", "backend", "_report")
CASE_MAP = os.path.join(REPORT_DIR, "case_number_map.json")
CASE_INDEX = os.path.join(REPORT_DIR, "case_index.json")
CASE_MIGRATIONS = os.path.join(REPO, "tests", "config", "case_classification_migrations.json")

# 统一目录（单一事实源）
sys.path.insert(0, os.path.join(REPO, "tests", "config"))
from case_priority import (  # noqa: E402
    case_priority, checks_access_denial, checks_critical_result, uses_default_priority,
    case_review_key, load_case_reviews,
)
from catalog import (  # noqa: E402
    BACKEND_FILE_TO_FUNC,
    CROSS_FLOW_LABEL,
    backend_file_modules,
    e2e_file_modules,
    e2e_func_for,
    frontend_func_for,
    frontend_file_modules,
    frontend_test_files,
    is_frontend_test,
    load_registry,
    validate_backend_test_names,
)

# Playwright 的结构性调用：命中 `test` + `(` 但本身不是用例（见 scan_ts 说明）。
E2E_STRUCTURAL = frozenset({
    "describe", "beforeEach", "afterEach", "beforeAll", "afterAll",
    "use", "extend", "step", "slow", "fail", "setTimeout",
})


# ---------------------------------------------------------------------------
# 扫描测试函数
# ---------------------------------------------------------------------------
def scan_py(path: str):
    """返回 [(限定名, docstring, 函数源码)]。

    限定名必须带类名（`TestX::test_y`）：
      - 不同 Test 类下允许同名方法，只用函数名会让它们撞同一个编号；
      - `case_index.json` 的 nodeid 要与 pytest 真实 nodeid 逐字一致，否则执行记录
        关联不到编号，结果是「测了但报告里永远显示未执行」。
    只收模块级与类级函数 —— pytest 不会收集嵌套在其他函数里的 test_*。
    """
    src = open(path, encoding="utf-8").read()
    try:
        tree = ast.parse(src)
    except SyntaxError:
        return []
    out: list = []

    def _emit(node, prefix: str) -> None:
        out.append((prefix + node.name, ast.get_docstring(node),
                    ast.get_source_segment(src, node) or ""))

    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name.startswith("test_"):
            _emit(node, "")
        elif isinstance(node, ast.ClassDef):
            for sub in node.body:
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)) and sub.name.startswith("test_"):
                    _emit(sub, f"{node.name}::")
    return out


TS_TOKEN = re.compile(r'\b(it|test)\b\s*((?:\.\s*[A-Za-z_$][\w$]*\s*)*)\(')


def _read_js_string(src: str, i: int) -> tuple[str | None, int]:
    """从 i 处的引号开始读一个 JS 字符串字面量，返回 (值, 结束位置)。

    必须自己走一遍而不是用正则 `[\'"]([^\'"]+)[\'"]`：标题里合法地含引号
    （如 `空路径 '/' 重定向到工作台`、`（不走 '-' 兜底）`）时，正则会从内层引号
    处截断，导致用例库里存的是半截标题、运行时永远对不上。

    模板字符串里的 `${...}` 也必须整体原样保留并跳过：其中可以嵌套反引号
    （如 `` `走查：${x ? "A" : `${n} 个`}` ``），逐字符扫描会把内层反引号当成
    本模板的结束符，同样截出半句标题。
    """
    if i >= len(src) or src[i] not in "\"'`":
        return None, i
    quote = src[i]
    out: list[str] = []
    j = i + 1
    while j < len(src):
        ch = src[j]
        if ch == "\\" and j + 1 < len(src):
            nxt = src[j + 1]
            out.append({"n": "\n", "t": "\t", "r": "\r"}.get(nxt, nxt))
            j += 2
            continue
        if quote == "`" and ch == "$" and j + 1 < len(src) and src[j + 1] == "{":
            end = _skip_braces(src, j + 1)
            out.append(src[j:end])
            j = end
            continue
        if ch == quote:
            return "".join(out), j + 1
        out.append(ch)
        j += 1
    return None, i


def _skip_braces(src: str, i: int) -> int:
    """i 指向 `{`，返回与之配对的 `}` 之后的位置（跳过字符串与嵌套模板）。"""
    depth = 0
    j = i
    while j < len(src):
        ch = src[j]
        if ch in "\"'`":
            val, j2 = _read_js_string(src, j)
            j = j2 if val is not None else j + 1
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return j + 1
        j += 1
    return len(src)


_BRACKET_PAIRS = {"(": ")", "[": "]", "{": "}"}


# 正则字符类中的引号不属于字符串，不能让一个用例吞掉之后的回调。
_JS_REGEX = re.compile(r"/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\[\n])+/[a-z]*")


def _skip_balanced(src: str, i: int) -> int:
    """i 指向 `(`/`[`/`{`，返回与之配对的闭括号之后的位置。

    必须用**栈**同时跟踪三种括号，不能只数目标括号：Playwright 的回调参数常写成
    解构形式 `async ({ page, request }) => {...}`，只数圆括号会让 `test(` 与解构
    里的 `)` 提前配对，回调体被截成半句（实测使 E2E 用例的合格标准全部退化为
    「正常执行不抛异常」，把「提取失败」伪装成「测试薄弱」）。
    """
    if i >= len(src) or src[i] not in _BRACKET_PAIRS:
        return i
    stack: list[str] = []
    j = i
    while j < len(src):
        ch = src[j]
        if ch in "\"'`":
            val, j2 = _read_js_string(src, j)
            j = j2 if val is not None else j + 1
            continue
        if ch == "/" and not src.startswith(("//", "/*"), j) and src[i:j].rstrip().endswith(("(", ",", "=", ":")):
            if regex := _JS_REGEX.match(src, j):
                j = regex.end()
                continue
        # 字符串已跳过。正则字面量中的转义括号（如 /gradient\(/）不参与调用配对。
        if ch == "\\":
            j += 2
            continue
        if ch in _BRACKET_PAIRS:
            stack.append(_BRACKET_PAIRS[ch])
        elif ch in ")]}":
            if stack and ch == stack[-1]:
                stack.pop()
                if not stack:
                    return j + 1
            # 不配对的闭括号直接忽略，容忍源码片段不完整
        j += 1
    return len(src)


def scan_ts(path: str, exclude_methods: frozenset = frozenset()):
    """返回 [(标题, None, 回调体)]。

    支持 `it("t")` / `test("t")` / `it.skip("t")` / `it.each([...])("t")`。
    `it.each` 保留原始模板（`%s` 等占位符）作为**一条**用例 —— 与后端
    `parametrize` 一个函数一条用例同构；运行时展开的多个变体由执行记录器
    按通配归并回这一条。

    回调体用于提取合格标准（`expect(...)` 断言）。注意 `it.each([...])("标题", cb)`
    有两组括号：`close` 是第一组（参数列表）的结尾，回调体要取**第二组**括号内的内容。

    `exclude_methods`：按链式方法名排除结构性调用。Playwright 惯用
    `test.describe("分组", () => {...})` / `test.describe.serial(...)`，它们同样
    命中 `test` + `(` 的模式且第一个参数就是字符串，不排除会被当作用例，
    凭空多出若干条「用例」（vitest 侧不受影响，故默认不排除）。
    """
    src = open(path, encoding="utf-8").read()
    out: list[tuple[str, None, str]] = []
    for m in TS_TOKEN.finditer(src):
        if exclude_methods:
            chain = re.findall(r'\.\s*([A-Za-z_$][\w$]*)', m.group(2) or "")
            if any(c in exclude_methods for c in chain):
                continue
        open_paren = m.end() - 1
        close = _skip_balanced(src, open_paren)
        j = open_paren + 1
        while j < len(src) and src[j] in " \t\r\n":
            j += 1
        title: str | None = None
        title_end = 0
        body_close = close
        if j < len(src) and src[j] in "\"'`":
            title, title_end = _read_js_string(src, j)
        if title is None:
            # it.each([...])("标题") —— 参数列表之后紧跟的第二组括号才是标题
            k = close
            while k < len(src) and src[k] in " \t\r\n":
                k += 1
            if k < len(src) and src[k] == "(":
                body_close = _skip_balanced(src, k)
                k += 1
                while k < len(src) and src[k] in " \t\r\n":
                    k += 1
                if k < len(src) and src[k] in "\"'`":
                    title, title_end = _read_js_string(src, k)
        if title:
            out.append((title, None, src[title_end:max(title_end, body_close - 1)]))
    return out


# ---------------------------------------------------------------------------
# 提取 测试方法 / 合格标准 / 优先级 / 前置条件 / 输入数据
# ---------------------------------------------------------------------------
CALL_PATTERNS = [
    (re.compile(r'(?:client|api|requests)\.(get|post|put|delete|patch)\(\s*[\'"]([^\'"]+)[\'"]'),
     lambda m: f"{m.group(1).upper()} {m.group(2)}"),
    (re.compile(r'\b(post_event|create_order|reverse_cashflow|create_installment|pay|deliver|'
                r'allocate_number|to_money|mask_phone|seed_default_users|create_pool)\s*\('),
     lambda m: m.group(1) + "()"),
]

EXPECT_KW = re.compile(r'应|必须|返回|等于|拒绝|raise|正确|一致|不变|为\b|→|校验|不\b|仅', re.I)
NUM_LIT = re.compile(r'\b(?:Decimal\()?["\']?(\d{1,9}(?:\.\d{1,4})?)["\']?\)?')
RAISES_RE = re.compile(
    r'pytest\.raises\(\s*\(?\s*'
    r'([A-Za-z_][\w\.]*(?:\s*,\s*(?!match\s*=)[A-Za-z_][\w\.]*)*)'
    r'(?:\s*,\s*match\s*=\s*[rf]?["\']([^"\']*)["\'])?'
)
ASSERT_HEAD_RE = re.compile(r'^[ \t]*assert[ \t]+(?!=)', re.M)
EXPECT_RE = re.compile(r'\bexpect(?:\.soft)?\s*\(')
TYPE_EXPECT_RE = re.compile(r'\bexpectTypeOf\s*\(')
AWAIT_FIND_RE = re.compile(r'\bawait\s+(?:[\w$]+\.)?(?:findBy|findAllBy)\w*\s*\(')
WEAK_CRITERIA = "未提取到直接断言（需复核辅助函数和失败条件）"


def clean_doc(doc: str | None) -> str:
    if not doc:
        return ""
    d = re.sub(r'BIZ-[A-Z0-9\-]+', '', doc)
    d = re.sub(r'\(高\)|\(P0\)|\(P1\)|（高）|（待确认）', '', d)
    d = re.sub(r'\s+', ' ', d).strip()
    return d


def extract_method(test_type: str, relpath: str, body: str, func_id: str) -> str:
    if test_type == "UT":
        isolate = "无 DB/纯函数"
    elif test_type == "E2E" and logic.has_e2e_tag(body, "@mock-ui"):
        isolate = "真实浏览器 + 固定界面样例，拦截 API，不访问数据库"
    elif test_type == "E2E" and "LOCAL_MODULE_E2E" in body:
        isolate = "隔离 Chromium 加载本机业务模块，阻断外网；不访问平台、不发布微博"
    elif test_type == "E2E":
        isolate = "真实浏览器(chromium)+独立临时 E2E 库（成功清理，失败保留供排查）"
    elif is_frontend_test(relpath):
        isolate = "组件测试(mount/交互)"
    else:
        isolate = "真实 PG 隔离库(TRUNCATE 单事务)"
    main_op = "—"
    for pat, fmt in CALL_PATTERNS:
        m = pat.search(body)
        if m:
            main_op = fmt(m)
            break
    if test_type == "E2E" and "LOCAL_MODULE_E2E" in body and main_op == "—":
        main_op = "浏览器内直接调用本机业务模块"
    elif test_type == "E2E" and main_op == "—":
        # E2E 的主操作是「页面操作」而非函数调用，用规格文件名标识更实在
        main_op = f"页面端到端操作({os.path.basename(relpath)})"
    if is_frontend_test(relpath) and main_op == "—":
        comp = os.path.basename(relpath).split(".")[0]
        main_op = f"组件渲染/交互({comp})"
    return f"{test_type}：{relpath}::{func_id}；{isolate}；主操作={main_op}"


def extract_input_data(body: str) -> str:
    # 从函数体提取前几个数值/字符串字面量作为典型输入
    nums = NUM_LIT.findall(body)
    seen = []
    for n in nums:
        if n not in seen:
            seen.append(n)
        if len(seen) >= 4:
            break
    if seen:
        return "典型输入量=" + ", ".join(seen)
    return "见测试方法主操作"


def _clip(text: str, limit: int = 120) -> str:
    text = re.sub(r'\s+', ' ', text).strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _criteria_from_expect(body: str) -> str:
    """前端：取第一条 `expect(...)` 的完整断言链（含 .toBe/.toEqual 等）。"""
    m = EXPECT_RE.search(body)
    if not m:
        type_expect = TYPE_EXPECT_RE.search(body)
        if type_expect:
            end = _skip_balanced(body, type_expect.end() - 1)
            return _clip("类型断言（由类型检查验证） " + body[type_expect.start():end], 110)
        awaited_find = AWAIT_FIND_RE.search(body)
        if awaited_find:
            end = _skip_balanced(body, awaited_find.end() - 1)
            return _clip("等待元素出现 " + body[awaited_find.start():end], 110)
        return ""
    start = m.start()
    end = _skip_balanced(body, m.end() - 1)
    while True:  # 继续吞掉 .toBe(...) / .toHaveTextContent(...) 等链式调用
        k = end
        while k < len(body) and body[k] in " \t\r\n":
            k += 1
        if k < len(body) and body[k] == ".":
            k += 1
            while k < len(body) and (body[k].isalnum() or body[k] in "_$"):
                k += 1
            while k < len(body) and body[k] in " \t\r\n":
                k += 1
            if k < len(body) and body[k] == "(":
                end = _skip_balanced(body, k)
                continue
        break
    total = len(EXPECT_RE.findall(body))
    suffix = f"（共 {total} 处断言）" if total > 1 else ""
    return _clip("断言 " + body[start:end], 110) + suffix


def _brackets_balanced(text: str) -> bool:
    depth = 0
    for ch in text:
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
            if depth < 0:
                return False
    return depth == 0


def _iter_asserts(body: str) -> list[tuple[str, str]]:
    """逐条产出 `(判定表达式, 消息)`，跨行括号自动续行。

    不能用逐行正则：`assert (\n    f(...)\n    == expected\n)` 会被截成半句
    （曾产出「断言 persisted == len(...), (」和只剩 `(` 的空白标准）；而消息
    也不能按「第一个逗号」切——`assert f(a, "ACTIVE") == x` 里那个逗号在括号内，
    会导致消息被取成实参 `ACTIVE`（曾产出 54 条只有一个值的合格标准）。
    """
    found: list[tuple[str, str]] = []
    for head in ASSERT_HEAD_RE.finditer(body):
        start = head.end()
        depth = 0
        i = start
        while i < len(body):
            ch = body[i]
            if ch in "([{":
                depth += 1
            elif ch in ")]}":
                depth -= 1
                if depth < 0:
                    break
            elif ch == "\n" and depth == 0:
                break
            i += 1
        raw = re.sub(r'#[^\n]*', '', body[start:i])
        # 顶层逗号之后才是 assert 的消息，括号内的逗号不算。
        depth = 0
        cut = len(raw)
        for idx, ch in enumerate(raw):
            if ch in "([{":
                depth += 1
            elif ch in ")]}":
                depth -= 1
            elif ch == "," and depth == 0:
                cut = idx
                break
        expr = re.sub(r'\s+', ' ', raw[:cut]).strip()
        # 剥掉包裹整条断言的括号（多行写法常用）。
        while expr.startswith("(") and expr.endswith(")") and _brackets_balanced(expr[1:-1]):
            expr = re.sub(r'\s+', ' ', expr[1:-1]).strip()
        literal = re.match(r'\s*[rf]?[\'"]([^\'"\n]*)[\'"]', raw[cut + 1:] if cut < len(raw) else "")
        message = (literal.group(1).strip() if literal else "")
        if expr:
            found.append((expr, message))
    return found


def _criteria_from_body(body: str, *, frontend: bool) -> str:
    """从真实断言推导合格标准：后端取首个 raises / assert，前端取首个 expect。"""
    if not body:
        return ""
    if frontend:
        return _criteria_from_expect(body)
    m = RAISES_RE.search(body)
    if m:
        exc = m.group(1).replace(" ", "")
        msg = (m.group(2) or "").strip()
        return f"抛出 {exc}" + (f"，消息匹配「{msg}」" if msg else "")
    for _expr, _message in _iter_asserts(body):
        return _clip("断言 " + _expr)
    try:
        tree = ast.parse(body)
    except SyntaxError:
        return ""
    for node in ast.walk(tree):
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                and isinstance(node.func.value, ast.Name) and node.func.value.id == "self"
                and node.func.attr.startswith("assert")
                and callable(getattr(unittest.TestCase, node.func.attr, None))):
            return _clip("断言 " + ast.unparse(node))
    return ""


def extract_criteria(doc: str | None, body: str, *, frontend: bool = False) -> tuple[str, str]:
    cd = clean_doc(doc)
    expected = cd or "见合格标准"
    sentences = re.split(r'[。；\n]', cd) if cd else []
    for s in sentences:
        s = s.strip()
        if EXPECT_KW.search(s) and len(s) >= 4:
            return expected, s
    # assert 消息：必须按顶层逗号切（括号内的实参逗号不是消息分隔符），否则
    # `assert f(a, "ACTIVE") == x` 的合格标准会被取成实参本身。
    for _expr, _message in _iter_asserts(body):
        if _message:
            return expected, _message
    if cd:
        return expected, cd
    # 无 docstring 可用：从真实断言机械推导。断言本身就是可执行、可核对的合格标准，
    # 远胜「待确认」占位；仅当用例完全没有显式断言时才落到「弱断言」标记。
    derived = _criteria_from_body(body, frontend=frontend)
    if derived:
        return expected, derived
    return expected, WEAK_CRITERIA


def extract_precond(relpath: str, body: str) -> str:
    if relpath.startswith("tests/ui/"):
        return "独立 UI 巡检，frontend 下执行 npm run test:ui:audit，无需后端和数据库"
    if relpath.startswith("tests/e2e/") and logic.has_e2e_tag(body, "@mock-ui"):
        return "安装 Playwright Chromium，frontend 下执行 npm run test:e2e:mock，无需后端和数据库"
    if relpath.startswith("tests/e2e/") and "LOCAL_MODULE_E2E" in body:
        return "安装 Playwright Chromium；E2E 入口创建临时库，本用例仅使用本机模块和隔离浏览器"
    if relpath.startswith("tests/e2e/"):
        return ("vite build+preview(5181) + uvicorn(8124) + PostgreSQL 每轮独立临时库"
                "（自动建表和播种，成功后清理，失败时保留供排查）")
    if is_frontend_test(relpath):
        return "组件挂载；mock 网络层(apiMock)；局部渲染"
    items = []
    if "seeded_db" in body:
        items.append("隔离库 seeded_db")
    if "seeded_client" in body or "TestClient" in body:
        items.append("HTTP 客户端 seeded_client")
    if re.search(r'\bheaders\b|X-Dev-User|viewer_headers|operator_headers', body):
        items.append("admin/viewer/operator 鉴权头")
    if not items:
        items.append("无外部依赖")
    return "；".join(items)


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def _load_number_map() -> dict[str, int]:
    """恢复「层级|功能编号|文件名|函数标识 → 序号」，保证编号不漂移。

    case_number_map.json 按设计不入库（.gitignore：每次整份重写约 584KB）。
    全新 checkout / CI 上它不存在，旧实现从空 map 起按排序重新分配序号：
    因历史编号带空洞（删过的用例留号），重排后实测 2666 条里 **1640 条**
    与入库快照不一致，报告的 nodeid↔编号关联整体错位。

    以入库的《测试用例库.csv》为准，并合并未冲突的本地缓存
    （csv 的「测试层级 / 功能编号 / 自动化测试文件及函数 / 测试函数标识 /
    测试编号」五列足以还原 key 与序号）。两份都无才是真正的首次生成，
    返回空 dict 走原有分配逻辑。
    """
    out: dict[str, int] = {}
    if os.path.exists(OUT_CSV):
        for row in logic.read_scenarios(OUT_CSV).values():
            rel = row.get("自动化测试文件及函数") or ""
            name = row.get("测试函数标识") or ""
            tier = row.get("测试层级") or ""
            func = row.get("功能编号") or ""
            # 只取编号末段数字，不假设前缀结构：层级前缀可能是 E2E（含数字），
            # 用 [A-Z]+ 会把全部 53 条 E2E 漏掉、编号照样漂移。
            parts = (row.get("测试编号") or "").rsplit("-", 1)
            if not (rel and name and tier and func and len(parts) == 2 and parts[1].isdigit()):
                continue
            key = f"{tier}|{func}|{os.path.basename(rel)}|{name}"
            out[key] = int(parts[1])
    occupied = {(key.split("|", 2)[0], key.split("|", 2)[1], value) for key, value in out.items()}
    if os.path.exists(CASE_MAP):
        with open(CASE_MAP, encoding="utf-8") as f:
            cached = json.load(f)
        for key, value in cached.items():
            parts = key.split("|", 2)
            if len(parts) < 3 or key in out or (parts[0], parts[1], value) in occupied:
                continue
            out[key] = value
            occupied.add((parts[0], parts[1], value))
    return out


def _check_published_classifications(cases: list[dict]) -> dict[str, str]:
    """已有用例变更分类时停止生成，避免悄悄更换测试编号。"""
    if not os.path.exists(OUT_CSV):
        return {}
    migrations = {}
    if os.path.exists(CASE_MIGRATIONS):
        with open(CASE_MIGRATIONS, encoding="utf-8") as f:
            migrations = {item["nodeid"]: item for item in json.load(f)}
    published = {
        (row.get("自动化测试文件及函数"), row.get("测试函数标识")):
        (row.get("测试层级"), row.get("功能编号"), row.get("测试编号"))
        for row in logic.read_scenarios(OUT_CSV).values()
    }
    changed = []
    expected_ids = {}
    for case in cases:
        key = (case["自动化测试文件及函数"], case["测试函数标识"])
        current = (case["测试层级"], case["功能编号"])
        if key in published and published[key][:2] != current:
            nodeid = f"{key[0]}::{key[1]}"
            migration = migrations.get(nodeid)
            if migration and migration["old_id"] == published[key][2] and migration["new_id"].rsplit("-", 1)[0] == "-".join(current):
                expected_ids[nodeid] = migration["new_id"]
            else:
                changed.append(f"{nodeid} {published[key][:2]} -> {current}")
    if changed:
        raise ValueError(f"已有测试的分类发生变化（{len(changed)} 条），请先确认编号迁移：\n" + "\n".join(changed))
    return expected_ids


def main() -> None:
    validate_backend_test_names(Path(REPO))
    os.makedirs(REPORT_DIR, exist_ok=True)
    reg = load_registry()

    number_map: dict[str, int] = _load_number_map()

    cases: list[dict] = []
    index: dict[str, str] = {}

    # ---- 后端 ----
    # 递归扫盘：测试文件已按 unit|integration/<区域>/ 分层，只扫一层会让后端用例
    # 整批从用例库里消失——CSV 只剩前端 + E2E，而脚本不报错。
    be_root = os.path.join(REPO, "tests", "backend")
    be_entries = []
    for dirpath, _dirs, files in os.walk(be_root):
        for fn in files:
            if fn.startswith("test_") and fn.endswith(".py"):
                full = os.path.join(dirpath, fn)
                rel = os.path.relpath(full, REPO).replace(os.sep, "/")
                be_entries.append((fn, full, rel))
    be_entries.sort(key=lambda x: x[2])
    assert be_entries, f"扫不到任何后端测试文件：{be_root}（用例库会静默归零）"

    for fname, full_path, rel in be_entries:
        func = BACKEND_FILE_TO_FUNC.get(fname, "SYS12")
        primary, related = backend_file_modules(fname)
        # 类型看目录：unit/ 前 5 个字符就是事实，比从 GROUPS 反查更可靠。
        ttype = "UT" if rel.startswith("tests/backend/unit/") else "IT"
        flow = CROSS_FLOW_LABEL.get(fname, "")
        for tname, doc, body in scan_py(full_path):
            cases.append(_stage(ttype, func, rel, tname, doc, body, primary, related, flow))

    # ---- 前端 ----
    # 单一根：tests/frontend/<unit|module>/<区域>/（2026-11-04 整体迁入）。
    # 扫描根写错时结果是空集合而不是报错，report 只会显示「未执行」——故 frontend_test_files()
    # 内部自带「扫不到就炸」的断言。
    for rel in frontend_test_files():
        full = os.path.join(REPO, rel)
        func = frontend_func_for(rel)
        primary, related = frontend_file_modules(rel)
        for tname, doc, body in scan_ts(full):
            cases.append(_stage("IT", func, rel, tname, doc, body, primary, related, ""))

    # ---- E2E（Playwright：真实浏览器 + 每轮独立临时库）----
    # 递归扫 tests/e2e/<区域>/：规格按区域分目录（2026-11-04 迁出包内 e2e/）。
    # 只扫一层会让搬进区域目录的 15 个规格从用例库整批消失；support/ 是夹具不是规格。
    e2e_dir = os.path.join(REPO, "tests", "e2e")
    e2e_entries = []
    for dirpath, _dirs, files in os.walk(e2e_dir):
        for fn in files:
            if fn.endswith(".spec.ts"):
                full = os.path.join(dirpath, fn)
                e2e_entries.append((fn, full, os.path.relpath(full, REPO).replace(os.sep, "/")))
    # 独立 UI 巡检保留原 Playwright 用例编号，不参与发布发现。
    for audit in (Path(REPO) / "tests" / "ui").rglob("*.spec.ts"):
        e2e_entries.append((audit.name, str(audit), audit.relative_to(REPO).as_posix()))
    e2e_entries.sort(key=lambda x: x[2])
    assert e2e_entries, f"扫不到任何 E2E 规格：{e2e_dir}（E2E 用例会静默归零）"
    for fn, full, rel in e2e_entries:
        func = e2e_func_for(fn)
        primary, related = e2e_file_modules(fn)
        source = Path(full).read_text(encoding="utf-8")
        for tname, doc, body in scan_ts(full, exclude_methods=E2E_STRUCTURAL):
            helper, delegated = logic.workflow_body(source, body, _skip_balanced)
            scenario = _stage("E2E", func, rel, tname, doc, body, primary, related, "", delegated)
            logic.assign_workflow(scenario, helper, delegated, _criteria_from_expect)
            cases.append(scenario)

    expected_migrations = _check_published_classifications(cases)

    case_reviews = load_case_reviews()
    # ---- 稳定分配序号 ----
    cases.sort(key=lambda c: (c["功能编号"], c["测试层级"], c["自动化测试文件及函数"], c["测试函数标识"]))

    counters: dict[tuple[str, str], int] = {}
    for k, v in number_map.items():
        # map_key = 层级|功能编号|文件名|函数名 —— 只取前两段作计数维度。
        # 曾写成 k.split("|", 1)，把「功能编号|文件名|函数」整段当成功能编号，
        # 计数种子永远匹配不上，新用例从 001 重数并与既有编号撞号。
        parts = k.split("|")
        if len(parts) < 2:
            continue
        counters[(parts[0], parts[1])] = max(counters.get((parts[0], parts[1]), 0), v)

    for c in cases:
        base = os.path.basename(c["自动化测试文件及函数"])
        func_id = c["测试函数标识"]
        map_key = f"{c['测试层级']}|{c['功能编号']}|{base}|{func_id}"
        if map_key in number_map:
            n = number_map[map_key]
        else:
            counters[(c["测试层级"], c["功能编号"])] = counters.get(
                (c["测试层级"], c["功能编号"]), 0) + 1
            n = counters[(c["测试层级"], c["功能编号"])]
            number_map[map_key] = n
        case_no = f"{c['测试层级']}-{c['功能编号']}-{n:03d}"
        c["测试编号"] = case_no
        c["优先级"] = case_priority(
            case_no, c["功能编号"], c["测试名称"], func_id, c.pop("_denies_access"),
            critical_result=c.pop("_critical_result"),
        )
        if c["优先级"] == "P1" and uses_default_priority(case_no, c["测试名称"], func_id):
            review = case_reviews.get(case_no)
            if review and review[0] == c["_review_key"]:
                c["优先级"] = review[1]
                note = f"已复核（{review[2]}）"
            else:
                note = "默认P1待复核"
            c["备注"] = "；".join(filter(None, (c["备注"], note)))
        if c["优先级"] not in {"P0", "P1", "P2", "P3"}:
            raise ValueError(f"{case_no} 未获得有效的测试优先级")
        rel = c["自动化测试文件及函数"]
        # nodeid 必须与 pytest 真实 nodeid 逐字一致。rootdir 是仓库根（pytest.ini 在根），
        # pytest 归一化后即 tests/backend/<file>.py::<func>，与 rel 完全同形。
        nodeid = f"{rel}::{c['测试函数标识']}"
        if nodeid in expected_migrations and case_no != expected_migrations[nodeid]:
            raise ValueError(f"测试编号迁移不一致：{nodeid} 预期 {expected_migrations[nodeid]}，实际 {case_no}")
        index[nodeid] = case_no

    # 编号与 nodeid 都必须唯一：重复即编号体系已失效（报告会漏行、执行记录会错挂），
    # 宁可让生成器失败，也不产出看着整齐实则串号的文件。
    _assert_unique("测试编号", [c["测试编号"] for c in cases])
    _assert_unique("nodeid", list(index))

    mappings = logic.build_mapping(cases)
    definitions, members = logic.definitions({c["测试编号"]: c for c in cases}, mappings)
    _write_md(list(definitions.values()), reg, members, cases)
    logic.write_mapping(Path(OUT_CSV).parent, mappings)
    json.dump(number_map, open(CASE_MAP, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    json.dump(index, open(CASE_INDEX, "w", encoding="utf-8"), ensure_ascii=False, indent=2)

    # ---- 写 CSV（12 核心字段 + 辅助字段）----
    fields = ["测试编号", "功能编号", "所属模块", "关联模块", "测试层级", "测试方法",
              "前置条件", "输入数据", "预期结果", "合格标准", "自动化测试文件及函数",
              "测试函数标识", "优先级", "测试名称", "功能名称", "关联旧编号(BIZ)", "流程编号", "备注"]
    with open(OUT_CSV, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields, lineterminator="\n")
        w.writeheader()
        for c in definitions.values():
            row = {k: c.get(k, "") for k in fields}
            row["功能名称"] = reg.get(c["功能编号"], {}).get("name", "")
            row["关联旧编号(BIZ)"] = reg.get(c["功能编号"], {}).get("old", "")
            w.writerow(row)

    by_type = {}
    by_module = {}
    for c in definitions.values():
        by_type[c["测试层级"]] = by_type.get(c["测试层级"], 0) + 1
        by_module[c["所属模块"]] = by_module.get(c["所属模块"], 0) + 1
    print(f"[gen] 用例定义数={len(definitions)}  覆盖场景={len(cases)}  UT={by_type.get('UT',0)}  IT={by_type.get('IT',0)}  "
          f"E2E={by_type.get('E2E',0)}")
    print(f"[gen] 模块分布={by_module}")
    print(f"[gen] 输出: {OUT_CSV}")
    print(f"[gen] 索引: {CASE_INDEX}")


def _assert_unique(label: str, values: list) -> None:
    """值必须唯一；否则打印重复项并中止生成。"""
    seen: dict = {}
    dups: dict = {}
    for v in values:
        seen[v] = seen.get(v, 0) + 1
    for v, n in seen.items():
        if n > 1:
            dups[v] = n
    if not dups:
        return
    detail = "；".join(f"{v} ×{n}" for v, n in list(dups.items())[:5])
    raise SystemExit(
        f"[gen] {label} 重复，共 {len(dups)} 个（前 5）：{detail}\n"
        "  常见原因：同名测试函数未被类名限定、或计数器种子没接上既有编号。"
    )


def _js_code(text: str) -> str:
    """屏蔽注释及字符串，保留位置，避免把示例代码当成委托调用或断言。"""
    literals = r"""//[^\n]*|/\*[\s\S]*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`"""
    return re.sub(literals, lambda m: " " * len(m[0]), text)


def delegated_criteria(path: Path, callback: str) -> str:
    """仅解析实际 await 的本地函数或具名导入的一层 UI 辅助函数。"""
    source = path.read_text(encoding="utf-8")
    imports = re.findall(r"""(?m)^import\s*\{([^{}]+)\}\s*from\s*["'](\.{1,2}/[^"']+)["']""", source)
    calls = r"(?m)^\s*(?:try\s*\{\s*|const\s+\w+\s*=\s*)?await\s+([a-zA-Z_]\w*)\s*\("
    for name in re.findall(calls, _js_code(callback)):
        target, export = source, ""
        for names, module in imports:
            if name not in (item.strip() for item in names.split(",")):
                continue
            file = (path.parent / (module + ".ts")).resolve()
            if file.is_relative_to(Path(REPO) / "tests/e2e/support") and file.is_file():
                target, export = file.read_text(encoding="utf-8"), "export "
            break
        definition = re.search(rf"(?m)^{export}(?:async\s+)?function\s+{name}\s*\(", target)
        if not definition:
            continue
        start = _skip_balanced(target, definition.end() - 1)
        block = target[start:].lstrip()
        if not block.startswith("{"):
            continue
        block = block[:_skip_balanced(block, 0)]
        if not block.endswith("}"):
            continue
        # 引用首个独立断言，不把不同分支的断言数量当成实际执行次数。
        first = re.search(r"(?m)^\s*(?:await\s+)?(expect(?:\.soft)?\s*\()", _js_code(block))
        if first:
            line = block[first.start(1):].splitlines()[0]
            if criteria := _criteria_from_expect(line):
                return f"{name} → {criteria}"
    return ""


def _stage(ttype, func, rel, tname, doc, body, primary, related, flow, delegated="") -> dict:
    is_fe = is_frontend_test(rel)
    # 合格标准按「源码语言」分流，不按目录：E2E 同样是 TS/JS，断言写的是 expect(...)。
    # 旧口径只认 tests/frontend/，tests/e2e/ 被当后端去搜 Python assert / pytest.raises，
    # 于是 53 条明明带 5~16 处 expect 的 Playwright 用例全被标成「无显式断言」（2026-11-05）。
    # 只改合格标准推导；meta_body / 测试方法 / 前置条件 / 输入数据仍按 is_fe 原口径，别一起动。
    is_js = is_fe or ttype == "E2E"
    expected, criteria = extract_criteria(doc, body, frontend=is_js)
    if is_js and criteria == WEAK_CRITERIA and (Path(REPO) / rel).is_file():
        criteria = delegated_criteria(Path(REPO) / rel, body) or criteria
    # 测试方法/前置条件/输入数据沿用原口径（前端历来只扫标题、不扫回调体）。
    # 本次只为补「合格标准」，不顺带改写前端这 3 个字段的既有取值。
    meta_body = "" if is_fe else body
    evidence = body + "\n" + delegated if delegated else body
    related_str = "/".join(sorted(related)) if len(related) > 1 else ""
    row = {
        "功能编号": func,
        "所属模块": primary,
        "关联模块": related_str,
        "测试层级": ttype,
        "测试名称": (clean_doc(doc).split("。")[0][:60] if doc else tname),
        "测试方法": extract_method(ttype, rel, meta_body, tname),
        "前置条件": extract_precond(rel, meta_body),
        "输入数据": extract_input_data(meta_body),
        "预期结果": expected,
        "合格标准": criteria,
        # 合格标准只摘录部分断言，后续拒绝访问的校验同样影响优先级。
        "_review_key": case_review_key(tname, evidence),
        "_critical_result": checks_critical_result(evidence, javascript=is_js),
        "_denies_access": checks_access_denial(evidence, javascript=is_js),
        "自动化测试文件及函数": rel,
        "测试函数标识": tname,
        "流程编号": flow,
        "备注": "跨模块流程" if flow else "",
    }
    return row


def _write_md(cases: list[dict], reg: dict, members=None, scenarios=None) -> None:
    scenarios = cases if scenarios is None else scenarios
    with open(OUT_MD, encoding="utf-8") as f:
        existing = f.read()
    prefix, begin, rest = existing.partition(AUTO_BEGIN + "\n")
    _, end, suffix = rest.partition(AUTO_END)
    if not (begin and end and existing.count(AUTO_BEGIN) == 1 and existing.count(AUTO_END) == 1):
        raise ValueError(f"{OUT_MD} 的自动化区块标记缺失、重复或顺序错误，无法安全更新")

    groups: dict[str, list[dict]] = {}
    for c in cases:
        groups.setdefault(c["功能编号"], []).append(c)
    lines = ["", "## 自动化用例", "",
             f"> 生成时间：{datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')} ｜ "
             "按功能编号列出后端、前端和 E2E 用例。编号规则见《测试规范》。", ""]
    by_type: dict[str, int] = {}
    for c in cases:
        by_type[c["测试层级"]] = by_type.get(c["测试层级"], 0) + 1
    lines.append(f"- 用例定义数：**{len(cases)}**（UT={by_type.get('UT',0)} / "
                 f"IT={by_type.get('IT',0)} / E2E={by_type.get('E2E',0)}）")
    ui_count = sum(c["测试层级"] == "E2E" and c["自动化测试文件及函数"].startswith("tests/ui/") for c in cases)
    lines.append(f"- 浏览器用例分组：发布核心 {by_type.get('E2E', 0) - ui_count} 条，独立 UI 巡检 {ui_count} 条。")
    fallback_count = sum("默认P1待复核" in c.get("备注", "") for c in scenarios)
    lines.append(f"- 场景默认 P1 待复核：{fallback_count} 条，可在 CSV 的备注列筛选。")
    lines.append(f"- 登记覆盖场景 **{len(scenarios)}** 个，按原测试编号去重。见[复用映射](测试场景映射.csv)。")
    lines.append("- 共用验证逻辑只计一次，优先级取所覆盖场景的最高级。实际运行数量以测试运行器收集结果为准。")
    lines.append(f"- 覆盖功能：**{len(groups)}** 个（A/B/C/D/E/F/SYS）")
    lines.append("")
    for func in sorted(groups):
        meta = reg.get(func, {})
        lines.append(f"### {func} {meta.get('name', '')}（模块 {meta.get('module','')}）")
        if meta.get("old"):
            lines.append(f"- 关联旧编号：{meta['old']}")
        lines.append("")
        lines.append("| 测试编号 | 测试名称 | 层级 | 优先级 | 合格标准 |")
        lines.append("|---|---|---|---|---|")
        for c in groups[func]:
            crit = c["合格标准"].replace("|", "/")
            if len(crit) > 50:
                crit = crit[:50] + "…"
            name = c["测试名称"].replace("|", "/")
            count = len((members or {}).get(c["测试编号"], []))
            if count > 1:
                name += f"（{count} 个场景）"
            lines.append(f"| {c['测试编号']} | {name} | {c['测试层级']} | {c['优先级']} | {crit} |")
        lines.append("")
    updated = prefix + begin + "\n".join(lines) + "\n" + end + suffix
    timestamp = r"(?m)^> 生成时间：[^\n]*? ｜ "
    if re.sub(timestamp, "> 生成时间： ｜ ", existing) == re.sub(timestamp, "> 生成时间： ｜ ", updated):
        return
    with open(OUT_MD, "w", encoding="utf-8") as f:
        f.write(updated)


if __name__ == "__main__":
    main()
