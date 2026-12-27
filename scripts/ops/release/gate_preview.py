"""只读估时。历史耗时和本地样本不构成门禁通过证据。"""
from __future__ import annotations

import json
import math
import os
from pathlib import Path
import re
from statistics import median


def static_scope(plan: dict) -> bool:
    paths = [p for p in plan['paths'] if p != 'docs/版本管理.md']
    return (plan.get('mode') == 'selected' and plan.get('severity') in {'P1', 'P2', 'P3'}
            and bool(plan.get('e2e_paths') or plan.get('e2e_core'))
            and bool(paths) and all(p.startswith(('frontend/src/', 'frontend/H5/'))
                                   and p.endswith(('.tsx', '.ts', '.css')) for p in paths))


def overlap_full_suites() -> bool:
    """共享预估与执行策略，保留显式串并行开关。"""
    if 'HEIJIN_RELEASE_PARALLEL' in os.environ:
        return os.environ['HEIJIN_RELEASE_PARALLEL'] == '1'
    cores = os.cpu_count() or 1
    try:
        return cores >= 8 and os.getloadavg()[0] < 2 * cores
    except (AttributeError, OSError):
        return False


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
    elif plan['mode'] == 'full' and not overlap_full_suites():
        seconds = total(serial) + max(total(backend), total({'前端类型检查'})) + total(front - {'前端类型检查'})
    else:
        seconds = total(serial) + max(total(backend), total(front))
    package = package_history(root)
    package_seconds = median(package) if package else None
    # 包含镜像阶段的整段耗时只计一次，不能与单项镜像样本相加。
    total_seconds = None
    if package and set(missing) <= {'镜像架构和内容'}:
        total_seconds = math.ceil(seconds - total({'镜像架构和内容'}) + package_seconds)
    return dict(package_samples=len(package), package_seconds=round(package_seconds, 1) if package else None,
                estimated_ready_seconds=total_seconds, severity=plan['severity'], gate_count=len(gates), reusable=reused, remaining=active,
                browser_declarations=sum(map(len, locations.values())) if locations else None,
                historical_browser_cases=history[0] if history else None,
                historical_browser_seconds=round(history[1], 1) if history else None,
                estimated_known_seconds=math.ceil(seconds) if seconds else None,
                excluded_from_estimate=missing, reference_stages=reference,
                note='近五份有效阶段耗时中位数，专项优先使用同位置历史浏览器报告。门禁估时排除无样本阶段。待审包估时另含复核、镜像和打包，不含重试、上传和部署。')


def package_history(root: Path) -> list[float]:
    """配对同版本、同提交的成功门禁与发布包，包含复核、镜像构建检查及归档。"""
    from datetime import datetime

    folder = root / 'outputs/local-release'
    samples = []
    for manifest in folder.glob('*/manifest.json'):
        try:
            data = json.loads(manifest.read_text())
            version, commit = data['version'], data['commit']
            if not re.fullmatch(r'\d+\.\d+\.\d+', version) or not re.fullmatch('[0-9a-f]{40}', commit):
                continue
            if '镜像架构和内容' not in data['gates']:
                continue
            created = datetime.fromisoformat(data['created_at'])
            matches = []
            for report in (folder / 'reports').glob(f'{version}-{commit[:12]}-*/release-test-report.md'):
                text = report.read_text()
                if not all(row in text.splitlines() for row in (
                        f'| ERP 版本 | `{version}` |', f'| 候选提交 | `{commit}` |', '| 结果 | 通过 |')):
                    continue
                for value in re.findall(r'^\| 结束时间 \| ([^|]+) \|$', text, re.M):
                    elapsed = (created - datetime.fromisoformat(value)).total_seconds()
                    if 0 < elapsed <= 3600:
                        matches.append(elapsed)
            if len(matches) == 1:
                samples.append((created.timestamp(), matches[0]))
        except (KeyError, TypeError, ValueError, OSError, OverflowError):
            continue
    return [value for _, value in sorted(samples, reverse=True)[:5]]


def collect_tooling(root: Path, plan: dict, commands: list, env: dict) -> dict:
    """只收集用例，不执行测试，不产生通过证据。"""
    import subprocess
    import tempfile

    if not plan.get('tooling_only'):
        raise ValueError('仅支持工具专项清单')
    counts = {}
    for title, cwd, args in commands:
        if title == '后端选测':
            # pytest_configure 需要会话锁。显式指定单进程，让测试入口分配独立临时库。
            command = [*args, '-n', '0', '--collect-only']
        elif title == '前端选测':
            command = ['node', str(root / 'node_modules/vitest/vitest.mjs'), 'list',
                       *plan['frontend_paths'], '--project=fast', '--no-staticParse', '--json']
        elif title == '浏览器 E2E':
            with tempfile.TemporaryDirectory(prefix='case-preview-') as directory:
                output = Path(directory) / 'list.json'
                targets = args[args.index('--selected-cases') + 1:]
                subprocess.run(['bash', 'scripts/ops/test-e2e.sh', '--list', '--reporter=json', *targets],
                               cwd=root, env=dict(env, PLAYWRIGHT_JSON_OUTPUT_FILE=str(output)),
                               stdout=subprocess.DEVNULL, check=True, timeout=120)
                import runpy
                runner = runpy.run_path(str(root / 'scripts/ops/test-e2e-parallel.py'))
                runner['verify_selection']({'all': targets}, output)
                evidence = runpy.run_path(str(root / 'scripts/ops/release/browser_evidence.py'))
                counts[title] = len(evidence['cases'](json.loads(output.read_text())))
            continue
        else:
            continue
        output = subprocess.check_output(command, cwd=cwd, env=env, timeout=120, text=True)
        if title == '后端选测':
            match = re.search(r'(\d+) tests? collected\b', output)
            if not match:
                raise ValueError('无法确认后端用例数量')
            counts[title] = int(match[1])
        else:
            tests = json.loads(output)
            if not tests or {Path(t['file']).resolve() for t in tests} != {
                    (root / path).resolve() for path in plan['frontend_paths']}:
                raise ValueError('前端清单与专项范围不一致')
            counts[title] = len(tests)
    return counts
