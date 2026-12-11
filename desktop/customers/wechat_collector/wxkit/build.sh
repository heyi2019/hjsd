#!/bin/sh
# 从指定的 wxkit 源码提交生成公司适配版；不修改传入的源码目录。
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SOURCE=${1:?请提供 wxkit Git 源码目录}
OUTPUT=${2:?请提供 wxkit 输出文件路径}
EXPECTED=ec760f98637835348804d7e13097c86dd74d2718
[ "$(git -C "$SOURCE" rev-parse HEAD)" = "$EXPECTED" ] || { echo 'wxkit 源码版本不匹配' >&2; exit 1; }
TEMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/heijin-wxkit-build.XXXXXXXX")
trap 'rm -rf "$TEMP_DIR"' EXIT HUP INT TERM
git -C "$SOURCE" archive "$EXPECTED" | tar -x -C "$TEMP_DIR"
git -C "$TEMP_DIR" apply --check "$HERE/stable-snapshot.patch"
git -C "$TEMP_DIR" apply "$HERE/stable-snapshot.patch"
git -C "$TEMP_DIR" apply --check "$HERE/official-account.patch"
git -C "$TEMP_DIR" apply "$HERE/official-account.patch"
(cd "$TEMP_DIR" && "${CARGO:-cargo}" test --locked && "${CARGO:-cargo}" build --release --locked)
mkdir -p "$(dirname "$OUTPUT")"
install -m 0755 "${CARGO_TARGET_DIR:-$TEMP_DIR/target}/release/wxkit" "$OUTPUT"
