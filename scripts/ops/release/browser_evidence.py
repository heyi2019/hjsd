"""专项清单、合并报告和同一轮内一次精准复跑的证据核对。"""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[3]
GUI_CASES = {'Mac 助手窗口通过真实 HTTP 重试合成图片', '网页连接本机助手并同步所选合成会话'}
GUI_REASON = '需要显式启用本机 Mac 图形会话'


def cases(report: dict) -> dict:
    if report.get('errors'):
        raise ValueError('浏览器报告包含全局错误')
    rows = {}

    def visit(suite, parents):
        for spec in suite.get('specs', []):
            for test in spec['tests']:
                key = (test['projectName'], spec['id'])
                if key in rows:
                    raise ValueError('报告包含重复用例')
                location = (spec['file'], spec['line'], spec['column'], *parents, spec['title'])
                rows[key] = (location, test)
        for child in suite.get('suites', []):
            visit(child, (*parents, child['title']))

    for suite in report['suites']:
        visit(suite, ())
    if not rows:
        raise ValueError('浏览器清单为空')
    return rows


def collect(targets: list[str], output: Path) -> dict:
    env = dict(os.environ, PLAYWRIGHT_JSON_OUTPUT_FILE=str(output))
    subprocess.run(['bash', 'scripts/ops/test-e2e.sh', '--list', '--reporter=json', *targets],
                   cwd=ROOT, env=env, check=True, stdout=subprocess.DEVNULL, timeout=120)
    return cases(json.loads(output.read_text()))


def compare(expected: dict, actual: dict) -> tuple[set, int]:
    if actual.keys() - expected.keys():
        raise ValueError('报告包含计划外用例')
    pending = expected.keys() - actual.keys()
    skipped = 0
    for key, (location, test) in actual.items():
        if location != expected[key][0]:
            raise ValueError('用例名称、分组或声明位置不一致')
        results = test['results']
        if not results:
            pending.add(key)
            continue
        last = results[-1]
        if len(results) != 1 or last['status'] == 'interrupted':
            raise ValueError('执行中断或存在未登记的重试')
        if last['status'] == 'passed' and test['status'] == 'expected' and test['expectedStatus'] == 'passed':
            continue
        if last['status'] == 'skipped':
            annotations = test.get('annotations', []) + last.get('annotations', [])
            if (location[0] == 'customers/wechat-association.spec.ts' and location[-1] in GUI_CASES
                    and os.getenv('ERP_E2E_MAC_GUI') != '1'
                    and any(a.get('type') == 'skip' and a.get('description') == GUI_REASON for a in annotations)):
                skipped += 1
                continue
            if annotations or test['expectedStatus'] == 'skipped':
                raise ValueError(f'未授权跳过：{location[-1]}')
        elif last['status'] not in {'failed', 'timedOut'} or test['expectedStatus'] != 'passed':
            raise ValueError('未预期的浏览器结果')
        pending.add(key)
    return pending, skipped


def retry_lines(expected: dict, pending: set) -> list[str]:
    lines = []
    for key in sorted(pending):
        path, line, column, *titles = expected[key][0]
        if any('\n' in t or '\r' in t or '›' in t for t in titles):
            raise ValueError('无法无歧义定位复跑用例')
        lines.append(f'[{key[0]}] › {path}:{line}:{column} › ' + ' › '.join(titles))
    return lines


def finish(expected: dict, report: Path, work: Path, codes: list[int], ports: list[str]) -> int:
    actual = cases(json.loads(report.read_text()))
    pending, skipped = compare(expected, actual)
    if not pending:
        if any(codes):
            raise ValueError('分片退出异常，禁止仅凭报告放行')
    else:
        if any(code not in (0, 1) for code in codes):
            raise ValueError('分片中断，禁止自动复跑')
        targets = work / 'retry.txt'
        targets.write_text('\n'.join(retry_lines(expected, pending)) + '\n')
        args = [f'--test-list={targets}']
        selected = collect(args, work / 'retry-list.json')
        if selected.keys() != pending or any(selected[k][0] != expected[k][0] for k in pending):
            raise ValueError('复跑清单与失败、未执行用例不一致')
        print(f'专项复跑 {len(pending)}/{len(expected)} 条，仅重试一次', flush=True)
        retry = report.with_name('retry.json')
        env = dict(os.environ, PLAYWRIGHT_JSON_OUTPUT_FILE=str(retry),
                   ERP_E2E_BACKEND_PORT=ports[0], ERP_E2E_FRONTEND_PORT=ports[1],
                   ERP_E2E_BUILD_DIR=str(work / 'retry-build'))
        env.pop('VITE_BACKEND_PORT', None)
        subprocess.run(['bash', 'scripts/ops/test-e2e.sh', '--reporter=list,json', '--workers=1',
                        f'--output={report.parent / "retry-results"}', *args], cwd=ROOT, env=env, check=True)
        remaining, retry_skips = compare(selected, cases(json.loads(retry.read_text())))
        if remaining or retry_skips:
            raise ValueError('复跑后仍有缺项或跳过')
    print(f'专项核对：计划 {len(expected)}，通过 {len(expected) - skipped}，允许跳过 {skipped}，复跑 {len(pending)}', flush=True)
    return 0
