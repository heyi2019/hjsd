#!/bin/zsh
set -eu
cd "${0:A:h}"
exec .venv/bin/python3 erp_session.py "$@"
