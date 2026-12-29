"""DEPLOY-01 线上镜像清理、发布互锁和磁盘告警。"""
import fcntl
import json
from datetime import datetime

import _repo
import pytest

HOST = _repo.REPO_ROOT / "deploy/scripts/host/image-retention"


@pytest.fixture
def tool(monkeypatch):
    monkeypatch.syspath_prepend(str(HOST))
    import retention
    return retention


def image(n):
    return "sha256:" + f"{n:064x}"


def inventory():
    refs, receipts = {}, []
    for n in (7, 8, 9, 10):
        v = f"1.7.{n}"
        b, f = image(n * 10), image(n * 10 + 1)
        refs[f"heijin-backend:{v}"] = b
        refs[f"heijin-frontend:{v}"] = f
        receipts.append(dict(version=v, previous_version=f"1.7.{n-1}", backend_image=b,
                             frontend_image=f, previous_backend_image=image(n * 10 - 10),
                             previous_frontend_image=image(n * 10 - 9)))
    refs["heijin-local-backend:1.7.10-aaaaaaaaaaaa"] = image(100)
    for i in range(1, 7):
        tag = f"finder-{i:010x}"
        refs[f"heijin-backend:1.7.10-{tag}"] = image(100+i+1)
        refs[f"heijin-backend:1.7.10-before-{tag}"] = image(100+i if i > 1 else 100)
        refs["heijin-backend:1.7.10"] = image(100+i+1)
        receipts.append(dict(version="1.7.10", backend_image=image(100+i+1),
                             frontend_image=image(101), previous_backend_image=image(100+i if i > 1 else 100)))
    return refs, receipts[::-1]


def test_retention_rollback_ids_overrule_old_tags(tool):
    """保留三版、最近三次增量与前置镜像，保护跨版本回滚依赖。"""
    refs, records = inventory()
    refs["heijin-backend:1.6.1"] = image(8)
    records.append(dict(version="1.6.1", backend_image=image(8), frontend_image=image(9)))
    drop = tool.plan(refs, records, set(), [], "1.7.10")
    assert set(drop.values()) == {image(102), image(103), image(8)}
    assert len(drop) == 5


def test_retention_guest_stopped_unknown_alias_and_drill_protection(tool):
    """保护游客、停止容器和未知标签，演练镜像仅淘汰旧版。"""
    refs, records = inventory()
    refs["other:latest"] = image(102)
    refs["heijin-backend:1.6.0-unknown"] = image(22)
    drills = ["heijin-drill-runtime:" + str(n)*64 for n in (1, 2)]
    refs.update(dict(zip(drills, [image(1), image(2)])))
    assert tool.plan(refs, records, {image(103)}, drills, "1.7.10") == {drills[1]: image(2)}


def test_retention_invalid_or_missing_deploy_receipt_stops_cleanup(tool):
    """发布漂移、回滚镜像缺失或记录不足时禁止清理。"""
    refs, records = inventory()
    for bad in (records[1:], records[:7], [dict(records[0], backend_image="broken"), *records[1:]]):
        with pytest.raises(ValueError):
            tool.plan(refs, bad, set(), [], "1.7.10")
    refs.pop("heijin-frontend:1.7.9")
    with pytest.raises(ValueError):
        tool.plan(refs, records, set(), [], "1.7.10")


def test_retention_watermarks_and_preflight(tool):
    """磁盘水位按 65、75、85 分级，发布预留空间不足时阻断。"""
    assert [tool.pressure(n) for n in (64.99, 65, 75, 85)] == [
        (24, "info"), (12, "info"), (6, "warning"), (1, "crit")]
    assert tool.required_space(2**30) >= 4 * 2**30
    assert tool.required_space(0) >= 2 * 2**30


def test_retention_pending_release_and_daily_schedule(tool, tmp_path):
    """新发布只执行一次，每日三点半补扫，未完成发布保留现场。"""
    folder = tmp_path / "local-1.7.10-abcdef"
    folder.mkdir()
    with pytest.raises(ValueError):
        tool.history(tmp_path)
    refs, records = inventory()
    (folder / "release.json").write_text(json.dumps(records[0]))
    history, stamp = tool.history(tmp_path)
    assert history == records[:1]
    state = {"stamp": stamp, "day": "2026-12-28", "tier": 24}
    assert not tool.due(state, stamp, datetime(2026, 12, 29, 3, 29), 24)
    assert tool.due(state, stamp, datetime(2026, 12, 29, 3, 30), 24)
    assert tool.due(state, stamp+"a", datetime(2026, 12, 29, 3, 29), 24)
    assert tool.due(state, stamp, datetime(2026, 12, 29, 3, 29), 6)


def test_retention_deployment_lock_and_failed_health_skip_mutations(tool, tmp_path, monkeypatch):
    """发布锁被占用或健康检查失败时不执行删除。"""
    lock = tmp_path / "lock"
    monkeypatch.setattr(tool, "LOCK", lock)
    monkeypatch.setattr(tool, "STATE", tmp_path)
    monkeypatch.setattr(tool, "history", lambda _: ([], "stamp"))
    calls = []
    monkeypatch.setattr(tool, "execute", lambda *a: calls.append(a))
    def failed(*args):
        raise RuntimeError("unhealthy")
    monkeypatch.setattr(tool, "health", failed)
    with lock.open("a") as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        assert tool.run("apply")["result"] == "busy"
    with pytest.raises(RuntimeError, match="unhealthy"):
        tool.run("apply")
    assert not calls


def test_retention_preflight_before_upload_and_deploy(tool):
    """本机及主机入口在发布前检查磁盘，自动清理仅使用非强制标签删除。"""
    local = (_repo.REPO_ROOT / "scripts/ops/local_release.py").read_text()
    deploy = (_repo.REPO_ROOT / "deploy/scripts/deploy.sh").read_text()
    drill = (_repo.REPO_ROOT / "scripts/ops/production_drill_remote.sh").read_text()
    cloud = (_repo.REPO_ROOT / ".github/workflows/deploy-production.yml").read_text()
    assert drill.index("flock -s") < drill.index('candidate_image="heijin-drill-runtime:')
    assert cloud.index("retention.py preflight") < cloud.index("cat > /tmp/heijin-deploy.tgz.part")
    assert local.index("retention.py preflight") < local.index('IMAGE_LAYERS["upload"]')
    assert deploy.index("retention.py preflight") < deploy.index("docker compose build")
    assert tool.remove_command(["heijin-backend:1.1.1"]) == [
        "docker", "image", "rm", "--no-prune", "heijin-backend:1.1.1"]


def test_retention_container_without_healthcheck_and_image_drift(tool, monkeypatch):
    """无健康探针的容器仍受保护，删除前别名发生漂移时终止。"""
    calls = []
    def fake(*args):
        calls.append(args)
        if args[1] == "ps":
            return "guest"
        if args[1] == "inspect":
            assert 'index .State "Health"' in args[3]
            return f"/guest guest {image(8)} exited 0 -"
        assert args[1:3] == ("image", "inspect")
        return image(22)
    monkeypatch.setattr(tool, "command", fake)
    rows = tool.containers()
    assert rows["guest"][1] == image(8)
    with pytest.raises(RuntimeError, match="changed"):
        tool.execute({"heijin-backend:1.7.0": image(2)}, 24, {}, rows)
    assert not any("rm" in call or "prune" in call for call in calls)


def test_retention_insufficient_disk_blocks_release(tool, monkeypatch):
    """发布空间不足必须明确失败，容量足够时允许继续。"""
    monkeypatch.setattr(tool, "disk", lambda: (90, 3 * 1024**3))
    with pytest.raises(RuntimeError, match="insufficient"):
        tool.preflight(1024**3)
    tool.preflight(0)


def test_retention_legacy_record_is_not_proof_for_removal(tool):
    """旧版仅有上一版引用，缺少自身摘要时不参与删除。"""
    refs, records = inventory()
    refs["heijin-backend:1.3.0"] = image(42)
    old = dict(version="1.3.0", previous_version="1.2.5", previous_backend_image=image(40))
    assert image(42) not in tool.plan(refs, records + [old], set(), [], "1.7.10").values()
    with pytest.raises(ValueError):
        tool.plan(refs, [old] + records, set(), [], "1.7.10")


def test_retention_timer_preview_and_success_receipt(tool, tmp_path, monkeypatch):
    """预演不写入，检查通过才确认本次发布，且重复轮询不再回收。"""
    refs, records = inventory()
    rows = {f"deploy-{s}-1": ["id", refs[f"heijin-{s}:1.7.10"]] for s in ("backend", "frontend")}
    lock = tmp_path / "lock"
    lock.touch()
    monkeypatch.setattr(tool, "LOCK", lock)
    monkeypatch.setattr(tool, "STATE", tmp_path)
    monkeypatch.setattr(tool, "history", lambda _: (records, "stamp"))
    monkeypatch.setattr(tool, "images", lambda: refs)
    monkeypatch.setattr(tool, "health", lambda: ("1.7.10", rows))
    monkeypatch.setattr(tool, "disk", lambda: (80, 4 * 1024**3))
    calls = []
    monkeypatch.setattr(tool, "execute", lambda *a: calls.append(a))
    assert tool.run("plan")["images"] == 2
    assert not calls and not (tmp_path / "success.json").exists()
    assert tool.run("timer")["result"] == "success"
    assert tool.run("timer")["result"] == "idle"
    assert len(calls) == 1 and calls[0][1] == 6
    assert json.loads((tmp_path / "last-run.json").read_text())["images"] == 2


def test_retention_cloud_release_requires_published_receipt_and_image_pair(tool, tmp_path):
    """云端成功记录和发布凭据必须配对，不能仅凭标签认定成功。"""
    releases = tmp_path / "releases"
    (releases / "increments").mkdir(parents=True)
    (releases / "increments" / ("1.7.11-" + "a"*40 + ".json")).write_text("[]")
    (tmp_path / "VERSION").write_text("1.7.11")
    (tmp_path / "release-info").mkdir()
    with pytest.raises(ValueError):
        tool.history(releases)
    (tmp_path / "release-info/1.7.11.json").write_text(json.dumps(
        dict(version="1.7.11", published_at="2026-12-29T00:00:00+00:00")))
    records, _ = tool.history(releases)
    refs, previous = inventory()
    with pytest.raises(ValueError):
        tool.plan(refs, records + previous, set(), [], "1.7.11")
    refs["heijin-frontend:1.7.11"] = image(110)
    refs["heijin-backend:1.7.11"] = image(111)
    removed = tool.plan(refs, records + previous, set(), [], "1.7.11")
    assert not {image(111), image(110), image(107)} & set(removed.values())


def test_retention_failure_never_writes_success(tool, tmp_path, monkeypatch):
    """执行中途失败仍复测原服务，保留下一轮重试资格。"""
    refs, records = inventory()
    rows = {f"deploy-{s}-1": ["id", refs[f"heijin-{s}:1.7.10"]] for s in ("backend", "frontend")}
    lock = tmp_path / "lock"
    lock.touch()
    monkeypatch.setattr(tool, "LOCK", lock)
    monkeypatch.setattr(tool, "STATE", tmp_path)
    monkeypatch.setattr(tool, "history", lambda _: (records, "stamp"))
    monkeypatch.setattr(tool, "images", lambda: refs)
    probes = []
    def check():
        probes.append(True)
        return "1.7.10", rows
    def abort(*args):
        raise RuntimeError("docker error")
    monkeypatch.setattr(tool, "health", check)
    monkeypatch.setattr(tool, "execute", abort)
    with pytest.raises(RuntimeError, match="docker error"):
        tool.run("timer")
    assert len(probes) == 2 and not (tmp_path / "success.json").exists()
