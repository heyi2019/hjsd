"""打包前检查本地组件是否声明为 Windows x64 可执行文件。"""
from pathlib import Path
import struct
import sys


def is_x64_executable(path):
    try:
        with Path(path).open('rb') as stream:
            header = stream.read(64)
            if len(header) < 64 or header[:2] != b'MZ': return False
            offset = struct.unpack_from('<I', header, 0x3c)[0]
            if offset < 64 or offset > 16 * 1024 * 1024: return False
            stream.seek(offset)
            pe = stream.read(26)
            if len(pe) < 26 or pe[:4] != b'PE\0\0': return False
            machine = struct.unpack_from('<H', pe, 4)[0]
            optional_size, flags, magic = struct.unpack_from('<HHH', pe, 20)
            if machine != 0x8664 or optional_size < 2 or magic != 0x20b or not flags & 0x0002 or flags & 0x2000: return False
            return len(stream.read(optional_size - 2)) == optional_size - 2
    except OSError:
        return False


def main(paths):
    invalid = [path for path in paths if not is_x64_executable(path)]
    if len(paths) != 2 or invalid:
        raise SystemExit('微信读取组件或语音解码器的文件头不是 Windows x64 可执行文件')
    print('Windows 组件架构已核对')


if __name__ == '__main__':
    main(sys.argv[1:])
