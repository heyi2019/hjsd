#!/usr/bin/env python3
"""本地 dev 提交后排队。只运行隔离测试和本机构建，不推送、不部署。"""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from statistics import median
from contextlib import contextmanager

import local_release as release

ROOT = release.ROOT
STATE = ROOT / 'outputs/local-release/warm'
CACHE = release.gate_cache_module()
ENTRY = Path(__file__).resolve()
static_scope = release.GATE_PREVIEW['static_scope']


def asset_hashes(dist: Path) -> dict:
    files = [dist / 'index.html', *(dist / 'assets').rglob('*')]
    if (dist.is_symlink() or (dist / 'assets').is_symlink() or any(p.is_symlink() for p in files)
            or not files[0].is_file() or len(files) < 2):
        raise ValueError('静态产物缺失或包含链接')
    return {p.relative_to(dist).as_posix(): release.sha256(p) for p in files if p.is_file()}


def cache_for(commit, version, plan):
    return CACHE.GateCache(ROOT, commit, version, plan, release.gate_environment(CACHE), ROOT / '<RUN>')


def static_evidence(commit, version, plan):
    cache = cache_for(commit, version, plan)
    proofs = {}
    for title, cwd, args in release.gate_commands(plan, selection_dir=cache.run_dir):
        if title not in CACHE.CACHEABLE:
            continue
        proof = cache.lookup(title, cwd, args)
        if not proof:
            raise ValueError(f'{title} 缺少有效通过记录，请重新运行提交预检')
        proofs[title] = proof['generation']
    if not {'前端类型检查', '前端选测', '浏览器 E2E'} <= proofs.keys():
        raise ValueError('员工端专项验证不完整')
    return dict(context=cache.context, proofs=proofs)


def static_receipt(commit):
    return CACHE.shared_directory() / 'warm-static' / (commit + '.json')


def checked_batch(commit, version, plan):
    marker = json.loads((STATE / (commit + '.json')).read_text())
    if (marker['base'] != plan.get('base') or not static_scope(plan)
            or not re.fullmatch(commit[:12] + '-[a-z0-9_]+', marker['batch'])):
        raise ValueError('提交预检基准或范围不匹配')
    batch = STATE / marker['batch']
    saved = json.loads((batch / 'static.json').read_text())
    current = dict(static_evidence(commit, version, plan), files=asset_hashes(batch / 'dist'))
    if (saved != current or json.loads(static_receipt(commit).read_text()) != CACHE.digest(current)
            or json.loads((batch / 'passed.json').read_text()) != current['context']):
        raise ValueError('预检证据或产物发生变化，请重新预检')
    return batch, current['files']


scheduler = runpy.run_path(str(ENTRY.parent / 'release/warm_scheduler.py'))
queued_descendant = scheduler['queued_descendant']
DOCUMENT_CONTRACT = 'tests/backend/unit/system/contracts/test_document_contract.py'


def documents_only(paths):
    return bool(paths) and all(map(scheduler['is_document'], paths))


def backend_covers_documents(plan):
    """核对最终门禁命令。选测按运行器展开，无法确认时保留离线专项。"""
    with tempfile.TemporaryDirectory(prefix='heijin-doc-selection-') as directory:
        folder = Path(directory)
        for title, cwd, args in release.gate_commands(plan, selection_dir=folder):
            if title in {'后端全量', '后端单元测试'}:
                return True
            if title != '后端选测':
                continue
            if args[:2] == ['bash', 'scripts/ops/test-local.sh']:
                return any(Path(DOCUMENT_CONTRACT).is_relative_to(p) for p in args[2:] if p.startswith('tests/'))
            if 'run_regression.py' in args and '--changed-paths-file' in args:
                paths = plan.get('backend_paths', plan['paths'])
                try:
                    selection = Path(args[args.index('--changed-paths-file') + 1])
                    selection.write_text(json.dumps(paths, ensure_ascii=False), encoding='utf-8')
                    listing = subprocess.check_output([*args, '--list'], cwd=cwd, env=release.gate_environment(CACHE),
                                                      text=True, timeout=45)
                except (OSError, subprocess.SubprocessError, UnicodeError):
                    print('文档契约：后端选测清单无法展开，保留离线专项', flush=True)
                    return False
                return DOCUMENT_CONTRACT in listing.splitlines()
    return False


def check_documents(commit, version, plan):
    """只复用相同候选、基准和环境的完整离线结果，不写发布凭据。"""
    env = release.gate_environment(CACHE)
    for key in ('PYTEST_ADDOPTS', 'PYTEST_XDIST_WORKER'):
        env.pop(key, None)
    args = ['bash', 'scripts/ops/test-local.sh', '-m', 'not db', '-q', DOCUMENT_CONTRACT]
    context = cache_for(commit, version, plan).context
    folder = CACHE.shared_directory() / 'warm-documents'
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    key = CACHE.digest([context, args])
    report, marker = folder / f'{key}.xml', folder / f'{key}.json'
    try:
        if json.loads(marker.read_text()) == CACHE.file_digest(report):
            print('文档契约：复用已核验的通过记录，不签发发布凭据', flush=True)
            return
    except (OSError, ValueError):
        pass
    marker.unlink(missing_ok=True)
    report.unlink(missing_ok=True)
    print('文档契约：执行离线专项', flush=True)
    try:
        release.run_serial_gate(ROOT, [*args, f'--junitxml={report}'], env)
    except subprocess.CalledProcessError as exc:
        raise ValueError(f'文档契约检查失败，退出码 {exc.returncode}，请查看预热日志') from exc
    try:
        suite, = ET.parse(report).getroot().findall('testsuite')
        cases = suite.findall('testcase')
        if (not cases or len(cases) != int(suite.attrib['tests']) or any(len(case) for case in cases)
                or any(int(suite.attrib[k]) for k in ('skipped', 'errors', 'failures'))):
            raise ValueError
    except (OSError, ET.ParseError, KeyError, ValueError) as exc:
        raise ValueError('文档契约未完整通过，请核对测试报告') from exc
    if context != cache_for(commit, version, plan).context:
        raise ValueError('文档契约检查期间依赖发生变化')
    CACHE.atomic_json(marker, CACHE.file_digest(report))
    print(f'文档契约：{len(cases)} 项通过，不签发发布凭据', flush=True)


@contextmanager
def queue_lock(state):
    with (state / 'queue.lock').open('a') as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        yield


class WarmProgress:
    def __init__(self, state, commit, plan):
        self.state, self.commit = state, commit
        self.parallel = not plan.get('resume') and warm_parallel()
        self.history = state / 'durations.json'
        self.scope = CACHE.digest([self.parallel, plan['mode'], plan.get('backend_special', False),
                                   plan.get('tooling_only', False), plan.get('e2e_mode'),
                                   *[len(plan.get(k, [])) for k in ('backend_paths', 'frontend_paths', 'e2e_paths')]])
        self.handed_off = False
        try:
            self.samples = json.loads(self.history.read_text())
            if not isinstance(self.samples, dict):
                self.samples = {}
        except (OSError, ValueError):
            self.samples = {}

    def superseded(self):
        try:
            latest = json.loads((self.state / 'pending.json').read_text())['commit']
            return latest != self.commit and queued_descendant(self.state, self.commit, latest)
        except (OSError, TypeError, KeyError, ValueError):
            return False

    @contextmanager
    def lane(self, title):
        name = 'browser' if title == '浏览器 E2E' else 'backend' if title.startswith('后端') else 'frontend'
        # 每路从领取到结果落盘独占。新候选只等待自己的上一批，过期排队者不执行。
        with (self.state / (name + '.lock')).open('a') as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            if self.superseded():
                self.handed_off = True
                yield False
                return
            marker = self.state / (name + '.json')
            CACHE.atomic_json(marker, dict(commit=self.commit, title=title, started=time.time(), pid=os.getpid()))
            print(f'预热接管 {title} {self.commit[:9]}', flush=True)
            try:
                yield True
            finally:
                marker.unlink(missing_ok=True)

    def estimate(self, remaining):
        values = [self.samples.get(self.scope + title) for title in remaining]
        if not all(values):
            return None
        durations = dict(zip(remaining, map(median, values)))
        tests = [durations.pop(t) for t in release.WARM_TESTS.intersection(remaining)] if self.parallel else []
        return round(sum(durations.values()) + max(tests, default=0))

    def __call__(self, title, durations, remaining):
        try:
            seconds = durations.get(title, 0)
            if seconds > 0:
                key = self.scope + title
                self.samples[key] = [seconds, *self.samples.get(key, [])[:4]]
                CACHE.atomic_json(self.history, self.samples)
            eta = self.estimate(remaining)
            with queue_lock(self.state):
                stale = self.superseded()
                if not stale:
                    CACHE.atomic_json(self.state / 'progress.json', dict(commit=self.commit, finished=title,
                                      remaining=remaining, seconds=eta, updated=time.time()))
            if stale:
                self.handed_off = True
                if remaining:
                    print(f'已完成 {title}，保留通过记录，其余任务由新提交接管', flush=True)
                return bool(remaining)
        except (OSError, TypeError, ValueError, KeyError):
            pass  # 调度信息不完整时继续当前批次。
        return self.handed_off


OCR_TEST = Path('tests/backend/unit/settings/attachments/test_attachments_ocr.py')
OCR_NODE = f'{OCR_TEST}::test_local_payment_photos'


def ocr_pair(source):
    if source.resolve() != source or not source.is_dir():
        raise ValueError('OCR 样本目录无效')
    manifest = source / 'cases.json'
    if manifest.is_symlink():
        raise ValueError('OCR 清单不能使用链接')
    cases = json.loads(manifest.read_text())
    pair = []
    for manual in (False, True):
        row = next((r for r in cases if r.get('manual_only', False) is manual
                    and r.get('expected') is not None), None)
        if not row:
            raise ValueError('OCR 需要普通金额和人工确认样本各一张')
        name = row['file']
        image = source / name
        if (image.name != name or image.suffix not in {'.png', '.jpeg'}
                or image.is_symlink() or not image.is_file()):
            raise ValueError('OCR 样本路径无效')
        pair.append(({'file': f'{len(pair)}{image.suffix}', 'expected': row['expected'],
                      'manual_only': manual}, image.read_bytes()))
    if pair[0][1] == pair[1][1]:
        raise ValueError('OCR 两张样本不能重复')
    return pair


def run_ocr_test(args, **kwargs):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kwargs)


def check_ocr(source):
    """私有样本仅挂到隔离检出，独立校验，不把样本摘要加入其他测试的环境。"""
    if source is None or not source.exists():
        return False
    pair = ocr_pair(source)
    env = release.gate_environment(CACHE)
    for key in ('PYTEST_ADDOPTS', 'PYTEST_XDIST_WORKER'):
        env.pop(key, None)
    tool = shutil.which('tesseract')
    if not tool:
        raise ValueError('OCR 缺少 Tesseract')
    inputs = [OCR_TEST, Path('backend/app/settings/attachments/ocr.py'), Path('backend/app/core/errors.py'),
              Path('scripts/ops/test-local.sh'), Path('scripts/ops/test-local-mode.sh')]
    inputs += [p / 'conftest.py' for p in OCR_TEST.parents]
    code = {str(p): CACHE.file_digest(ROOT / p) for p in inputs if (ROOT / p).is_file()}
    if env.get('TESSDATA_PREFIX'):
        for lang in ('eng', 'chi_sim'):
            trained = Path(env['TESSDATA_PREFIX']) / f'{lang}.traineddata'
            if trained.is_file():
                code[lang] = CACHE.file_digest(trained)
    key = CACHE.digest(['ocr-pair-v1', CACHE.environment_digest(ROOT, env), code, CACHE.file_digest(Path(tool)),
                        [(row, hashlib.sha256(data).hexdigest()) for row, data in pair]])
    marker = CACHE.shared_directory() / 'warm-ocr' / 'passed.json'
    if marker.is_file() and marker.read_bytes().strip() == json.dumps(key).encode():
        print('OCR 预热：复用 2 张，执行 0 张', flush=True)
        return True
    mount = ROOT / OCR_TEST.parent / 'ocr_samples'
    if mount.parent.resolve() != mount.parent or mount.exists() or mount.is_symlink():
        raise ValueError('OCR 挂载点必须是隔离检出中的空闲路径')
    with tempfile.TemporaryDirectory(prefix='heijin-ocr-') as tmp:
        folder = Path(tmp) / 'samples'
        folder.mkdir()
        for row, data in pair:
            (folder / row['file']).write_bytes(data)
        (folder / 'cases.json').write_text(json.dumps([row for row, _ in pair]))
        for path in folder.iterdir():
            path.chmod(0o400)
        folder.chmod(0o500)
        report = Path(tmp) / 'result.xml'
        mount.symlink_to(folder, target_is_directory=True)
        try:
            run_ocr_test(['bash', 'scripts/ops/test-local.sh', '-m', 'not db', '-q', OCR_NODE,
                          f'--junitxml={report}'], cwd=ROOT, env=env)
            suite, = ET.parse(report).getroot().findall('testsuite')
            case, = suite.findall('testcase')
            if (suite.get('tests') != '1' or case.get('name') != 'test_local_payment_photos' or len(case)
                    or any(suite.get(k) != '0' for k in ('skipped', 'errors', 'failures'))):
                raise ValueError('OCR 测试未完整通过')
        finally:
            mount.unlink(missing_ok=True)
            folder.chmod(0o700)
    if pair != ocr_pair(source):
        raise ValueError('OCR 样本在测试中变化')
    CACHE.atomic_json(marker, key)
    print('OCR 预热：执行 2 张，全部通过', flush=True)
    return True


def report_handoff(folder, plan):
    """只展示已验证的阶段来源。日志计数不参与选测，也不抵扣本轮专项。"""
    link = plan.get('warm_previous', {})
    complete = bool(link and plan.get('tooling_only') and not (link.get('backend_only') or link.get('web_only')))
    for key, label, unit in (('backend', '后端全量文件', '文件'), ('frontend', '前端全量文件', '文件'),
                             ('browser', 'E2E 用例', '用例')):
        if key == 'backend':
            if not (plan.get('backend_special') or complete) or link.get('web_only'):
                continue
        elif not (complete or link.get(key + '_digest')) or (key == 'browser' and plan.get('e2e_mode') != 'none'):
            continue
        origin = link.get(key + '_commit', link.get('commit', ''))
        if not re.fullmatch('[0-9a-f]{40}', origin):
            continue
        try:
            log = (folder / (origin + '.log')).read_text(errors='replace')
        except OSError:
            continue
        rows = re.findall(rf'^{label}：复用 (\d+)，执行 (\d+)，共 (\d+)$', log, re.M)
        if len(rows) == 1:
            reused, executed, total = map(int, rows[0])
            if reused + executed == total:
                print(f'阶段交接 {label}：来源 {origin[:9]} 覆盖 {total} 个{unit}，本轮专项另计', flush=True)


def active_baseline():
    # 排队任务获得 worker 锁以后读取。保留旧安装的本地基准作为首次发布前的来源。
    shared = release.warm_baseline_file()
    try:
        base = json.loads(shared.read_text())['commit']
    except FileNotFoundError:
        base = (STATE / 'base').read_text().strip()
    if not isinstance(base, str) or not re.fullmatch('[a-f0-9]{40}', base):
        raise ValueError('无效基准')
    return base


def comparison_baseline(base, commit):
    # dev 可与隔离升版提交分叉。仅当唯一分叉内容是已核验的升版记录时比较其业务父树。
    common = release.git('merge-base', base, commit).strip()
    if common == base:
        return base
    version = release.git('show', f'{base}:VERSION').strip()
    parent = CACHE.version_parent(ROOT, base, version)
    if parent and parent[0] == common:
        return common
    raise ValueError('候选遗漏线上业务提交，请同步生产基准')


def snapshot(base, commit, output, *, ocr_source=None):
    if release.git('rev-parse', 'HEAD') != commit or release.git('status', '--porcelain'):
        raise ValueError('预检快照不一致')
    version = release.git('show', f'{commit}:VERSION').strip()
    comparison = comparison_baseline(base, commit)
    previous = release.git('show', f'{comparison}:VERSION').strip()
    plan = release.warm_test_plan(commit, {'commit': comparison}, document_scope=documents_only)
    if comparison != base:
        print(f'线上部署基准 {base[:9]}，升版前业务基准 {comparison[:9]}', flush=True)
    if plan.get('base') != comparison or not plan.get('paths'):
        raise ValueError('请刷新线上基准')
    changes = plan.get('warm_paths', plan['paths'])
    if plan.get('warm_previous'):
        print(f"增量预热 {plan['warm_previous']['commit']} → {commit}，新增 {len(changes)} 个文件，累计 {len(plan['paths'])} 个", flush=True)
    report_handoff(output.parent, plan)
    ocr_failure = None
    try:
        verified_ocr = check_ocr(ocr_source)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, ET.ParseError, subprocess.SubprocessError):
        verified_ocr = False
        ocr_failure = ValueError('OCR 私有样本验证失败，请检查清单、识别环境及金额结果')
        print(f'{ocr_failure}，继续独立检查', flush=True)
    if version == previous and documents_only(changes):
        check_documents(commit, version, plan)
        if ocr_failure:
            raise ocr_failure
        return
    if plan.get('scoped_sources'):
        print(f"{plan['impact_scope']}，后端 {len(plan['backend_paths'])} 个测试路径", flush=True)
        if plan.get('report_callers'):
            print('利润核算日调用方 ' + '、'.join(Path(p).stem for p in plan['report_callers']), flush=True)
    elif plan.get('backend_special') and plan.get('warm_previous'):
        print(f"复用后端业务测试，来源 {plan['warm_previous']['commit']}，补跑后端专项及前端验证", flush=True)
    link = plan.get('warm_previous', {})
    for key, label in [('frontend', '前端'), ('browser', 'E2E')]:
        if link.get(key + '_digest'):
            origin = link.get(key + '_commit', link['commit'])
            print(f"{label} 增量基准 {origin[:9]}，累计核对 {len(link.get(key + '_changes', changes))} 个文件", flush=True)
        elif link.get('backend_only') or link.get('web_only'):
            print(f"{label} 未找到可覆盖累计差异的完整记录，按清单逐项核对缓存", flush=True)
    if plan.get('frontend_incremental'):
        print(f"前端增量，选中 {len(plan['frontend_paths'])} 个测试文件", flush=True)
    if link.get('browser_digest') and plan.get('e2e_mode') == 'none':
        print('E2E 增量，已验证核心用例，工具变更无需补跑', flush=True)
    if plan.get('e2e_reused'):
        print(f"E2E 增量，执行 {len(plan['e2e_paths'])} 个规格，复用 {len(plan['e2e_reused'])} 个规格", flush=True)
    if plan.get('frontend_only'):
        print('共享界面范围不明，前端全量及核心 E2E，后端输入一致，沿用已验证结果', flush=True)
    static = version == previous and static_scope(plan)
    print(f"{commit} {plan['severity']} {plan['mode']}，静态增量：{static}", flush=True)
    CACHE.warm_receipt(commit).unlink(missing_ok=True)
    context = cache_for(commit, version, plan).context
    document_failure = None
    if any(map(scheduler['is_document'], changes)):
        if backend_covers_documents(plan):
            print('文档契约：后端门禁已包含，免重复执行', flush=True)
        else:
            try:
                check_documents(commit, version, plan)
            except ValueError as exc:
                document_failure = exc
                print(f'{exc}，继续独立检查', flush=True)
    if plan.get('reason'):
        print('线上基准累计范围 ' + plan['reason'], flush=True)
    if plan.get('mode') == 'incremental':
        print('增量预热，按后端文件及用例、前端文件、E2E 用例逐项核对，补测未通过核验的部分', flush=True)
    progress = WarmProgress(output.parent, commit, plan)
    progress.verified_ocr = OCR_NODE if verified_ocr else None
    gates, _ = release.run_gates(commit, version, plan, production_version=previous, warm=True, checkpoint=progress)
    if ocr_failure:
        raise ocr_failure
    if document_failure:
        raise document_failure
    if progress.handed_off:
        return
    if '前端生产构建' not in gates or context != cache_for(commit, version, plan).context:
        raise ValueError('构建未通过或依赖发生变化')
    if static:
        evidence = static_evidence(commit, version, plan)
        dist = output / 'dist'
        shutil.copytree(ROOT / 'frontend/dist/assets', dist / 'assets', symlinks=True)
        shutil.copyfile(ROOT / 'frontend/dist/index.html', dist / 'index.html')
        saved = dict(evidence, files=asset_hashes(dist))
        CACHE.atomic_json(output / 'static.json', saved)
        CACHE.atomic_json(static_receipt(commit), CACHE.digest(saved))
    elif version != previous:
        # 不把本机依赖、测试结果或配置交给 Docker。
        import tarfile
        with tempfile.TemporaryDirectory() as folder:
            with tempfile.TemporaryFile() as archive:
                subprocess.run(['git', 'archive', commit], stdout=archive, cwd=ROOT, check=True)
                archive.seek(0)
                with tarfile.open(fileobj=archive) as data:
                    data.extractall(folder, filter='data')
            release.build_images(Path(folder), ['', ''], cache_only=True)
    with queue_lock(output.parent):
        if progress.superseded():
            print('候选已更新，保留逐项结果，不签发本轮凭据', flush=True)
            return
        CACHE.atomic_json(output / 'passed.json', context)
        if version == previous:
            # 凭据仍绑定测试计划中的业务基准，不能当作已核验实际部署树的正式发布凭据。
            cache = cache_for(commit, version, plan)
            cache.publish_warmup(release.gate_commands(plan, selection_dir=cache.run_dir))


def checkout(source, root, commit):
    subprocess.run(['git', 'clone', '-q', '--shared', '--no-checkout', str(source), str(root)], check=True)
    subprocess.run(['git', 'checkout', '-q', '--detach', commit], cwd=root, check=True)
    with (root / '.git/info/exclude').open('a') as excludes:
        # 目录规则不覆盖符号链接，隔离检出单独忽略临时挂载点。
        print(f'/{OCR_TEST.parent}/ocr_samples', file=excludes)
        for item in ('backend/.venv', 'dependencies/python313-runtime', 'node_modules', '.env', '.env.test', 'backend/.env'):
            target = root / item
            if not (source / item).exists():
                continue
            if target.parent.resolve() != target.parent:
                raise ValueError('依赖目录不可经过链接')
            target.parent.mkdir(exist_ok=True)
            target.symlink_to((source / item).resolve())
            print('/' + item, file=excludes)


def desktop_idle():
    """只读取最近一次输入距今的时间，不记录输入内容。"""
    if sys.platform != 'darwin':
        return False
    try:
        data = subprocess.check_output(
            ['/usr/sbin/ioreg', '-c', 'IOHIDSystem', '-r', '-d', '1'],
            timeout=2, stderr=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    match = re.search(rb'"HIDIdleTime"\s*=\s*(\d+)', data)
    return bool(match and int(match[1]) >= 120_000_000_000)


def warm_parallel():
    """在启动测试阶段前决定并发，不调整运行中的子进程。"""
    if 'HEIJIN_WARM_PARALLEL' in os.environ:
        return os.environ['HEIJIN_WARM_PARALLEL'] == '1'
    cores = os.cpu_count() or 1
    load = os.getloadavg()[0]
    idle = desktop_idle()
    parallel = idle and load < cores * 0.75
    mode = '并行' if parallel else '串行'
    print(f'1 分钟负载 {load:.2f}，{cores} 核，空闲满两分钟={idle}，测试阶段{mode}', flush=True)
    return parallel


def worker(commit):
    with (STATE / 'worker.lock').open('a') as stream, release.candidate_lock(commit):
        fcntl.flock(stream, fcntl.LOCK_SH)
        if release.git('rev-parse', 'HEAD') != commit or release.git('branch', '--show-current') != 'dev':
            print('已有更新提交，跳过排队任务')
            return
        base = active_baseline()
        version = release.git('show', f'{commit}:VERSION').strip()
        parent = CACHE.version_parent(ROOT, commit, version)
        if parent and CACHE.warm_receipt(parent[0]).is_file():
            print('仅升版，正式打包时核验父提交预热结果并补跑未命中的检查')
            return
        paths = release.release_diff_paths(comparison_baseline(base, commit), commit)
        if not paths or paths == ['docs/版本管理.md']:
            print('无差异或基准不明确，不生成凭据')
            return
        (STATE / (commit + '.json')).unlink(missing_ok=True)
        output = Path(tempfile.mkdtemp(prefix=commit[:12] + '-', dir=STATE))
        with tempfile.TemporaryDirectory(prefix='heijin-check-') as temp:
            root = Path(temp).resolve() / 'source'
            checkout(ROOT, root, commit)
            subprocess.run([sys.executable, '-u', 'scripts/ops/release_warmup.py', 'snapshot',
                            base, commit, str(output)], cwd=root, check=True,
                           env=dict(os.environ, HEIJIN_OCR_SOURCE=str(ROOT / OCR_TEST.parent / 'ocr_samples')))
        if not (output / 'passed.json').is_file():
            return
        CACHE.atomic_json(STATE / (commit + '.json'), {'batch': output.name, 'base': base})
        print(f'提交预检通过 {output.name}')


def hook_path():
    return Path(release.git('rev-parse', '--path-format=absolute', '--git-path', 'hooks/post-commit'))


def install(base):
    path = hook_path()
    script = '#!/bin/sh\n# heijin release warmup\n' + shlex.join([release.PY313, str(ENTRY), 'enqueue']) + '\n'
    if path.is_symlink() or (path.exists() and path.read_text() != script):
        raise ValueError('已有其他提交钩子，保留原文件')
    if subprocess.run(['git', 'config', '--get', 'core.hooksPath'], cwd=ROOT, stdout=subprocess.DEVNULL).returncode != 1:
        raise ValueError('已配置自定义 hooks 路径，不能覆盖')
    if not re.fullmatch('[0-9a-f]{40}', base):
        raise ValueError('需要已核对的线上提交')
    release.git('merge-base', '--is-ancestor', base, 'HEAD')
    (STATE / 'base').write_text(base)
    path.parent.mkdir(exist_ok=True)
    path.write_text(script)
    path.chmod(0o755)
    print(f'提交预检已启用，基准 {base}')


def hook_environment():
    """只在提交钩子内撤回 Apple Git 启动器注入的目录，所有其他环境继续参与校验。"""
    env = os.environ.copy()
    prefix = env.get('GIT_EXEC_PATH', '') + os.pathsep
    if prefix != os.pathsep and env.get('PATH', '').startswith(prefix):
        env['PATH'] = env['PATH'][len(prefix):]
    if sys.platform == 'darwin' and env.get('GIT_EXEC_PATH', '').endswith('/usr/libexec/git-core'):
        sdk = '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk'
        for name, value in [('SDKROOT', sdk), ('LIBRARY_PATH', '/usr/local/lib'), ('CPATH', '/usr/local/include')]:
            if env.get(name) == value:
                env.pop(name)
        if env.get('MANPATH', '').startswith(sdk + '/usr/share/man:'):
            env.pop('MANPATH')
    for key in (*release.git('rev-parse', '--local-env-vars').splitlines(), 'GIT_PREFIX', 'GIT_EXEC_PATH',
                'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_DATE', 'GIT_EDITOR'):
        # 配置计数与继承的 KEY/VALUE 必须成组保留，不能关闭调用者配置。
        if key != 'GIT_CONFIG_COUNT':
            env.pop(key, None)
    return env


def codex_idle():
    """本机所有会话连续一小时无写入才启动预热，只看文件时间。"""
    sessions = Path(os.environ.get('CODEX_HOME') or Path.home() / '.codex') / 'sessions'
    try:
        latest = max(
            (Path(folder) / name).stat().st_mtime
            for folder, _, names in os.walk(sessions, onerror=raise_session_error)
            for name in names if name.endswith('.jsonl')
        )
    except (OSError, ValueError):
        return False
    return time.time() - latest >= 3600


def raise_session_error(error):
    raise error


def wait_for_codex(commit):
    if not codex_idle():
        print('等待本机 Codex 连续空闲满 1 小时', flush=True)
        while True:
            time.sleep(60)
            if release.git('rev-parse', 'HEAD') != commit:
                return
            if codex_idle():
                break
    worker(commit)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['install', 'enqueue', 'run', 'status', 'snapshot'])
    parser.add_argument('args', nargs='*')
    args = parser.parse_args()
    if args.action == 'snapshot':
        base, commit, output = args.args
        source = os.environ.pop('HEIJIN_OCR_SOURCE', None)
        snapshot(base, commit, Path(output), ocr_source=Path(source) if source else None)
        return
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    if args.action == 'install':
        install(args.args[0] if args.args else release.select_production_route('auto', None)['commit'])
        return
    commit = release.git('rev-parse', 'HEAD')
    log = STATE / (commit + '.log')
    if args.action == 'status':
        try:
            progress = json.loads((STATE / 'progress.json').read_text())
            with (STATE / 'worker.lock').open('a') as lock:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    active = progress['commit']
                    if re.fullmatch('[a-f0-9]{40}', active) and progress['remaining']:
                        if active != commit:
                            print(f'最新 {commit[:9]} 排队中，当前 {active[:9]}')
                        log = STATE / (active + '.log')
                        seconds = progress['seconds']
                        eta = '缺少同范围耗时样本' if seconds is None else f'约 {max(0, round(seconds + progress["updated"] - time.time()))} 秒'
                        print(f"已完成 {progress['finished']}，剩余 {len(progress['remaining'])} 阶段，{eta}")
        except (KeyError, ValueError, OSError, TypeError):
            pass
        for lane in ('backend', 'frontend', 'browser'):
            try:
                active = json.loads((STATE / (lane + '.json')).read_text())
                os.kill(active['pid'], 0)
                print(f"{active['title']} 正在运行 {active['commit'][:9]}")
            except (KeyError, ValueError, OSError, TypeError):
                pass
        print(log)
        lines = log.read_text(errors='replace').splitlines() if log.exists() else []
        for line in lines:
            if '失败，继续独立检查' in line or line.startswith(('前端 增量基准', '前端 未找到', 'E2E 未找到', '后端补测原因', '前端补测原因', '前端全量文件', '阶段交接', '板块 ', '待归属测试 ', '前端交接', '后端交接', 'E2E交接', 'E2E 补测原因', 'E2E 用例', '后端全量文件', '增量预热', '范围判定', '复用后端', '前端增量', 'E2E 增量', '后端选测文件', '前端选测文件', '文件迁移按引用')):
                print(line)
        print('\n'.join(lines[-6:])[-1200:] if lines else '等待后台任务启动')
    elif args.action == 'enqueue':
        if (Path.cwd().resolve() != ROOT or release.git('branch', '--show-current') != 'dev'
                or os.environ.get('HEIJIN_SKIP_WARMUP') == '1'):
            return
        env = hook_environment()
        print('提交预检已排队：' + str(log), flush=True)
        with queue_lock(STATE):
            if release.git('rev-parse', 'HEAD') != commit:
                return
            CACHE.atomic_json(STATE / 'pending.json', {'commit': commit})
        with log.open('a') as stream:
            subprocess.Popen([sys.executable, '-u', str(ENTRY), 'run', commit], cwd=ROOT, env=env,
                             start_new_session=True, stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT)
    else:
        wait_for_codex(args.args[0] if args.args else commit)


if __name__ == '__main__':
    main()
