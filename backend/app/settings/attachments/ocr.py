"""凭证图片本地 OCR：Tesseract(chi_sim+eng) 识别金额，图片不出内网。

仅供录入时辅助回填金额，识别结果一律由用户确认后写入，不作为记账依据。
"""
from __future__ import annotations

import base64
import binascii
import io
import re
import subprocess
from dataclasses import dataclass

from PIL import Image, ImageEnhance, ImageOps

from app.core.errors import Validation

_TESSERACT = "tesseract"
_LANG = "chi_sim+eng"
_TIMEOUT = 20
_MAX_BYTES = 14 * 1024 * 1024

# 金额候选：带货币符号/「元」优先，纯数字（允许千分位与两位小数）兜底。
_MONEY_PATTERN = re.compile(
    r"(?<![\d.,])(?P<currency>[¥￥]\s*)?(?P<number>(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)"
    r"(?![\d.,])(?P<unit>\s*元)?"
)


@dataclass(frozen=True)
class OcrResult:
    text: str
    amounts: tuple[str, ...]


def decode_data_url(raw: str) -> bytes:
    """解码图片 data URL，仅接受图片；视频不支持 OCR。"""
    value = raw.strip()
    if "," in value and value.lower().startswith("data:"):
        header, value = value.split(",", 1)
        if not header.lower().startswith("data:image/"):
            raise Validation("仅支持图片凭证识别，视频不支持", details={"field": "image"})
    try:
        data = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise Validation("凭证图片内容无效", details={"field": "image"}) from exc
    if not data or len(data) > _MAX_BYTES:
        raise Validation("凭证图片为空或超过 14 MB", details={"field": "image"})
    return data


def _preprocess(data: bytes) -> bytes:
    """灰度 + 放大 + 对比度增强，提升截图小字识别率。"""
    with Image.open(io.BytesIO(data)) as image:
        gray = ImageOps.grayscale(image)
        scale = 2 if max(gray.size) < 1200 else 1
        if scale > 1:
            gray = gray.resize((gray.width * scale, gray.height * scale), Image.LANCZOS)
        gray = ImageEnhance.Contrast(gray).enhance(1.6)
        buffer = io.BytesIO()
        gray.save(buffer, format="PNG")
        return buffer.getvalue()


def _run_tesseract(data: bytes) -> str:
    try:
        result = subprocess.run(
            [_TESSERACT, "stdin", "stdout", "-l", _LANG, "--psm", "6"],
            input=data,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=_TIMEOUT,
            check=True,
        )
    except FileNotFoundError as exc:
        raise Validation("本机未安装 OCR 引擎 tesseract", details={"field": "ocr"}) from exc
    except subprocess.TimeoutExpired as exc:
        raise Validation("凭证识别超时，请重试或更换图片", details={"field": "ocr"}) from exc
    except subprocess.CalledProcessError as exc:
        raise Validation("凭证识别失败，请更换图片后重试", details={"field": "ocr"}) from exc
    return result.stdout.decode("utf-8", errors="replace")


def _extract_amounts(text: str) -> tuple[str, ...]:
    """提取金额候选：带 ¥/￥/元 标记的优先，其余按出现顺序去重。"""
    marked: list[str] = []
    plain: list[str] = []
    for line in text.splitlines():
        for match in _MONEY_PATTERN.finditer(line):
            raw = match["number"].replace(",", "")
            explicit = match["currency"] or match["unit"]
            if not explicit and "." not in raw:
                continue
            whole, _, fraction = raw.partition(".")
            value = f"{whole.lstrip('0') or '0'}.{fraction.ljust(2, '0')}"
            (marked if explicit else plain).append(value)
    ordered: list[str] = []
    for value in marked + plain:
        if value not in ordered:
            ordered.append(value)
    return tuple(ordered)


def recognize_amount(image: str) -> OcrResult:
    """识别凭证图片中的金额，返回文本与金额候选（归一化到两位小数）。"""
    data = decode_data_url(image)
    try:
        prepared = _preprocess(data)
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise Validation("凭证图片无法读取，请更换图片", details={"field": "image"}) from exc
    text = _run_tesseract(prepared).strip()
    return OcrResult(text=text, amounts=_extract_amounts(text))
