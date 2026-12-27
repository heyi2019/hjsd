"""整理清单截图中的可读文字。清单文案与游戏内资产证据分开保存。"""
import re

from .listing_sections import grouped_listing
from .listing_text import format_listing, listing_parts


def _visible_text(text):
    # 明确标出的私密字段与长号码不进入共享提取稿。
    text = re.sub(r"(?:营地(?:号|ID)?|微信号|QQ号|手机号|联系方式|密码|验证码|昵称|账号ID)\s*[:：]?\s*[^\s,，;；【]+",
                  "", text, flags=re.I)
    text = re.sub(r"\d{7,}", "", text)
    return "\n".join(line.strip() for line in text.splitlines() if line.strip())


def image_listing(pages, count, *, catalog=None):
    """按原图序号合并，拒绝越界、模糊和矛盾的页面。"""
    if not isinstance(pages, list) or not pages:
        return None
    ordered = {}
    for page in pages:
        if not isinstance(page, dict):
            return None
        index, text = page.get("index"), page.get("text")
        if (type(index) is not int or not 0 <= index < count or page.get("clear") is not True
                or not isinstance(text, str) or "\x00" in text):
            return None
        text = _visible_text(text)
        if not text or (index in ordered and ordered[index] != text):
            return None
        ordered[index] = text
    lines = []
    for index in sorted(ordered):
        current = ordered[index].splitlines()
        # 连续滚屏可能重叠，仅去掉首尾完全相同的行。
        for n in range(min(len(lines), len(current)), 0, -1):
            if lines[-n:] == current[:n]:
                current = current[n:]
                break
        lines.extend(current)
    source = "\n".join(lines)
    if len(source) > 2000:
        return {"needs_input": True, "warnings": ["图片文字超过 2000 字，请分批提交清单"]}
    description, warnings = grouped_listing(source, {}) or (format_listing(listing_parts(source), catalog=catalog), [])
    if len(ordered) < count:
        warnings.append("本次只按文字清单整理，其他图片未并入描述，请对照原图核对")
    if not description:
        return None
    if len(description) > 2000:
        return {"needs_input": True, "warnings": ["整理后的描述超过 2000 字，请分批提交清单"]}
    return {"summary": "已提取清单文字，请对照原图核对数量和缺款", "description": description,
            "extracted_text": source, "text_indices": sorted(ordered), "warnings": warnings}
