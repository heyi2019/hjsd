"""识别建单凭证的视频容器，不信任客户端提供的扩展名或 MIME。"""
from __future__ import annotations

from app.core.errors import Validation


def _movie_boxes(data: bytes) -> bool:
    offset = 0
    movie = media = False
    while offset + 8 <= len(data):
        size = int.from_bytes(data[offset:offset + 4], "big")
        kind = data[offset + 4:offset + 8]
        header = 8
        if size == 1:
            size = int.from_bytes(data[offset + 8:offset + 16], "big")
            header = 16
        elif not size:
            size = len(data) - offset
        end = offset + size
        if size < header or end > len(data):
            return False
        if kind == b"moov":
            movie = data.find(b"vide", offset + header, end) >= 0
        if kind == b"mdat" and size > header:
            media = True
        offset = end
    return movie and media and offset == len(data)


def proof_video_type(data: bytes) -> tuple[str, str] | None:
    if data.startswith(b"\x1a\x45\xdf\xa3"):
        if (b"webm" not in data[:256] or b"\x18\x53\x80\x67" not in data[:512]
                or not any(codec in data for codec in (b"V_VP8", b"V_VP9", b"V_AV1"))
                or b"\x1f\x43\xb6\x75" not in data):
            raise Validation("请选择有效的 WebM 视频")
        result = ("video/webm", "webm")
    elif data[4:8] == b"ftyp":
        if not _movie_boxes(data):
            raise Validation("请选择含视频轨的 MP4 或 MOV 文件")
        result = ("video/quicktime", "mov") if data[8:12] == b"qt  " else ("video/mp4", "mp4")
    else:
        return None
    if len(data) > 14 * 1024 * 1024:
        raise Validation("业务凭证视频不能超过 14 MB")
    return result
