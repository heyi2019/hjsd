"""只保留像素，统一为透明留边的正方形 PNG，供页面和桌面图标共用。"""
from base64 import b64decode
from io import BytesIO
from struct import error as StructError

from PIL import Image, ImageOps

from app.core.errors import Validation

_FORMATS = ("PNG", "JPEG", "WEBP")
_MAX_BYTES = 5 * 1024 * 1024
_SIZE = 512


def render_logo(encoded: str) -> bytes:
    if not encoded or len(encoded) > ((_MAX_BYTES + 2) // 3) * 4:
        raise Validation("Logo 不能为空，最大 5 MB")
    try:
        data = b64decode(encoded, validate=True)
        if len(data) > _MAX_BYTES:
            raise Validation("Logo 最大 5 MB")
        with Image.open(BytesIO(data), formats=_FORMATS) as source:
            if getattr(source, "is_animated", False):
                raise Validation("Logo 仅支持静态图片")
            if max(source.size) > 16384 or source.width * source.height > 40_000_000:
                raise Validation("Logo 边长不能超过 16384，像素总数不能超过 4000 万")
            source.verify()
        with Image.open(BytesIO(data), formats=_FORMATS) as source:
            ImageOps.exif_transpose(source, in_place=True)
            # 极窄长图的短边也至少保留 1 像素。
            size = tuple(max(1, round(length * _SIZE / max(source.size))) for length in source.size)
            resized = source.convert("RGBA").resize(size, Image.Resampling.LANCZOS)
            canvas = Image.new("RGBA", (_SIZE, _SIZE))
            canvas.paste(resized, ((_SIZE - resized.width) // 2, (_SIZE - resized.height) // 2))
            output = BytesIO()
            canvas.save(output, "PNG")
            return output.getvalue()
    except (Image.DecompressionBombError, EOFError, OSError, SyntaxError, ValueError, OverflowError, StructError) as exc:
        raise Validation("请选择有效的 JPG、PNG 或 WebP 图片") from exc
