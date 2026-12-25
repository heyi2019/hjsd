#!/bin/sh
# 提交前快检：运行 unit 回归分组（静态契约守卫为主）提前发现「实现已改、测试期望未同步」漂移。
# 与发布门禁同源（直接读 run_regression.GROUPS["unit"]），新增守卫无需维护第二份清单。
# 2026-12-26 1.7.17 发布门禁暴露 32 项失败，其中 24 项属于本组静态契约，可在开发阶段秒级拦下。
set -eu
ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
FILES=$(PYTHONPATH="$ROOT_DIR/backend" /Users/aries/Applications/Python_3.13/bin/python3 -c 'import run_regression; print(" ".join(run_regression.GROUPS["unit"]))')
# shellcheck disable=SC2086
exec bash "$ROOT_DIR/scripts/ops/test-local.sh" -q $FILES "$@"
