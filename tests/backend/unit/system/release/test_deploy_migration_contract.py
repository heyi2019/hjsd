"""DEPLOY-01 发布脚本的首次部署与健康检查退出码守卫。"""


from __future__ import annotations

from deploy_contract_support import _release_tree, _run




import json


import shlex












import _repo  # 仓库根解析：向上找 pytest.ini，避免写死 parents[N]


import pytest


PROJECT_ROOT = _repo.REPO_ROOT


SOURCE_SCRIPT = PROJECT_ROOT / "deploy" / "scripts" / "deploy.sh"


COMPOSE_FILE = PROJECT_ROOT / "deploy" / "docker-compose.yml"


@pytest.mark.parametrize("before_version,after_version,before,after,allowed", [
    ("0013", "0014", [[1, "CUSTOM", "原配置", "CUSTOMER", True, [{"value": "a"}], None]],
     [[1, "CUSTOM", "原配置", "CUSTOMER", True, [{"value": "a"}], None], [2, "WECHAT_FOLLOWUP_STATUS", "微信跟进状态", "CUSTOMER", True, [], None]], True),
    ("0013", "0014", [[1, "CUSTOM", "原配置", "CUSTOMER", True, [{"value": "a"}], None]],
     [[1, "CUSTOM", "原配置", "CUSTOMER", True, [{"value": "changed"}], None], [2, "WECHAT_FOLLOWUP_STATUS", "微信跟进状态", "CUSTOMER", True, [], None]], False),
    ("0013", "0014", [[1, "CUSTOM", "原配置", "CUSTOMER", True, [], None]],
     [[2, "WECHAT_FOLLOWUP_STATUS", "微信跟进状态", "CUSTOMER", True, [], None]], False),
    ("0013", "0014", [[1, "CUSTOM", "原配置", "CUSTOMER", True, [], None]],
     [[1, "CUSTOM", "原配置", "CUSTOMER", True, [], None], [2, "WECHAT_FOLLOWUP_STATUS", "微信跟进状态", "CUSTOMER", True, [{"value": "unexpected"}], None]], False),
    ("0014", "0014", [[1, "CUSTOM", "原配置", "CUSTOMER", True, [], None]],
     [[1, "CUSTOM", "原配置", "CUSTOMER", True, [], None], [2, "WECHAT_FOLLOWUP_STATUS", "微信跟进状态", "CUSTOMER", True, [], None]], False),
    ("0014", "0014", [[1, "CUSTOM", "原配置", "CUSTOMER", True, [], None]],
     [[1, "OTHER", "原配置", "CUSTOMER", True, [], None]], False),
    ("0013", "0014", [[3, "WECHAT_FOLLOWUP_STATUS", "自定义", "CUSTOMER", True, [{"value": "kept"}], None]],
     [[3, "WECHAT_FOLLOWUP_STATUS", "自定义", "CUSTOMER", True, [{"value": "kept"}], None]], True),
])
def test_deploy_checks_declared_wechat_dictionary_without_losing_existing_configuration(
    tmp_path, before_version, after_version, before, after, allowed
):
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8")
    marker = '  *"FIELD_SNAPSHOT_JSON"*) printf "[]\\n"; exit 0 ;;\n'
    assert marker in contents
    snapshot = (
        '  *"OPTION_SETS_SNAPSHOT_JSON"*) if [ -f "$FAKE_MIGRATED" ]; then '
        f'printf "%s\\n" {shlex.quote(json.dumps(after, ensure_ascii=False))}; else '
        f'printf "%s\\n" {shlex.quote(json.dumps(before, ensure_ascii=False))}; fi; exit 0 ;;\n'
        '  *"alembic upgrade head"*) touch "$FAKE_MIGRATED"; exit 0 ;;\n'
    )
    contents = contents.replace(marker, snapshot + marker)
    original = '  *"from option_sets"*) printf "41|NONE|63|13|220|1|0001\\n"; exit 0 ;;\n'
    assert original in contents
    replacement = (
        '  *"from option_sets"*) if [ -f "$FAKE_MIGRATED" ]; then '
        f'printf "41|NONE|{63 + len(after) - len(before)}|13|220|1|{after_version}\\n"; else '
        f'printf "41|NONE|63|13|220|1|{before_version}\\n"; fi; exit 0 ;;\n'
    )
    docker.write_text(contents.replace(original, replacement), encoding="utf-8")
    result = _run(script, fake_bin, extra_env={"FAKE_MIGRATED": str(tmp_path / "migrated")})
    assert (result.returncode == 0) is allowed, result.stdout + result.stderr


def test_deploy_0017_protects_party_status_and_audit_options():
    """只允许 0017 的只读状态文案、合作方合并状态及两个审计动作。"""
    from alembic.config import Config
    from scripts.release_form_field_impact import verify_option_sets

    config = Config(str(PROJECT_ROOT / "backend" / "alembic.ini"))
    active = {"value": "ACTIVE", "label": "正常", "extra": "保留"}
    disabled = {"value": "DISABLED", "label": "已拉黑"}
    merged = {"value": "MERGED", "label": "已合并"}
    audit = [{"value": "OTHER", "label": "已有动作"}]
    additions = [{"value": "COUNTERPARTY_MERGE", "label": "合并合作方"},
                 {"value": "CALIBRATION_CORRECT", "label": "更正校准余额"}]
    before = [
        [1, "CUSTOMER_STATUS", "客户状态", "CUSTOMER", False,
         [{**active, "label": "启用中"}, disabled, merged], None],
        [2, "COUNTERPARTY_STATUS", "合作方状态", "CUSTOMER", False,
         [{**active, "label": "进行中"}, disabled], None],
        [3, "AUDIT_ACTION", "审计动作", "SYSTEM", False, audit, None],
    ]
    after = [[*row[:5], [active, disabled, merged], None] for row in before[:2]]
    after.append([*before[2][:5], audit + additions, None])
    assert verify_option_sets("0016", "0017", before, after, config) == 0
    assert verify_option_sets("0017", "0017", after, after, config) == 0
    with pytest.raises(ValueError):
        verify_option_sets("0017", "0017", before, after, config)
    for changed in (
        after[1:],
        [[*after[0][:4], True, *after[0][5:]], *after[1:]],
        [[*after[0][:5], [{**active, "label": "改名"}, disabled, merged], None], *after[1:]],
        [after[0], before[1], after[2]],
        [*after[:2], [*after[2][:5], additions, None]],
        [*after[:2], [*after[2][:5], audit + additions[:1], None]],
    ):
        with pytest.raises(ValueError):
            verify_option_sets("0016", "0017", before, changed, config)


def test_deploy_rechecks_dictionary_after_service_start(tmp_path):
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8")
    marker = '  *"OPTION_SETS_SNAPSHOT_JSON"*) printf "[]\\n"; exit 0 ;;\n'
    assert marker in contents
    before = [[1, "CUSTOM", "原配置", "CUSTOMER", True, [], None]]
    changed = [[1, "CUSTOM", "被修改", "CUSTOMER", True, [], None]]
    replacement = (
        '  *"OPTION_SETS_SNAPSHOT_JSON"*) if [ -f "$FAKE_STARTED" ]; then '
        f'printf "%s\\n" {shlex.quote(json.dumps(changed, ensure_ascii=False))}; else '
        f'printf "%s\\n" {shlex.quote(json.dumps(before, ensure_ascii=False))}; fi; exit 0 ;;\n'
        '  "compose up -d") touch "$FAKE_STARTED"; exit 0 ;;\n'
    )
    original = '  *"from option_sets"*) printf "41|NONE|63|13|220|1|0001\\n"; exit 0 ;;\n'
    assert original in contents
    contents = contents.replace(original, '  *"from option_sets"*) printf "41|NONE|63|13|220|1|0014\\n"; exit 0 ;;\n')
    docker.write_text(contents.replace(marker, replacement), encoding="utf-8")
    result = _run(script, fake_bin, extra_env={"FAKE_STARTED": str(tmp_path / "started")})
    assert result.returncode != 0
    assert "已有字典发生未声明的变更" in result.stdout + result.stderr


def test_first_deployment_backs_up_empty_database_then_deploys(tmp_path):
    """首次发布：空库也必须先备份再迁移，且备份成功不阻断发布。"""
    script, fake_bin = _release_tree(tmp_path)

    result = _run(script, fake_bin)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "BACKUP_OK" in result.stdout, "迁移前应产出一次 pg_dump 备份"


def test_partial_schema_rebuilds_from_active_migration_chain(tmp_path):
    """只剩 Alembic 元表的半初始化库必须恢复到完整 0001 结构。"""
    script, fake_bin = _release_tree(tmp_path, partial_schema=True)

    result = _run(script, fake_bin)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "半初始化数据库" in result.stdout


@pytest.mark.parametrize("configured_dictionary_removed", [False, True])
def test_deploy_accepts_internal_archive_but_detects_lost_dictionary(tmp_path, configured_dictionary_removed):
    """历史渠道归档允许新增，用户配置词典减少仍须阻止发布。"""
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8")
    original = '  *"from option_sets"*) printf "41|NONE|63|13|220|1|0001\\n"; exit 0 ;;\n'
    assert original in contents
    after = "62" if configured_dictionary_removed else "63"
    replacement = (
        '  *"from option_sets"*) '
        'if [ -f "$FAKE_MIGRATED" ]; then '
        f'case "$args" in *"GAME_REFERENCE_ARCHIVE"*) count={after} ;; *) count=$(({after} + 1)) ;; esac; '
        'else count=63; fi; printf "41|NONE|%s|13|220|1|0001\\n" "$count"; exit 0 ;;\n'
        '  *"alembic upgrade head"*) touch "$FAKE_MIGRATED"; exit 0 ;;\n'
    )
    docker.write_text(contents.replace(original, replacement), encoding="utf-8")
    result = _run(script, fake_bin, extra_env={"FAKE_MIGRATED": str(tmp_path / "migrated")})
    if configured_dictionary_removed:
        assert result.returncode != 0
        assert "option_sets" in result.stdout + result.stderr
    else:
        assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize("other_loss", [False, True])
def test_deploy_excludes_only_retired_dictionary_codes_from_count(tmp_path, other_loss):
    """迁移 0011 可清理三套已停用字典，其他用户配置仍受数量校验。"""
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8")
    original = '  *"from option_sets"*) printf "41|NONE|63|13|220|1|0001\\n"; exit 0 ;;\n'
    assert original in contents
    after = 60 if other_loss else 61
    replacement = (
        '  *"from option_sets"*) '
        'if [ -f "$FAKE_MIGRATED" ]; then '
        f'count={after}; else case "$args" in '
        '*"STUDIO_EXPENSE_POOL"*"REFUND_RESPONSIBILITY"*"QUALITY_SEVERITY"*) count=61 ;; '
        '*) count=64 ;; esac; fi; '
        'printf "41|NONE|%s|13|220|1|0001\\n" "$count"; exit 0 ;;\n'
        '  *"alembic upgrade head"*) touch "$FAKE_MIGRATED"; exit 0 ;;\n'
    )
    docker.write_text(contents.replace(original, replacement), encoding="utf-8")
    result = _run(script, fake_bin, extra_env={"FAKE_MIGRATED": str(tmp_path / "migrated")})
    assert (result.returncode == 0) is (not other_loss), result.stdout + result.stderr


@pytest.mark.parametrize("pre_version,post_version,before,after,allowed", [
    ("0005", "0007", [[1,"HS","one"],[8,"ORDEREDIT","old"]], [[1,"HS","one"]], True),
    ("0005", "0007", [[1,"HS","one"],[8,"ORDEREDIT","old"]], [[2,"HS","new"]], False),
    ("0005", "0007", [[1,"HS","one"],[8,"ORDEREDIT","old"]], [[1,"HS","one"],[8,"ORDEREDIT","old"]], False),
    ("0007", "0007", [[1,"HS","one"]], [[1,"HS","one"]], True),
    ("0007", "0007", [[8,"ORDEREDIT","old"]], [], False),
    ("0005", "0005", [[8,"ORDEREDIT","old"]], [], False),
    ("0005", "0007", [["invalid","HS","one"]], [], False),
])
def test_deploy_preserves_field_identities_except_0006_cleanup(
    tmp_path, pre_version, post_version, before, after, allowed
):
    """仅跨越 0006 时容许四项旧表单字段删除；其他原有字段不能被新增字段掩盖。"""
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8")
    original = '  *"from option_sets"*) printf "41|NONE|63|13|220|1|0001\\n"; exit 0 ;;\n'
    assert original in contents
    replacement = (
        '  *"from option_sets"*) if [ -f "$FAKE_MIGRATED" ]; then '
        f'printf "41|NONE|63|13|218|1|{post_version}\\n"; else '
        f'printf "41|NONE|63|13|220|1|{pre_version}\\n"; fi; exit 0 ;;\n'
        '  *"alembic upgrade head"*) touch "$FAKE_MIGRATED"; exit 0 ;;\n'
    )
    snapshot = (
        '  *"FIELD_SNAPSHOT_JSON"*) if [ -f "$FAKE_MIGRATED" ]; then '
        f'printf "%s\\n" {shlex.quote(json.dumps(after))}; else '
        f'printf "%s\\n" {shlex.quote(json.dumps(before))}; fi; exit 0 ;;\n'
    )
    contents = contents.replace('  *"FIELD_SNAPSHOT_JSON"*) printf "[]\\n"; exit 0 ;;\n', snapshot)
    docker.write_text(contents.replace(original, replacement), encoding="utf-8")
    result = _run(script, fake_bin, extra_env={"FAKE_MIGRATED": str(tmp_path / "migrated")})
    assert (result.returncode == 0) is allowed, result.stdout + result.stderr


@pytest.mark.parametrize("post_rows,allowed", [
    ([[1, "HS", "one"], [2, "HS", "new"]], True),
    ([[2, "HS", "new"]], False),
    ([[1, "HS", "changed"]], False),
])
def test_deploy_checks_fields_again_after_start(tmp_path, post_rows, allowed):
    """服务启动后允许新增字段，迁移后已有字段不得丢失或替换。"""
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    original = '  *"FIELD_SNAPSHOT_JSON"*) printf "[]\\n"; exit 0 ;;\n'
    before = [[1, "HS", "one"]]
    replacement = (
        '  *"FIELD_SNAPSHOT_JSON"*) if [ -f "$FAKE_STARTED" ]; then '
        f'printf "%s\\n" {shlex.quote(json.dumps(post_rows))}; else '
        f'printf "%s\\n" {shlex.quote(json.dumps(before))}; fi; exit 0 ;;\n'
        '  "compose up -d") touch "$FAKE_STARTED"; exit 0 ;;\n'
    )
    contents = docker.read_text(encoding="utf-8")
    assert original in contents
    docker.write_text(contents.replace(original, replacement), encoding="utf-8")
    result = _run(script, fake_bin, extra_env={"FAKE_STARTED": str(tmp_path / "started")})
    assert (result.returncode == 0) is allowed, result.stdout + result.stderr


def test_failed_migration_does_not_restart_old_backend(tmp_path):
    """迁移结果未确认时不得自动启动可能不兼容的旧后端。"""
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8").replace(
        'case "$args" in\n', 'case "$args" in\n  *"alembic upgrade head"*) exit 73 ;;\n', 1,
    )
    docker.write_text(contents, encoding="utf-8")
    arguments = tmp_path / "docker-arguments"
    result = _run(script, fake_bin, extra_env={"FAKE_DOCKER_ARGUMENTS": str(arguments)})
    calls = arguments.read_text(encoding="utf-8").splitlines()
    assert result.returncode != 0
    assert "stop" in calls and "start" not in calls


def test_deploy_exits_nonzero_when_post_start_health_check_fails(tmp_path):
    """服务健康检查失败必须阻止脚本报告发布成功。"""
    script, fake_bin = _release_tree(tmp_path, curl_exit=1)

    result = _run(script, fake_bin)

    assert result.returncode != 0


def test_empty_database_deployment_can_create_first_administrator(tmp_path):
    """空库创建第一个管理员后，发布不能错误地判定用户数不变量失败。"""
    script, fake_bin = _release_tree(tmp_path, admin_password="admin123456", empty_users=True)
    marker = tmp_path / "admin-created"

    result = _run(script, fake_bin, extra_env={"FAKE_ADMIN_FILE": str(marker)})

    assert result.returncode == 0, result.stdout + result.stderr
    assert marker.is_file()


def test_admin_password_is_not_exposed_in_docker_command_arguments(tmp_path):
    """创建管理员时密码随环境传入，不暴露在 Docker 命令参数中。"""
    password = "test-initial-password"
    script, fake_bin = _release_tree(tmp_path, admin_password=password, empty_users=True)
    marker = tmp_path / "admin-created"
    arguments = tmp_path / "docker-arguments"

    result = _run(script, fake_bin, extra_env={"FAKE_ADMIN_FILE": str(marker), "FAKE_DOCKER_ARGUMENTS": str(arguments)})

    assert result.returncode == 0, result.stdout + result.stderr
    assert marker.is_file()
    assert password not in arguments.read_text(encoding="utf-8")


@pytest.mark.parametrize("rollback", [False, True])
def test_deploy_accepts_current_schema_without_legacy_policy_table(tmp_path, rollback):
    """当前 0001 不含旧策略表，部署不应查询不存在的表而失败。"""
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8")
    contents = contents.replace(
        'case "$args" in\n',
        'case "$args" in\n  *"from policy_definitions"*) echo "relation does not exist" >&2; exit 1 ;;\n',
        1,
    )
    docker.write_text(contents, encoding="utf-8")

    arguments = tmp_path / "docker-arguments"
    result = _run(script, fake_bin, extra_env={
        "FAKE_DOCKER_ARGUMENTS": str(arguments), "ERP_ROLLBACK": str(int(rollback)),
    })

    assert result.returncode == 0, result.stdout + result.stderr
    calls = arguments.read_text(encoding="utf-8").splitlines()
    provision = "scripts.ensure_idempotency_records"
    if rollback:
        assert provision not in calls
    else:
        backup = next(index for index, value in enumerate(calls) if value.startswith("pg_dump "))
        assert backup < calls.index(provision) < calls.index("up", backup)


def test_deploy_reads_project_version_when_not_overridden(tmp_path):
    """部署包的 VERSION 决定镜像使用的项目版本。"""
    script, fake_bin = _release_tree(tmp_path)
    (tmp_path / "VERSION").write_text("2.3.4\n", encoding="utf-8")

    result = _run(script, fake_bin)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "发布版本 V2.3.4" in result.stdout


def test_offline_deploy_refuses_missing_rate_limit_image(tmp_path):
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    source = docker.read_text(encoding="utf-8")
    source = source.replace('case "$args" in\n', 'case "$args" in\n  *"image inspect redis:7.4-alpine"*) exit 1 ;;\n  *"image inspect"*"--format"*) printf "amd64\\n"; exit 0 ;;\n', 1)
    docker.write_text(source, encoding="utf-8")
    result = _run(script, fake_bin, extra_env={"ERP_SKIP_BUILD": "1", "APP_VERSION": "1.0.1"})
    assert result.returncode != 0
    assert "redis:7.4-alpine" in result.stdout + result.stderr
