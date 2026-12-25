"""只读估时。历史耗时和本地样本不构成门禁通过证据。"""
from __future__ import annotations

import json
import math
import os
from pathlib import Path
import re
from statistics import median


def browser_history(root: Path, locations: dict) -> tuple[int, float] | None:
    wanted = {(path.removeprefix('tests/e2e/'), line) for path, lines in locations.items() for line in lines}
    if not wanted:
        return None
    folder = root / 'frontend/test-results'
    paths = [folder / 'playwright-report.json', *folder.glob('e2e-merged-*/playwright-report.json')]
    for path in sorted((p for p in paths if p.is_file()), key=lambda p: p.stat().st_mtime, reverse=True)[:12]:
        try:
            data = json.loads(path.read_text())
            stats = data['stats']
            if data.get('errors') or any(stats[k] for k in ('unexpected', 'skipped', 'flaky')):
                continue
            suites = list(data['suites'])
            seen = set()
            count = 0
            while suites:
                suite = suites.pop()
                suites.extend(suite.get('suites', []))
                for spec in suite.get('specs', []):
                    seen.add((spec['file'], spec['line']))
                    count += len(spec['tests'])
            seconds = stats['duration'] / 1000
            if seen == wanted and count == stats['expected'] and 0 < seconds < 86400:
                return count, seconds
        except (ValueError, OSError, KeyError, TypeError):
            continue
    return None


def estimate(root: Path, plan: dict, gates: list[str], reused: list[str]) -> dict:
    samples = {}
    reports = (root / 'outputs/local-release/reports').glob('*/release-test-report.md')
    for report in sorted(reports, key=lambda p: p.stat().st_mtime, reverse=True)[:40]:
        try:
            text = report.read_text()
        except (OSError, ValueError):
            continue
        if '| 结果 | 通过 |' not in text:
            continue
        for title, value in re.findall(r'^\| ([^|\n]+) \| ([0-9.]+) \|$', text.partition('| 阶段耗时 | 秒 |')[2], re.M):
            if title not in gates or f'| {title} | 通过 |' not in text:
                continue
            if title in ('后端选测', '前端选测', '浏览器 E2E') and f"| 影响范围 | {plan.get('impact_scope', '全站或未明确')} |" not in text:
                continue
            if re.fullmatch(r'\d+(?:\.\d+)?', value) and 0 < float(value) < 86400:
                samples.setdefault(title, []).append(float(value))
    times = {title: median(values[:5]) for title, values in samples.items()}
    # 本机规则专项历史基线，首份对应发布报告产生后改用报告中位数。
    reference = []
    if plan.get('tooling_only'):
        for title, seconds in [('后端选测', 48), ('前端选测', 15)]:
            if title not in times and title not in reused:
                times[title] = seconds
                reference.append(title)
    locations = plan.get('e2e_cases', {})
    history = browser_history(root, locations)
    if history:
        times['浏览器 E2E'] = history[1]
    elif locations:
        times.pop('浏览器 E2E', None)
    active = [g for g in gates if g not in reused]
    missing = [g for g in active if g not in times]
    front = {'前端类型检查', '前端选测', '前端单元测试', '前端全量', '浏览器 E2E'}
    serial = {'依赖锁文件一致性', '测试依赖', '前端生产构建', '线上结构恢复演练', '镜像架构和内容'}
    def total(names):
        return sum(times.get(g, 0) for g in names if g in active)
    backend = set(active) - front - serial
    if os.environ.get('HEIJIN_RELEASE_PARALLEL', '1') != '1':
        seconds = total(active)
    elif plan['mode'] == 'full' and 'HEIJIN_RELEASE_PARALLEL' not in os.environ:
        seconds = total(serial) + max(total(backend), total({'前端类型检查'})) + total(front - {'前端类型检查'})
    else:
        seconds = total(serial) + max(total(backend), total(front))
    return dict(severity=plan['severity'], gate_count=len(gates), reusable=reused, remaining=active,
                browser_declarations=sum(map(len, locations.values())) if locations else None,
                historical_browser_cases=history[0] if history else None,
                historical_browser_seconds=round(history[1], 1) if history else None,
                estimated_known_seconds=math.ceil(seconds) if seconds else None,
                excluded_from_estimate=missing, reference_stages=reference,
                note='近五份有效阶段耗时中位数，专项优先使用同位置历史浏览器报告。未计缺少样本的阶段、失败重试、打包上传和部署。')
