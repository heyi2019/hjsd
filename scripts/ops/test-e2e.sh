#!/usr/bin/env bash
set -euo pipefail
# Only the local npm shortcut defaults to core. Regression and shard callers pass through.
if [[ ${1:-} == --daily-default ]]; then
  shift
  if [[ -z ${CI:-} && ( $# == 0 || ( $# == 1 && ${1:-} == --list ) ) ]]; then
    set -- --grep @core "$@"
  fi
fi
ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
if [[ ${NO_COLOR+x} ]]; then
  unset NO_COLOR
  export FORCE_COLOR=0
  export ERP_E2E_NO_COLOR=1
fi
if [[ -x /Users/aries/Applications/Python_3.13/bin/python3 && "${CI:-}" != "true" ]]; then
  python3 "$ROOT_DIR/backend/scripts/setup_test_environment.py" --check
  PY=/Users/aries/Applications/Python_3.13/bin/python3
  export PYTHONPATH="$ROOT_DIR/dependencies/python313-runtime:$ROOT_DIR/backend${PYTHONPATH:+:$PYTHONPATH}"
  export ERP_E2E_PYTHON="$PY"
else
  PY=python3
  export PYTHONPATH="$ROOT_DIR/backend${PYTHONPATH:+:$PYTHONPATH}"
  export ERP_E2E_PYTHON="$PY"
fi
# 每个分片单独分配助手端口，供 Vite 和 Mac GUI 测试子进程共用。
VITE_E2E_WECHAT_PORT=$("$PY" - <<'PYTHON'
import os
import socket

excluded = {28761, int(os.getenv("ERP_E2E_FRONTEND_PORT", "5181")), int(os.getenv("ERP_E2E_BACKEND_PORT", "8124"))}
while True:
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        port = server.getsockname()[1]
        if port not in excluded:
            print(port)
            break
PYTHON
)
export VITE_E2E_WECHAT_PORT
cd "$ROOT_DIR/frontend"
exec "$PY" "$ROOT_DIR/backend/scripts/ephemeral_test_db.py" e2e -- npx playwright test "$@"
