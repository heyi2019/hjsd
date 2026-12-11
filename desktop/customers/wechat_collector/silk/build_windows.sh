#!/bin/sh
# 在 MSYS2 MinGW x64 环境中从固定版本源码构建 SILK 解码器。
set -eu
SOURCE=${1:?请提供 silk-v3-decoder 源码目录}
OUTPUT=${2:?请提供输出文件路径，文件名为 decoder.exe}
REVISION=507be6bca8ce1fb977a061481f1d79e8c610e309
case "$(uname -s)" in MINGW64*|MSYS*) ;; *) echo '请在 Windows MSYS2 MinGW x64 环境运行' >&2; exit 1 ;; esac
case "$(gcc -dumpmachine)" in x86_64*-mingw*) ;; *) echo '需要 Windows x64 MinGW 编译器' >&2; exit 1 ;; esac
[ "$(basename "$OUTPUT")" = decoder.exe ] || { echo '输出文件名必须为 decoder.exe' >&2; exit 1; }
[ ! -e "$OUTPUT" ] || { echo '输出文件已存在，请选择新的路径' >&2; exit 1; }
[ "$(git -C "$SOURCE" rev-parse HEAD)" = "$REVISION" ] || { echo 'SILK 源码版本不匹配' >&2; exit 1; }
case "$OUTPUT" in /*) ;; *) OUTPUT="$(pwd)/$OUTPUT" ;; esac
WORK=$(mktemp -d "${TMPDIR:-/tmp}/heijin-silk-build.XXXXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
git -C "$SOURCE" archive --format=tar --output="$WORK/source.tar" "$REVISION"
tar -xf "$WORK/source.tar" -C "$WORK"
make -C "$WORK/silk" lib decoder.exe EXESUFFIX=.exe 'CFLAGS=-O2 -Iinterface -Isrc -Itest' 'LINK.o.cmdline=$(LINK.o) $^ $(LDLIBS) -o $@'
[ -s "$WORK/silk/decoder.exe" ] || { echo '未生成 decoder.exe' >&2; exit 1; }
mkdir -p "$(dirname "$OUTPUT")"
cp -n "$WORK/silk/decoder.exe" "$OUTPUT"
echo "SILK 解码器构建完成：$OUTPUT"
