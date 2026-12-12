from __future__ import annotations

import os
import shlex
import shutil
import stat
import subprocess
import sys
from pathlib import Path

import _repo

PROJECT_ROOT = _repo.REPO_ROOT
SOURCE_SCRIPT = PROJECT_ROOT / "deploy" / "scripts" / "deploy.sh"


def _release_tree(
    tmp_path: Path,
    *,
    curl_exit: int = 0,
    dump_exit: int = 0,
    admin_password: str | None = None,
    partial_schema: bool = False,
    empty_users: bool = False,
) -> tuple[Path, Path]:
    """创建隔离发布目录；仅替换 Docker 与 curl 这两个外部边界。"""
    deploy_dir = tmp_path / "deploy"
    script_dir = deploy_dir / "scripts"
    script_dir.mkdir(parents=True)
    script = script_dir / "deploy.sh"
    # deploy.sh 迁移前会调用同目录的 backup_daily.sh，整目录拷入才接近真实部署树。
    for source in SOURCE_SCRIPT.parent.glob("*.sh"):
        target = script_dir / source.name
        shutil.copy2(source, target)
    script.chmod(script.stat().st_mode | stat.S_IXUSR)
    env_text = "APP_ENV=production\n"
    if admin_password is not None:
        env_text += f"ADMIN_PASSWORD={admin_password}\n"
    (deploy_dir / ".env").write_text(env_text, encoding="utf-8")

    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    docker = fake_bin / "docker"
    schema_probe = "2|alembic_version|NONE|NONE" if partial_schema else "41|alembic_version|users|policy_definitions"
    docker.write_text(
        "#!/usr/bin/env bash\n"
        "set -uo pipefail\n"
        'if [ -n "${FAKE_DOCKER_ARGUMENTS:-}" ]; then printf "%s\\n" "$@" >> "$FAKE_DOCKER_ARGUMENTS"; fi\n'
        'args="$*"\n'
        'case "$args" in\n'
        '  *"ps --status running --services"*) printf "db\\nbackend\\n"; exit 0 ;;\n'
        '  *"ps -q"*) printf "fakecid0123456789\\n"; exit 0 ;;\n'
        f'  *"public.users"*) printf "{schema_probe}\\n"; exit 0 ;;\n'
        '  *"to_regclass"*"public.policy_definitions"*) printf "NONE\\n"; exit 0 ;;\n'
        '  *"FIELD_SNAPSHOT_JSON"*) printf "[]\\n"; exit 0 ;;\n'
        '  *"INCOME_SNAPSHOT_JSON"*) printf "[]\\n"; exit 0 ;;\n'
        '  *"OPTION_SETS_SNAPSHOT_JSON"*) printf "[]\\n"; exit 0 ;;\n'
        f'  *"scripts/release_form_field_impact.py --option-sets"*) cd {shlex.quote(str(PROJECT_ROOT / "backend"))}; exec {shlex.quote(sys.executable)} scripts/release_form_field_impact.py --option-sets ;;\n'
        f'  *"scripts/release_form_field_impact.py --income-options"*) cd {shlex.quote(str(PROJECT_ROOT / "backend"))}; exec {shlex.quote(sys.executable)} scripts/release_form_field_impact.py --income-options ;;\n'
        f'  *"scripts/release_form_field_impact.py"*) cd {shlex.quote(str(PROJECT_ROOT / "backend"))}; exec {shlex.quote(sys.executable)} scripts/release_form_field_impact.py ;;\n'
        # schema_probe 需要 4 列；db_snapshot 单独查询旧策略表后读取 7 列状态。
        + (
            '  *"from option_sets"*) if [ -f "$FAKE_ADMIN_FILE" ]; then '
            'printf "41|NONE|63|13|220|1|0001\\n"; else '
            'printf "41|NONE|63|13|220|0|0001\\n"; fi; exit 0 ;;\n'
            '  *"create_admin.py"*) touch "$FAKE_ADMIN_FILE"; exit 0 ;;\n'
            if empty_users else
            '  *"from option_sets"*) printf "41|NONE|63|13|220|1|0001\\n"; exit 0 ;;\n'
        )
        +
        '  *"create_admin.py"*) if [ -n "${FAKE_ADMIN_FILE:-}" ]; then touch "$FAKE_ADMIN_FILE"; fi; exit 0 ;;\n'
        "  *SALEREC*) printf '28|28|21\\n'; exit 0 ;;\n"
        "  *psql*)\n"
        "    printf '1\\n'\n"
        "    exit 0 ;;\n"
        "  *pg_dump*)\n"
        f"    [[ {dump_exit} -ne 0 ]] && exit {dump_exit}\n"
        "    printf 'PGDMP fake pg_dump archive body\\n'\n"
        "    exit 0 ;;\n"
        '  *"pg_restore --list"*) printf "1; 0 0 TABLE public orders erp_app\\n2; 0 0 TABLE DATA public orders erp_app\\n"; exit 0 ;;\n'
        "esac\n"
        "exit 0\n",
        encoding="utf-8",
    )
    curl = fake_bin / "curl"
    curl.write_text(f"#!/usr/bin/env bash\nexit {curl_exit}\n", encoding="utf-8")
    # deploy.sh 的后端健康检查是 `for attempt in {1..30}; do curl ...; sleep 2; done`：
    # 失败路径要真等满 60 秒，单个用例就占全量 184.8s 的 33%（实测 61.42s）。
    # 契约测的是退出码与输出文案，不测真实等待时长，故把 sleep 短路。
    # 仍放在 fake_bin 而不是改 deploy.sh：生产脚本必须保留真实的等待语义。
    sleep = fake_bin / "sleep"
    sleep.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    docker.chmod(0o755)
    curl.chmod(0o755)
    sleep.chmod(0o755)
    return script, fake_bin

def _run(
    script: Path, fake_bin: Path, *, extra_env: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    env = {
        **os.environ,
        **(extra_env or {}),
        "PATH": f"{fake_bin}{os.pathsep}{os.environ['PATH']}",
    }
    return subprocess.run(
        [str(script)], encoding="utf-8", errors="replace", capture_output=True, env=env, check=False
    )

def _reset_tree(tmp_path, *, dump_exit=0, admin_password="test-admin-secret"):
    """模拟云端 Docker 边界，真实执行备份及数据库重建脚本。"""
    deploy_script, fake_bin = _release_tree(tmp_path, dump_exit=dump_exit, admin_password=admin_password)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8")
    contents = contents.replace(
        'case "$args" in\n',
        'case "$args" in\n'
        '  *"down -v"*) rm -f "$FAKE_ATTACHMENT"; exit 0 ;;\n'
        '  *"dropdb"*) '
        'find "$FAKE_BACKUP_ROOT" -name "*.dump" | grep -q . || exit 41; '
        'rm -f "$FAKE_BUSINESS_DATA"; exit 0 ;;\n',
        1,
    )
    docker.write_text(contents, encoding="utf-8")
    business_data = tmp_path / "business-data"
    attachment = tmp_path / "attachment"
    business_data.write_text("old order", encoding="utf-8")
    attachment.write_text("keep attachment", encoding="utf-8")
    env = {
        **os.environ,
        "PATH": f"{fake_bin}{os.pathsep}{os.environ['PATH']}",
        "APP_VERSION": "1.0.0",
        "RESET_DATABASE": "true",
        "FAKE_BACKUP_ROOT": str(tmp_path / "backups"),
        "FAKE_BUSINESS_DATA": str(business_data),
        "FAKE_ATTACHMENT": str(attachment),
    }
    env.pop("ADMIN_PASSWORD", None)
    return deploy_script.parent / "reset_database.sh", env, business_data, attachment
