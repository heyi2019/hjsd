"""凭证图片本地 OCR：Tesseract(eng+chi_sim) 识别金额，图片不出内网。

仅供录入时辅助回填金额，识别结果一律由用户确认后写入，不作为记账依据。
"""
from __future__ import annotations

import base64
import binascii
import io
import logging
import os
import re
import subprocess
from dataclasses import dataclass
from time import monotonic

from PIL import Image, ImageChops, ImageFilter, ImageOps

from app.core.errors import Validation

_TESSERACT = "tesseract"
_LANG = "eng+chi_sim"
_TIMEOUT = 10  # 所有尝试共享预算，给客户端的上传和响应预留时间。
_LOGGER = logging.getLogger(__name__)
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
    requires_confirmation: bool = True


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


def _preprocess(data: bytes) -> Image.Image:
    with Image.open(io.BytesIO(data)) as image:
        if image.width * image.height > 40_000_000:
            raise Validation("凭证图片像素过大，请裁剪后重试", details={"field": "image"})
        # JPEG 在解码时先缩小，避免对整张相机原图做多轮转换。
        image.draft("L", (1050, 1050))
        gray = ImageOps.exif_transpose(image).convert("L")
    if max(gray.size) < 900:
        return gray.resize((gray.width * 2, gray.height * 2), Image.Resampling.LANCZOS)
    gray.thumbnail((1050, 2100))
    return gray


def _variants(gray: Image.Image):
    yield gray
    # 无方向标记的横拍手机屏幕。
    if gray.width > gray.height:
        yield gray.transpose(Image.Transpose.ROTATE_90)
        yield gray.transpose(Image.Transpose.ROTATE_270)
        # 横拍时对旋正后的图也做局部对比增强，沿用同一超时预算。
        for rotation in (Image.Transpose.ROTATE_270, Image.Transpose.ROTATE_90):
            upright = gray.transpose(rotation)
            yield ImageOps.autocontrast(upright, cutoff=2)
    # 拍屏有反光、阴影或局部反色。仅在前一轮没有金额时去除背景。
    background = gray.filter(ImageFilter.BoxBlur(14))
    yield ImageChops.subtract(background, gray).point(lambda x: 0 if x > 18 else 255)
    yield ImageChops.subtract(gray, background).point(lambda x: 0 if x > 12 else 255)


def _run_tesseract(image: Image.Image, deadline: float) -> str:
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", compress_level=1)
    try:
        result = subprocess.run(
            [_TESSERACT, "stdin", "stdout", "-l", _LANG, "--psm", "11", "tsv"],
            input=buffer.getvalue(),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env={**os.environ, "OMP_THREAD_LIMIT": "1"},
            timeout=max(0, deadline - monotonic()),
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
    """优先带符号的交易金额，保留其他候选供核对，不按金额大小猜测。"""
    values: dict[str, int] = {}
    for line in text.splitlines():
        line = re.sub(r"(?<![A-Za-z])Y(?=\s*\d+\.\d{2}\b)", "¥", line)
        line = re.sub(r"([¥￥]\s*\d+)[,，](\d{2})(?![\d.])", r"\1.\2", line)
        for match in _MONEY_PATTERN.finditer(line):
            raw = match["number"].replace(",", "")
            marked = match["currency"] or match["unit"]
            if not marked and "." not in raw:
                continue
            if re.match(r"\s*[%％]", line[match.end():]):
                continue
            whole, _, fraction = raw.partition(".")
            if len(whole) > 16:
                continue
            value = f"{whole.lstrip('0') or '0'}.{fraction.ljust(2, '0')}"
            signed = line[:match.start()].rstrip().endswith(("+", "-", "−"))
            rank = 0 if signed or match["currency"] else 1 if marked else 2
            values[value] = min(rank, values.get(value, rank))
    return tuple(sorted(values, key=values.__getitem__))


def _read_lines(tsv: str, height: int) -> tuple[str, set[str]]:
    """拼回同一行的符号和数字。只有上半部清晰、醒目的独立金额可自动回填。"""
    lines: dict[tuple[str, ...], list[str]] = {}
    prominent: dict[tuple[str, ...], str] = {}
    for row in tsv.splitlines():
        cells = row.split("\t", 11)
        if len(cells) != 12 or cells[0] != "5":
            continue
        word = cells[11]
        key = tuple(cells[1:5])
        lines.setdefault(key, []).append(word)
        if (int(cells[7]) < height // 2 and int(cells[9]) * 40 >= height
                and float(cells[10]) >= 85 and re.fullmatch(r"[+−¥￥-][\d,]+\.\d{2}", word)):
            prominent[key] = word
    clear = {value for key, word in prominent.items() if len(lines[key]) == 1 for value in _extract_amounts(word)}
    return "\n".join(" ".join(words) for words in lines.values()), clear


def _payment_candidates(text: str, prominent: set[str]) -> tuple[str, ...]:
    amounts = _extract_amounts(text)
    if len(prominent) != 1:
        return amounts
    # 大号带符号的金额下常有「满减」「红包」等营销文案。只在主金额明确时
    # 略过仅以“元”标注的小额文案，保留其他付款、余额等可能冲突的金额。
    monetary = _extract_amounts("\n".join(
        line for line in text.splitlines()
        if "元" not in line or re.search(r"[¥￥+−-]|\d\.\d{2}|支|付|收|款|转|账|合|计|额", line)
    ))
    return tuple(v for v in amounts if v in prominent or v in monetary)


def recognize_amount(image: str) -> OcrResult:
    start = monotonic()
    try:
        gray = _preprocess(decode_data_url(image))
        first_text = ""
        uncertain = None
        for attempt, variant in enumerate(_variants(gray)):
            tsv = _run_tesseract(variant, start + _TIMEOUT)
            text, prominent = _read_lines(tsv, variant.height)
            if not attempt:
                first_text = text
            amounts = _payment_candidates(text, prominent)
            if amounts:
                # 低置信的裸小数可能来自拍屏反光。仅在增强图明确出现支付字段时替换。
                if not attempt and len(amounts) == 1 and not prominent and any(
                    len(cells := line.split("\t", 11)) == 12 and cells[0] == "5"
                    and cells[11] == amounts[0] and float(cells[10]) < 75 for line in tsv.splitlines()
                ):
                    uncertain = OcrResult(text, amounts)
                    continue
                if uncertain:
                    if "支付金额" in re.sub(r"\s+", "", text) and len(amounts) == 1:
                        return OcrResult(text, amounts)
                    return uncertain
                auto = not attempt and len(amounts) == 1 and amounts[0] in prominent
                return OcrResult(text, amounts, requires_confirmation=not auto)
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        _LOGGER.warning("proof_ocr outcome=invalid_image")
        raise Validation("凭证图片无法读取，请更换图片", details={"field": "image"}) from exc
    except Validation as exc:
        reason = "timeout" if isinstance(exc.__cause__, subprocess.TimeoutExpired) else exc.details["field"]
        _LOGGER.warning("proof_ocr outcome=%s elapsed_ms=%d", reason, (monotonic() - start) * 1000)
        raise
    if uncertain:
        return uncertain
    _LOGGER.warning("proof_ocr outcome=no_amount elapsed_ms=%d", (monotonic() - start) * 1000)
    return OcrResult(first_text, ())


def proof_candidates(result: OcrResult) -> tuple[str, ...]:
    """后台核对单独过滤非交易信息，不提升录入时的自动回填置信度。"""
    lines = [re.sub(r"\s+", "", line) for line in result.text.splitlines()]
    # 表单的金额字段下方可能嵌有原凭证缩略图及广告，优先取明确标注的金额。
    for index, line in enumerate(lines):
        if re.match(r"^[*＊]?(?:占用金额|实收金额)", line):
            for field in lines[index:index + 2]:
                values = _extract_amounts(field)
                if len(values) == 1 and values[0] in result.amounts:
                    return values
                if values:
                    break
    kept = []
    for raw, line in zip(result.text.splitlines(), lines):
        if kept and re.search(r"支付有礼|本月消费|累计消费|平均单价|满减券|一键领", line):
            break
        if re.search(r"^(?:账户)?余额[:：¥￥\d]|^手续费|^服务费|满\d+元|优惠券", line):
            continue
        if re.fullmatch(r"[A-Za-z]+\d+\.\d{2}", line) and not re.fullmatch(r"Y\d+\.\d{2}", line):
            continue
        if _extract_amounts(raw):
            kept.append(raw)

    if not result.amounts or not _extract_amounts(result.text):
        return result.amounts
    # 余额明细下方常有另一行无标签的账户余额。
    if "余额明细详情" in lines and kept and re.fullmatch(r"[+−-][\d,]+\.\d{2}", kept[0]):
        kept = kept[:1]
    if "账单详情" in lines and "服务费" in lines and kept and re.fullmatch(r"[+−-][\d,]+\.\d{2}", kept[0]):
        kept = kept[:1]
    values = _extract_amounts("\n".join(kept))
    return tuple(v for v in result.amounts if v in values)
