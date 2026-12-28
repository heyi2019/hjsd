#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
export PYTHONPATH="$PWD/backend"
export PYTHONDONTWRITEBYTECODE=1
PY="$PWD/../../../backend/.venv/bin/python3"
if ! [ -x "$PY" ] || ! "$PY" -c 'import playwright, websockets.asyncio.client' 2>/dev/null; then
  VENV="$HOME/Library/Application Support/宜游轩/微博助手/venv"
  PY="$VENV/bin/python3"
  if ! [ -x "$PY" ]; then
    python3 -m venv "$VENV"
  fi
  "$PY" -m pip install --disable-pip-version-check -q -r requirements.txt
fi
if ! "$PY" -c 'from pathlib import Path
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    raise SystemExit(not Path(p.chromium.executable_path).is_file())'; then
  "$PY" -m playwright install --no-shell chromium
fi
exec "$PY" desktop/workbench/weibo_publisher/local_assistant.py "$@"
