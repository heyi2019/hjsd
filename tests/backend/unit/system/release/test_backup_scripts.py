"""BACKUP-01 备份/恢复脚本契约（PostgreSQL 时代）。

背景：正式库切 PG 后，原 SQLite 备份链（`backup_db.py` / `restore_db.py` /
`heijin_erp_v1_*.db`）已整体下线。SQLite 版脚本在 PG 下有两种坏结局——每日
FATAL exit 1（cron 报警但没备份），或「成功」备份一份早已过期的 SQLite 文件
（比没备份更危险）。本文件把新链路的契约锁死：

1. 脚本层不得再出现 SQLite 备份入口；
2. `backup_daily.sh` 在 db 容器内跑 `pg_dump -Fc`，产物 = `.dump` + `.sha256`，
   并按 `ERP_BACKUP_KEEP` 滚动，失败必须非零退出且不留半成品；
3. `restore_pg.sh` 默认拒绝执行、校验和不符必须拒收、恢复必须单事务
   （失败不留半套表）。

外部边界（docker / pg_dump / pg_restore）全部用假 docker 桩替换，不依赖真实
PostgreSQL 与 docker，可在 CI 与本地秒级跑完。
"""
from __future__ import annotations

from datetime import date, timedelta
import hashlib
import os
import shutil
import stat
import subprocess
from pathlib import Path
import pytest
import _repo  # 仓库根解析：向上找 pytest.ini，避免写死 parents[N]

PROJECT_ROOT = _repo.REPO_ROOT
DEPLOY_SCRIPTS = PROJECT_ROOT / "deploy" / "scripts"
BACKEND_SCRIPTS = PROJECT_ROOT / "backend" / "scripts"

def _fake_toc(toc_tables: int) -> str:
    """生成与真实 pg_dump 一致的 TOC 片段：每张表一条 TABLE + 一条 TABLE DATA。"""
    lines = ["; Archive created at 2026-11-02 03:20:00"]
    seq = 1
    for i in range(toc_tables):
        lines.append(f"{seq}; 0 0 TABLE public tbl{i} erp_app")
        seq += 1
    for i in range(toc_tables):
        lines.append(f"{seq}; 0 0 TABLE DATA public tbl{i} erp_app")
        seq += 1
    lines.append(f"{seq}; 0 0 SEQUENCE public tbl0_id_seq erp_app")
    return "\n".join(lines)


def _fake_docker(
    tmp_path: Path,
    *,
    dump_exit: int = 0,
    restore_exit: int = 0,
    psql_tables: int = 1,
    toc_tables: int | None = None,
) -> Path:
    """桩掉 docker：只模拟本链路真正用到的几类调用。

    psql_tables 与 toc_tables 分开可控，用来构造「源库表数 ≠ 归档表数」的截断场景。
    """
    toc = _fake_toc(psql_tables if toc_tables is None else toc_tables)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    docker = bin_dir / "docker"
    docker.write_text(
        "#!/usr/bin/env bash\n"
        "set -uo pipefail\n"
        'args="$*"\n'
        'case "$args" in\n'
        '  *"ps --status running --services"*) printf "db\\nbackend\\n"; exit 0 ;;\n'
        '  *"ps -q"*) printf "fakecid0123456789\\n"; exit 0 ;;\n'
        '  *"ps --format"*) printf "heijin-db-1\\n"; exit 0 ;;\n'
        "  *psql*)\n"
        f"    printf '{psql_tables}\\n'\n"
        "    exit 0 ;;\n"
        "  *pg_dump*)\n"
        '    if [[ -n "${FAKE_DOCKER_FAIL_DB:-}" && "$args" == *"-d ${FAKE_DOCKER_FAIL_DB} "* ]]; then exit 1; fi\n'
        f"    [[ {dump_exit} -ne 0 ]] && exit {dump_exit}\n"
        "    printf 'PGDMP fake pg_dump archive body\\n'\n"
        "    exit 0 ;;\n"
        '  *"pg_restore --list"*|*"pg_restore -l"*) cat <<\'TOC\'\n'
        f"{toc}\n"
        "TOC\n"
        "    exit 0 ;;\n"
        "  *pg_restore*)\n"
        f"    exit {restore_exit} ;;\n"
        "esac\n"
        "exit 0\n",
        encoding="utf-8",
    )
    docker.chmod(docker.stat().st_mode | stat.S_IXUSR)
    return bin_dir


def _deploy_tree(tmp_path: Path, **kwargs) -> tuple[Path, Path, Path]:
    """搭一个隔离的 deploy 目录：脚本全量拷入、.env 就位、docker 走桩。"""
    deploy_dir = tmp_path / "deploy"
    scripts_dir = deploy_dir / "scripts"
    scripts_dir.mkdir(parents=True)
    for script in DEPLOY_SCRIPTS.glob("*.sh"):
        shutil.copy2(script, scripts_dir / script.name)
    (deploy_dir / ".env").write_text("POSTGRES_DB=heijin_erp\nPOSTGRES_USER=erp_app\n", encoding="utf-8")
    bin_dir = _fake_docker(tmp_path, **kwargs)
    return deploy_dir, scripts_dir, bin_dir


def _run(script: Path, bin_dir: Path, *args: str, extra_env: dict[str, str] | None = None):
    env = {
        **os.environ,
        **(extra_env or {}),
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
    }
    return subprocess.run(
        ["bash", str(script), *args],
        # 脚本输出含中文：显式钉 UTF-8 并容错，避免 CI 的非 UTF-8 locale 让断言挂在解码上
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        env=env,
        check=False,
    )


def _run_local_backup(tmp_path: Path, scripts_dir: Path, bin_dir: Path, **extra_env: str):
    # 本地脚本会为 cron 补全 PATH，用 shell 函数隔离 docker 边界。
    bash_env = tmp_path / "local-backup-env.sh"
    bash_env.write_text('docker() { "$FAKE_DOCKER_PATH" "$@"; }\nexport -f docker\n', encoding="utf-8")
    return _run(
        scripts_dir / "backup_local.sh", bin_dir,
        extra_env={
            "BASH_ENV": str(bash_env),
            "FAKE_DOCKER_PATH": str(bin_dir / "docker"),
            "ERP_LOCAL_BACKUP_DBS": "",
            "ERP_BACKUP_KEEP": "",
            "ERP_LOCAL_BACKUP_DIR": str(tmp_path / "backups" / "local"),
            **extra_env,
        },
    )


def test_local_backup_defaults_to_seven_independent_copies_per_database(tmp_path: Path) -> None:
    _, scripts_dir, bin_dir = _deploy_tree(tmp_path)
    out = tmp_path / "backups" / "local"
    out.mkdir(parents=True)
    for db in ("heijin_erp_dev", "heijin_erp_release"):
        for index in range(7):
            old = out / f"{db}_20000101_00000{index}.dump"
            old.write_bytes(b"old backup")
            old.with_suffix(".dump.sha256").write_text("old checksum\n", encoding="utf-8")
            os.utime(old, (946684800 + index, 946684800 + index))

    result = _run_local_backup(tmp_path, scripts_dir, bin_dir)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "BACKUP_OK" in result.stdout
    for db in ("heijin_erp_dev", "heijin_erp_release"):
        dumps = list(out.glob(f"{db}_*.dump"))
        assert len(dumps) == 7
        newest = max(dumps, key=lambda path: path.stat().st_mtime)
        checksum = newest.with_suffix(".dump.sha256").read_text(encoding="utf-8").split()[0]
        assert checksum == hashlib.sha256(newest.read_bytes()).hexdigest()
        assert not (out / f"{db}_20000101_000000.dump").exists()
        assert not (out / f"{db}_20000101_000000.dump.sha256").exists()


def test_local_backup_does_not_report_success_when_release_dump_fails(tmp_path: Path) -> None:
    _, scripts_dir, bin_dir = _deploy_tree(tmp_path)

    result = _run_local_backup(tmp_path, scripts_dir, bin_dir, FAKE_DOCKER_FAIL_DB="heijin_erp_release")

    assert result.returncode != 0
    assert "heijin_erp_release：pg_dump 失败" in result.stderr
    assert list((tmp_path / "backups" / "local").glob("heijin_erp_dev_*.dump"))
    assert "BACKUP_OK" not in result.stdout
    assert not list((tmp_path / "backups" / "local").glob("*.partial"))


def test_no_sqlite_backup_entry_point_left() -> None:
    """备份链只允许 pg_dump：残留 SQLite 入口会让「备份成功」变成一句谎话。"""
    offenders: list[str] = []
    for directory in (DEPLOY_SCRIPTS, BACKEND_SCRIPTS):
        for path in directory.glob("*.sh"):
            text = path.read_text(encoding="utf-8")
            # 注释里说明历史可以，但不能有可执行调用。
            for line in text.splitlines():
                stripped = line.strip()
                if stripped.startswith("#"):
                    continue
                if "backup_db.py" in stripped or "restore_db.py" in stripped:
                    offenders.append(f"{path.name}: {stripped}")
    assert not offenders, "仍存在 SQLite 备份入口调用：\n" + "\n".join(offenders)
    assert not (BACKEND_SCRIPTS / "backup_db.py").exists(), "SQLite 备份脚本应已删除"
    assert not (BACKEND_SCRIPTS / "restore_db.py").exists(), "SQLite 恢复脚本应已删除"


def test_backup_daily_writes_dump_and_sha256(tmp_path: Path) -> None:
    _, scripts_dir, bin_dir = _deploy_tree(tmp_path)

    result = _run(scripts_dir / "backup_daily.sh", bin_dir)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "BACKUP_OK" in result.stdout
    dumps = sorted((tmp_path / "backups").glob("heijin_erp_pg_*.dump"))
    assert len(dumps) == 1, result.stdout
    sidecar = dumps[0].with_suffix(".dump.sha256")
    assert sidecar.exists(), "备份必须配一个 sha256 sidecar（异地留存与恢复都靠它）"
    assert len(sidecar.read_text().split()[0]) == 64
    assert not list((tmp_path / "backups").glob("*.partial")), "失败/成功的中间文件都不许留在备份目录"


def test_backup_daily_allows_empty_database(tmp_path: Path) -> None:
    """空库是合法状态（首次部署 / 刚建的空目标库），不能因此拒绝备份。

    回归背景：闸门最初写成「归档里必须有 schema 对象」，结果空库备份被判为坏备份，
    连带把「恢复前先备份当前库」这条退路也堵死了——首次部署与空库恢复都会卡在这里。
    """
    _, scripts_dir, bin_dir = _deploy_tree(tmp_path, psql_tables=0)

    result = _run(scripts_dir / "backup_daily.sh", bin_dir)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "BACKUP_OK" in result.stdout
    assert "空库" in result.stderr
    assert len(list((tmp_path / "backups").glob("*.dump"))) == 1


def test_backup_daily_rejects_truncated_archive(tmp_path: Path) -> None:
    """源库 5 张表、归档只有 1 张 = 截断或连错库，必须拒收而不是留成「最新备份」。"""
    _, scripts_dir, bin_dir = _deploy_tree(tmp_path, psql_tables=5, toc_tables=1)

    result = _run(scripts_dir / "backup_daily.sh", bin_dir)

    assert result.returncode != 0
    assert "备份表数不一致" in result.stderr
    assert not list((tmp_path / "backups").glob("*.dump")), "不一致的归档不许落成正式备份"


def test_backup_daily_rotates_and_keeps_latest(tmp_path: Path) -> None:
    """KEEP 必须在宿主机侧生效：超量只删最旧，最新一份必须留下。"""
    _, scripts_dir, bin_dir = _deploy_tree(tmp_path)
    out = tmp_path / "backups"
    out.mkdir()
    for stamp in ("20200101_000000", "20200102_000000", "20200103_000000"):
        old = out / f"heijin_erp_pg_{stamp}.dump"
        old.write_bytes(b"PGDMP stale")
        (out / f"heijin_erp_pg_{stamp}.dump.sha256").write_text("0" * 64 + "  x\n", encoding="utf-8")

    result = _run(scripts_dir / "backup_daily.sh", bin_dir, extra_env={"ERP_BACKUP_KEEP": "2"})

    assert result.returncode == 0, result.stdout + result.stderr
    kept = sorted(p.name for p in out.glob("heijin_erp_pg_*.dump"))
    assert len(kept) == 2, kept
    assert "heijin_erp_pg_20200101_000000.dump" not in kept, "最旧一份应被滚动删除"
    assert not (out / "heijin_erp_pg_20200101_000000.dump.sha256").exists(), "sidecar 必须随备份一起删"


def test_backup_daily_fails_loudly_when_pg_dump_fails(tmp_path: Path) -> None:
    """pg_dump 失败必须非零退出且不留半成品——cron 不能把失败伪装成「今天没数据」。"""
    _, scripts_dir, bin_dir = _deploy_tree(tmp_path, dump_exit=1)

    result = _run(scripts_dir / "backup_daily.sh", bin_dir)

    assert result.returncode != 0
    assert "pg_dump 失败" in result.stderr
    out = tmp_path / "backups"
    assert not list(out.glob("*.dump")), "失败的备份不许落成 .dump"
    assert not list(out.glob("*.partial")), "半成品必须清掉"


def test_backup_daily_refuses_when_db_service_not_running(tmp_path: Path) -> None:
    """db 没起来时不能「备份成功」，否则留下一个空产物让人误以为有备份。"""
    _, scripts_dir, bin_dir = _deploy_tree(tmp_path)
    docker = bin_dir / "docker"
    # 覆盖桩：db 服务不在运行列表里
    docker.write_text(
        "#!/usr/bin/env bash\n"
        'args="$*"\n'
        'case "$args" in\n'
        '  *"ps --status running --services"*) printf "frontend\\n"; exit 0 ;;\n'
        "  *) exit 0 ;;\n"
        "esac\n",
        encoding="utf-8",
    )
    docker.chmod(0o755)

    result = _run(scripts_dir / "backup_daily.sh", bin_dir)

    assert result.returncode != 0
    assert "db 容器未运行" in result.stderr


def test_restore_requires_explicit_confirmation(tmp_path: Path) -> None:
    """不加 --yes 必须拒绝：恢复会覆盖正式库全部数据，不能靠「顺手跑一下」。"""
    _, scripts_dir, bin_dir = _deploy_tree(tmp_path)
    dump = tmp_path / "heijin_erp_pg_20261102_032000.dump"
    dump.write_bytes(b"PGDMP payload")

    result = _run(scripts_dir / "restore_pg.sh", bin_dir, "--backup", str(dump))

    assert result.returncode != 0
    assert "--yes" in result.stderr


def test_restore_rejects_checksum_mismatch(tmp_path: Path) -> None:
    _, scripts_dir, bin_dir = _deploy_tree(tmp_path)
    dump = tmp_path / "heijin_erp_pg_20261102_032000.dump"
    dump.write_bytes(b"PGDMP payload")
    dump.with_suffix(".dump.sha256").write_text("f" * 64 + "  x\n", encoding="utf-8")

    result = _run(scripts_dir / "restore_pg.sh", bin_dir, "--backup", str(dump), "--yes", "--no-pre-backup")

    assert result.returncode != 0
    assert "校验和不匹配" in result.stderr


def test_restore_is_single_transaction_and_tolerates_broken_backup(tmp_path: Path) -> None:
    """恢复必须单事务，且 pg_restore 报错时以非零退出（库由事务回滚保证不变）。"""
    _, scripts_dir, bin_dir = _deploy_tree(tmp_path, restore_exit=1)
    text = (scripts_dir / "restore_pg.sh").read_text(encoding="utf-8")
    assert "--single-transaction" in text, "恢复必须单事务，否则失败会留下半套表"

    dump = tmp_path / "heijin_erp_pg_20261102_032000.dump"
    dump.write_bytes(b"PGDMP payload")

    result = _run(scripts_dir / "restore_pg.sh", bin_dir, "--backup", str(dump), "--yes", "--no-pre-backup")

    assert result.returncode != 0
    assert "pg_restore 失败" in result.stderr


@pytest.fixture
def recovery(monkeypatch):
    monkeypatch.syspath_prepend(str(DEPLOY_SCRIPTS / "host" / "recovery-points"))
    import recovery_points
    return recovery_points


def test_recovery_retains_distinct_days_and_calendar_weeks(recovery):
    """恢复点滚动保留七天和前四周，跨年及同日重复不挤掉历史。"""
    day = date(2027, 1, 6)
    dates = [day - timedelta(days=i) for i in range(50)]
    retained = set(dates) - recovery.expired(dates + [day] * 20)
    assert retained == set(dates[:7]) | {dates[i] for i in (10, 17, 24, 31)}
    assert not recovery.expired(dates[::8])
    sparse = [day - timedelta(days=i * 8) for i in range(14)]
    assert recovery.expired(sparse) == set(sparse[11:])


def test_recovery_failure_keeps_prior_backup_and_retries(recovery, mac_pull, tmp_path, monkeypatch):
    """恢复演练失败保留旧备份，成功后同日再跑不能替换已验证的恢复点。"""
    day = date(2026, 12, 29)
    def capture(stage, previous):
        (stage / "partial").write_text("incomplete")
        raise ValueError("restore failed")
    def success(stage, previous):
        import json
        _mac_snapshot(mac_pull, day.isoformat(), stage)
        record = json.loads((stage / "verified.json").read_bytes())
        return dict(record, attachment=1, artwork=0, unreferenced=0, revision="0023")
    monkeypatch.setattr(recovery, "capture", success)
    recovery.daily(tmp_path, day)
    monkeypatch.setattr(recovery, "capture", capture)
    recovery.daily(tmp_path, day)
    with pytest.raises(ValueError, match="restore failed"):
        recovery.daily(tmp_path, day + timedelta(days=1))
    assert list(tmp_path.iterdir()) == [tmp_path / day.isoformat()]
    assert set(recovery.published(tmp_path)) == {day}


def test_recovery_verifies_attachment_digest_and_artwork_preview(recovery):
    """附件丢失、同尺寸内容损坏和作图缩略图缺失都必须阻止发布备份。"""
    files = {"a": [10, "abc"], "artwork/b": [12, "def"], "artwork/b.jpg": [3, "ghi"]}
    rows = [("attachment", "a", 10, "abc"), ("artwork", "b", 12, "def")]
    assert recovery.match_files(files, rows) == {"attachment": 1, "artwork": 1, "unreferenced": 0}
    extra = dict(files, retained=[2, "xyz"])
    assert recovery.match_files(extra, rows)["unreferenced"] == 1
    assert "retained" in extra
    for key in files:
        incomplete = files.copy()
        incomplete.pop(key)
        with pytest.raises(ValueError):
            recovery.match_files(incomplete, rows)
    with pytest.raises(ValueError):
        recovery.match_files(dict(files, a=[10, "xyz"]), rows)


def test_recovery_links_only_identical_backup_files(recovery, tmp_path):
    """仅同内容的历史备份文件允许复用，拒绝符号链接。"""
    old = tmp_path / "old" / "attachments"
    new = tmp_path / "new" / "attachments"
    for path in (old, new):
        path.mkdir(parents=True)
        (path / "same").write_bytes(b"abc")
        (path / "diff").write_bytes(path.parent.name.encode())
    recovery.attachments(new, old.parent)
    assert (new / "same").samefile(old / "same")
    assert not (new / "diff").samefile(old / "diff")
    (new / "link").symlink_to(old / "same")
    with pytest.raises(ValueError):
        recovery.attachments(new, None)


def test_recovery_rotation_excludes_unmanaged_paths(recovery, tmp_path):
    """未验证目录和外部软链接不进入清理范围。"""
    folder = tmp_path / "2026-11-01"
    folder.mkdir()
    (folder / "verified.json").write_text('{"format":"other"}')
    (tmp_path / "2026-11-02").symlink_to(folder)
    (tmp_path / "2026-11-03").mkdir()
    assert recovery.published(tmp_path) == {}


@pytest.fixture
def mac_pull(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(DEPLOY_SCRIPTS / "local"))
    import pull_recovery_points
    monkeypatch.setattr(pull_recovery_points, "ROOT", tmp_path)
    return pull_recovery_points


def _mac_snapshot(pull, day, folder):
    import json
    dump = "heijin_erp_pg_20261229_031000.dump"
    (folder / dump).write_bytes(b"PGDMP sample")
    sha = pull.digest(folder / dump)
    (folder / (dump + ".sha256")).write_text(sha + "  " + dump)
    (folder / "attachments").mkdir()
    asset = folder / "attachments" / "img"
    asset.write_bytes(b"ok")
    manifest = folder / "files.json"
    manifest.write_text(json.dumps({"img": [2, pull.digest(asset)]}))
    record = dict(format=pull.FORMAT, date=day, dump=dump, sha256=sha, files=1,
                  manifest_sha256=pull.digest(manifest))
    (folder / "verified.json").write_text(json.dumps(record))
    return 2


def test_mac_backup_rotates_only_after_verification(mac_pull, monkeypatch, tmp_path):
    """Mac 拉取的第四份损坏时保留前三份，重试成功后只轮换最早受管副本。"""
    pull = mac_pull
    unmanaged = tmp_path / "2026-09-01"
    unmanaged.mkdir()
    def download(day, stage):
        return _mac_snapshot(pull, day, stage)
    monkeypatch.setattr(pull, "download", download)
    days = ["2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29"]
    for day in days[:3]:
        monkeypatch.setattr(pull.subprocess, "check_output", lambda *a, **kw: "./" + day)
        assert pull.sync(pull.datetime.fromisoformat(day + "T04:00"))["files"] == 1
    def corrupt(day, stage):
        download(day, stage)
        (stage / "attachments/img").write_bytes(b"no")
    monkeypatch.setattr(pull, "download", corrupt)
    monkeypatch.setattr(pull.subprocess, "check_output", lambda *a, **kw: "./" + days[-1])
    now = pull.datetime.fromisoformat(days[-1] + "T04:00")
    with pytest.raises(ValueError, match="attachment checksum"):
        pull.sync(now)
    assert pull.managed() == days[:3] and not (tmp_path / days[-1]).exists()
    monkeypatch.setattr(pull, "download", download)
    assert pull.sync(now)["status"] == "downloaded"
    assert pull.managed() == days[1:] and unmanaged.exists()
    assert pull.sync(now)["status"] == "current"


def test_mac_backup_rejects_untrusted_members_and_excess_size(mac_pull, tmp_path):
    """拉取归档拒绝越界路径、软链接和超出磁盘预算的文件。"""
    import io
    import tarfile
    for name, kind in [("../escape", tarfile.REGTYPE), ("attachments/a", tarfile.SYMTYPE),
                       ("attachments/b", tarfile.REGTYPE)]:
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode="w") as tar:
            item = tarfile.TarInfo(name)
            item.type = kind
            item.size = 2
            tar.addfile(item, io.BytesIO(b"xx"))
        stream.seek(0)
        with pytest.raises(ValueError):
            mac_pull.receive(stream, tmp_path, 1)
    assert not list(tmp_path.iterdir())


def test_mac_backup_detects_database_and_manifest_changes(mac_pull, tmp_path):
    """数据库或附件清单发生变化时禁止落为本地成功副本。"""
    day = "2026-12-29"
    _mac_snapshot(mac_pull, day, tmp_path)
    assert mac_pull.checked_folder(tmp_path, day) == 1
    for path in (next(tmp_path.glob("*.dump")), tmp_path / "files.json"):
        original = path.read_bytes()
        path.write_bytes(original + b"x")
        with pytest.raises(ValueError, match="checksum"):
            mac_pull.checked_folder(tmp_path, day)
        path.write_bytes(original)


def test_mac_current_detects_damaged_attachment(mac_pull, tmp_path, monkeypatch):
    """同日验证记录不能掩盖同尺寸附件损坏。"""
    day = "2026-12-29"
    folder = tmp_path / day
    folder.mkdir()
    _mac_snapshot(mac_pull, day, folder)
    mac_pull.receipt(day).write_text(mac_pull.digest(folder / "verified.json"))
    (folder / "attachments/img").write_bytes(b"no")
    monkeypatch.setattr(mac_pull.subprocess, "check_output", lambda *a, **kw: pytest.fail("无需联网"))
    with pytest.raises(ValueError, match="attachment checksum"):
        mac_pull.sync(mac_pull.datetime.fromisoformat(day + "T04:00"))


def test_recovery_rechecks_same_day_before_skipping(recovery, mac_pull, tmp_path, monkeypatch):
    """恢复点已发布但数据库包损坏，重启后不得宣告成功。"""
    day = date(2026, 12, 29)
    folder = tmp_path / day.isoformat()
    folder.mkdir()
    _mac_snapshot(mac_pull, day.isoformat(), folder)
    next(folder.glob("*.dump")).write_bytes(b"broken")
    monkeypatch.setattr(recovery, "capture", lambda *args: pytest.fail("禁止覆盖"))
    with pytest.raises(ValueError, match="checksum"):
        recovery.daily(tmp_path, day)


def test_mac_rotation_keeps_old_backup_when_retained_day_is_damaged(mac_pull, tmp_path, monkeypatch):
    """中间日期缺附件时，先阻止轮换，不能提前删除最早可用副本。"""
    days = ["2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29"]
    for day in days:
        folder = tmp_path / day
        folder.mkdir()
        _mac_snapshot(mac_pull, day, folder)
        mac_pull.receipt(day).write_text(mac_pull.digest(folder / "verified.json"))
    (tmp_path / days[1] / "attachments/img").unlink()
    monkeypatch.setattr(mac_pull.subprocess, "check_output", lambda *a, **kw: "./" + days[-1])
    with pytest.raises(FileNotFoundError):
        mac_pull.sync(mac_pull.datetime.fromisoformat(days[-1] + "T04:00"))
    assert mac_pull.managed() == days
    assert mac_pull.checked_folder(tmp_path / days[0], days[0]) == 1


def test_mac_interrupted_download_retries_with_bounded_status(mac_pull, tmp_path, monkeypatch):
    """下载中断仅回收本次暂存文件，重试后原子替换状态并保留历史残留供核对。"""
    import json

    day = mac_pull.datetime.now(mac_pull.TZ).date().isoformat()
    prior = tmp_path / ".incoming-prior"
    prior.mkdir()
    (prior / "keep").write_bytes(b"retain")
    monkeypatch.setattr(mac_pull.subprocess, "check_output", lambda *a, **kw: "./" + day)
    monkeypatch.setattr(mac_pull.os, "umask", lambda mode: None)

    def interrupted(day, stage):
        (stage / "partial").write_bytes(b"x")
        raise OSError("interrupted")

    monkeypatch.setattr(mac_pull, "download", interrupted)
    assert mac_pull.main() == 1
    status = tmp_path / ".status.json"
    failed = json.loads(status.read_text())
    assert failed["error"] == "OSError" and failed["pending"] == 1
    assert not mac_pull.managed()
    monkeypatch.setattr(mac_pull, "download", lambda day, stage: _mac_snapshot(mac_pull, day, stage))
    assert mac_pull.main() == 0
    assert json.loads(status.read_text())["status"] == "downloaded"
    assert mac_pull.main() == 0
    current = json.loads(status.read_text())
    assert current["status"] == "current" and "error" not in current
    assert current["retained"] == [day] and current["pending"] == 1
    assert (prior / "keep").read_bytes() == b"retain"
    assert not (tmp_path / ".status.tmp").exists()


@pytest.mark.parametrize("fault", ["truncated", "interrupted", "missing_attachment"])
def test_restore_check_rejects_incomplete_point_and_stops_container(recovery, tmp_path, monkeypatch, fault):
    """损坏、恢复中断和附件缺失必须向上抛出，且清理本次恢复容器。"""
    dump = tmp_path / "sample.dump"
    dump.write_bytes(b"PGDMP")
    stopped = []

    def command(*args, **kwargs):
        if args[1] == "run":
            assert "--network=none" in args and "--tmpfs" in args and "--rm" in args
            return "isolated"
        if args[1] == "stop":
            stopped.append(args[-1])
            return ""
        if "pg_restore" in args:
            assert "--single-transaction" in args and "--exit-on-error" in args
            assert kwargs["stdin"].read() == b"PGDMP"
            if fault == "truncated":
                raise subprocess.CalledProcessError(1, "pg_restore")
            if fault == "interrupted":
                raise KeyboardInterrupt()
            return ""
        assert "psql" in args
        return "0025" if "alembic_version" in args[-1] else '["attachment","receipt",5,"abc"]'

    monkeypatch.setattr(recovery, "command", command)
    monkeypatch.setattr(recovery.subprocess, "run", lambda *a, **kw: subprocess.CompletedProcess(a, 0))
    expected = {"truncated": subprocess.CalledProcessError, "interrupted": KeyboardInterrupt,
                "missing_attachment": ValueError}[fault]
    with pytest.raises(expected, match="attachment" if fault == "missing_attachment" else None):
        recovery.restore_check("postgres:16-alpine", dump, {})
    assert stopped == ["isolated"]


@pytest.mark.parametrize("used,connections,level", [(74, 79, 0), (75, 80, 1), (85, 90, 2)])
def test_recovery_health_thresholds(recovery, tmp_path, used, connections, level):
    """只读巡检按磁盘及 PostgreSQL 连接压力分级，不泄露日志内容。"""
    import recovery_health as health

    point = tmp_path / "2027-01-02"
    point.mkdir()
    (point / "verified.json").write_text('{"format":"heijin-recovery-v1","date":"2027-01-02","verified_at":"2027-01-02T03:20:00+08:00","dump":"heijin_erp_pg_20270102_031000.dump"}')
    for name in ("heijin_erp_pg_20270102_031000.dump", "heijin_erp_pg_20270102_031000.dump.sha256", "files.json"):
        (point / name).write_text("fixture")
    now = health.datetime(2027, 1, 3, 3, 30, tzinfo=recovery.TZ)
    assert health.recovery_age(tmp_path, now) == 1450
    assert health.pressure(used, 75, 85) == level
    assert health.pressure(connections, 80, 90) == level
    logs = 'GET /api/orders?private=value HTTP/1.1" 503\n账户日额合并失败，稍后重试（异常）\nGET /ok HTTP/1.1" 200'
    assert health.log_counts(logs) == {"http_5xx": 1, "task_errors": 1}
    (point / "heijin_erp_pg_20270102_031000.dump").unlink()
    with pytest.raises(ValueError):
        health.recovery_age(tmp_path, now)


def test_recovery_health_missing_observations(recovery, monkeypatch, tmp_path):
    """恢复点缺失或 Docker 不可用仍保留其他检测结果且返回严重告警。"""
    import recovery_health as health

    def failed():
        raise RuntimeError("private-value")
    monkeypatch.setattr(recovery, "sources", failed)
    result = health.inspect(tmp_path)
    assert result["level"] == 2
    assert set(result["failed"]) == {"backup", "services"}
    assert "disk_pct" in result and "private-value" not in str(result)


def test_recovery_health_keeps_independent_signals(recovery, monkeypatch, tmp_path):
    """数据库探针超时也要统计后台失败，告警不得回显业务内容。"""
    import recovery_health as health

    monkeypatch.setattr(recovery, "sources", lambda: [("db", "image"), ("api", "image")])
    monkeypatch.setattr(health, "recovery_age", lambda root, now: 26 * 60)

    def command(args, **options):
        assert options["timeout"] == 15
        if args[1] == "exec":
            raise subprocess.TimeoutExpired("private-value", 15)
        assert args == ["docker", "logs", "--since", "5m", "--tail", "5001", "api"]
        return "资金凭证识别任务暂停 private-value\n" + "ok\n" * 5000

    monkeypatch.setattr(subprocess, "check_output", command)
    result = health.inspect(tmp_path)
    assert result["failed"] == ["database"]
    assert result["task_errors"] == result["logs_truncated"] == 1
    assert result["level"] == 2 and "private-value" not in str(result)
