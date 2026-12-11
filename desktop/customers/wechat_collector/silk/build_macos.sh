#!/bin/sh
# 从固定版本的 SILK 源码构建解码器，不修改调用者的检出目录。
set -eu
SOURCE=${1:?请提供 silk-v3-decoder 源码目录}
OUTPUT=${2:?请提供输出文件路径，文件名为 decoder}
REVISION=507be6bca8ce1fb977a061481f1d79e8c610e309
[ "$(git -C "$SOURCE" rev-parse HEAD)" = "$REVISION" ] || { echo 'SILK 源码版本不匹配' >&2; exit 1; }
[ "$(basename "$OUTPUT")" = decoder ] || { echo '输出文件名必须为 decoder' >&2; exit 1; }
case "$OUTPUT" in /*) ;; *) OUTPUT="$(pwd)/$OUTPUT" ;; esac
WORK=$(mktemp -d "${TMPDIR:-/tmp}/heijin-silk-build.XXXXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
git -C "$SOURCE" archive "$REVISION" | tar -x -C "$WORK"
make -C "$WORK/silk" all
mkdir -p "$(dirname "$OUTPUT")"
install -m 0755 "$WORK/silk/decoder" "$OUTPUT"
echo "SILK 解码器构建完成：$OUTPUT"
