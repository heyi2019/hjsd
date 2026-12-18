#!/bin/sh
# 在 Mac 上构建；传入已核验的对应架构 wxkit 文件路径。
set -eu
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/../../.." && pwd)
# 默认使用项目内 .venv（含精确版本构建依赖），未创建时才回退到系统 python3。
# 显式设置 PYTHON 环境变量可覆盖，便于 CI 或自定义环境。
if [ -z "${PYTHON:-}" ] && [ -x "$SCRIPT_DIR/.venv/bin/python" ]; then
    PYTHON="$SCRIPT_DIR/.venv/bin/python"
fi
DIST_DIR=${WECHAT_COLLECTOR_DIST_DIR:-"$ROOT_DIR/outputs/wechat_collector/macos"}
WXKIT_BINARY=${1:?请提供 wxkit 可执行文件路径}
DECODER_BINARY=${2:?请提供 SILK 解码器路径}
WXKIT_BINARY=$(cd "$(dirname "$WXKIT_BINARY")" && pwd)/$(basename "$WXKIT_BINARY")
DECODER_BINARY=$(cd "$(dirname "$DECODER_BINARY")" && pwd)/$(basename "$DECODER_BINARY")
[ -f "$DECODER_BINARY" ] && [ "$(basename "$DECODER_BINARY")" = decoder ] || { echo '找不到 decoder' >&2; exit 1; }
[ -f "$WXKIT_BINARY" ] || { echo '找不到 wxkit' >&2; exit 1; }
[ "$(basename "$WXKIT_BINARY")" = wxkit ] || { echo 'wxkit 文件名必须为 wxkit' >&2; exit 1; }
"${PYTHON:-python3}" "$SCRIPT_DIR/distribution/check_build_dependencies.py"
OCR_DIR=$(mktemp -d "${TMPDIR:-/tmp}/wechat-title.XXXXXXXX")
trap 'rm -rf "$OCR_DIR"' EXIT HUP INT TERM
swiftc -O -parse-as-library -target "$(uname -m)-apple-macosx14.0" "$SCRIPT_DIR/wechat_title.swift" -o "$OCR_DIR/wechat-title"
nm -u "$OCR_DIR/wechat-title" > "$OCR_DIR/imports.txt"
if grep -Eq '_CGRequestScreenCaptureAccess|SCContentSharingPicker' "$OCR_DIR/imports.txt"; then
    echo '标题识别程序不得申请录屏权限或打开共享选择器' >&2
    exit 1
fi
"${PYTHON:-python3}" -m PyInstaller --noconfirm --clean --windowed --argv-emulation --name '宜游轩微信采集助手' --paths "$ROOT_DIR" --add-binary "$OCR_DIR/wechat-title:." --add-binary "$WXKIT_BINARY:." --add-binary "$DECODER_BINARY:." --add-data "$SCRIPT_DIR/SILK_SDK_LICENSE.txt:." --add-data "$SCRIPT_DIR/SILK_DECODER_LICENSE.txt:." --add-data "$SCRIPT_DIR/WXKIT_LICENSE.txt:." --add-data "$SCRIPT_DIR/licenses:licenses" --add-data "$SCRIPT_DIR/员工使用说明.md:." --distpath "$DIST_DIR" --workpath "${TMPDIR:-/tmp}/heijin-wechat-build" --specpath "${TMPDIR:-/tmp}" "$SCRIPT_DIR/app.py"
PYTHONPATH="$ROOT_DIR${PYTHONPATH:+:$PYTHONPATH}" "${PYTHON:-python3}" -m desktop.customers.wechat_collector.auth.macos_protocol "$DIST_DIR/宜游轩微信采集助手.app/Contents/Info.plist"
codesign --force --deep --sign - "$DIST_DIR/宜游轩微信采集助手.app"
install -m 0644 "$SCRIPT_DIR/员工使用说明.md" "$DIST_DIR/员工使用说明.md"
# 使用 ditto 保留应用包内的符号链接，方便交付本机测试。
STAGING_DIR=$(mktemp -d "${TMPDIR:-/tmp}/heijin-wechat-delivery.XXXXXXXX")
trap 'rm -rf "$STAGING_DIR" "$OCR_DIR"' EXIT HUP INT TERM
PACKAGE_NAME='宜游轩微信采集助手-Mac测试包'
mkdir "$STAGING_DIR/$PACKAGE_NAME"
ditto "$DIST_DIR/宜游轩微信采集助手.app" "$STAGING_DIR/$PACKAGE_NAME/宜游轩微信采集助手.app"
install -m 0644 "$SCRIPT_DIR/员工使用说明.md" "$STAGING_DIR/$PACKAGE_NAME/员工使用说明.md"
"${PYTHON:-python3}" -c 'import runpy, sys; print(runpy.run_path(sys.argv[1])["COLLECTOR_VERSION"])' "$SCRIPT_DIR/version.py" > "$STAGING_DIR/$PACKAGE_NAME/版本号.txt"
ditto -c -k --sequesterRsrc --keepParent "$STAGING_DIR/$PACKAGE_NAME" "$DIST_DIR/$PACKAGE_NAME.zip"
(cd "$DIST_DIR" && shasum -a 256 "$PACKAGE_NAME.zip" > "$PACKAGE_NAME.sha256")
# 自动更新下载包：固定文件名，解压后为“宜游轩微信采集助手-Mac测试包/宜游轩微信采集助手.app”
# 供 update_install.py::MAC_SWAP 定位新版并替换固定安装路径上的老包。
tar -cJf "$DIST_DIR/yiyouxuan-wechat-collector-macos-arm64.tar.xz" -C "$STAGING_DIR" "$PACKAGE_NAME"
(cd "$DIST_DIR" && shasum -a 256 yiyouxuan-wechat-collector-macos-arm64.tar.xz > yiyouxuan-wechat-collector-macos-arm64.tar.xz.sha256)
