"""仅在生产宿主机独立目录首次执行，数据库授权与字段目录同源。"""
import json
import os
from pathlib import Path
import re
import secrets
import subprocess

root = Path(__file__).resolve().parent
catalog = json.loads((root / "fields.json").read_text())
os.umask(0o077)
private = root / "private"
private.mkdir(exist_ok=True)
password = secrets.token_urlsafe(36)
statements = [
    "BEGIN;",
    "SET LOCAL lock_timeout = '2s';",
    "CREATE ROLE erp_mcp_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT "
    "NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 12;",
    "ALTER ROLE erp_mcp_reader SET default_transaction_read_only = on;",
    "ALTER ROLE erp_mcp_reader SET statement_timeout = '3500ms';",
    "GRANT CONNECT ON DATABASE heijin_erp TO erp_mcp_reader;",
    "GRANT USAGE ON SCHEMA public TO erp_mcp_reader;",
]
for table, names in catalog.items():
    fields = names.split()
    if not all(re.fullmatch("[a-z_]+", name) for name in [table, *fields]):
        raise ValueError(table)
    columns = ",".join(f'"{field}"' for field in fields)
    statements.append(f'GRANT SELECT ({columns}) ON public."{table}" TO erp_mcp_reader;')
# psql 在客户端处理密码，避免向日志写入明文。
statements.extend([r"\password erp_mcp_reader", password, password, "COMMIT;"])
with (private / "password").open("x") as handle:
    handle.write(password)
os.chown(private / "password", 65532, 65532)
os.chown(private, 0, 65532)
os.chmod(private, 0o750)
subprocess.run(["docker", "compose", "exec", "-T", "db", "sh", "-c",
                'exec psql -Xq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d heijin_erp'],
               input="\n".join(statements) + "\n", text=True, check=True, cwd="/opt/heijin/deploy")
