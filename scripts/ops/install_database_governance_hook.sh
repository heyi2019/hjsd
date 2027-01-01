#!/bin/sh
# 仅在当前仓库安装静态检查，不改变 hooksPath 或提交后预热。
set -eu
if git config --get core.hooksPath >/dev/null; then
    echo '已自定义 hooksPath，请在现有 pre-commit 中调用 python3 scripts/ops/database_governance.py --staged' >&2
    exit 1
fi
target=$(git rev-parse --git-path hooks/pre-commit)
mkdir -p "$(dirname "$target")"
temp=$(mktemp "$(dirname "$target")/governance.XXXXXX")
trap 'rm -f "$temp"' EXIT
cat >"$temp" <<'HOOK'
#!/bin/sh
set -eu
tool=scripts/ops/database_governance.py
if [ -f "$tool" ]; then
    exec python3 "$tool" --staged
fi
if git ls-files --error-unmatch -- "$tool" >/dev/null 2>&1; then
    echo '数据库治理脚本在工作区缺失' >&2
    exit 1
fi
HOOK
chmod 755 "$temp"
if [ -L "$target" ] || [ -e "$target" ]; then
    if [ ! -L "$target" ] && cmp -s "$temp" "$target" && [ -x "$target" ]; then exit 0; fi
    echo "已有其他提交钩子，未覆盖 $target" >&2
    exit 1
fi
ln "$temp" "$target"
