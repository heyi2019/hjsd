"""构建前拒绝缺失或版本不符的媒体运行依赖。"""
from importlib import metadata

REQUIRED = {'PyInstaller': '6.16.0', 'cryptography': '43.0.1', 'Pillow': '11.3.0', 'av': '19.0.2'}


def validate_versions(version_of):
    invalid = []
    for name, expected in REQUIRED.items():
        try:
            actual = version_of(name)
        except metadata.PackageNotFoundError:
            actual = None
        if actual != expected:
            invalid.append(name)
    return invalid


def main():
    invalid = validate_versions(metadata.version)
    if invalid:
        raise SystemExit('构建依赖缺失或版本不符：' + '、'.join(invalid))
    print('采集助手构建依赖版本已核对')


if __name__ == '__main__':
    main()
