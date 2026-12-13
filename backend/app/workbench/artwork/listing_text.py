"""卖号原文整理。模型只能给原文分组，不能补写资产、价格或承诺。"""
import re
import unicodedata


def catalog_key(text):
    return re.sub(r"[\s·•-]", "", unicodedata.normalize("NFKC", text)).casefold()


def listing_parts(text):
    text = unicodedata.normalize("NFKC", text).replace("\ufe0f", "").replace("\u20e3", "")
    text = text.replace("満", "满").replace("🈶", "有")
    text = re.sub(r"营地(?:号|ID)?\s*[:：]?\s*\d{5,}", "", text, flags=re.I)
    text = re.sub(r"(?i)(?<![a-z])(?:苹果|🍎)q(?:q)?", "苹果QQ", text)
    text = re.sub(r"(?i)(?<![a-z])安(?:卓)?q(?:q)?", "安卓QQ", text)
    text = re.sub(r"(?i)v(10|[1-9])(?![0-9])", r"V\1", text)
    text = re.sub(r"(QQ|微信)(?=无双|V\d)", r"\1 · ", text)
    text = re.sub(r"(?=满皮|连体手瓦|(?<!连体)手瓦)", "\n", text)
    amount = r"(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:元|[wW万千kK]\d*)?"
    text = re.sub(rf"(?:💰|售价|标价|价格)\s*:?\s*[¥￥]?({amount}(?:[-~至]{amount})?)",
                  lambda m: "\n💰" + m[1].replace(",", "") + "\n", text)
    result = []
    for part in re.split(r"[\r\n,;。✨]+", text):
        part = " ".join(part.split()).strip(" ·")
        if not part:
            continue
        if part.startswith("满皮") and re.search("差|少[0-9一二三四五]|缺", part):
            part = part[2:]
        if part:
            result.append(part)
    return result


def format_listing(parts, tags=None, *, catalog=None):
    labels = {"基本": "✨", "配置": "💎", "英雄": "💖", "装扮": "🎀", "其他": "📌"}
    groups = {key: [] for key in ["售价", *labels]}
    if not isinstance(tags, list) or len(tags) != len(parts):
        tags = [None] * len(parts)
    for part, tag in zip(parts, tags):
        if part.startswith("💰"):
            key = "售价"
        elif "手瓦" in part or "库存" in part:
            key = "其他"
        elif part.startswith("满皮") or re.search("差|缺|金标", part):
            key = "英雄"
        elif catalog and (group := catalog.get(catalog_key(part))):
            key = group
        elif isinstance(tag, str) and tag in labels:
            key = tag
        elif re.search("苹果|安卓|[vV]10|微信|QQ", part):
            key = "基本"
        elif re.search("天幕|小兵|灵宝|回城|播报|按键", part):
            key = "装扮"
        elif re.search("无双|典藏|传说|珍品|\\d水", part):
            key = "配置"
        else:
            key = "基本"
        groups[key].append(part)
    lines = []
    for key, values in groups.items():
        if values:
            prefix = labels[key] + " " if key in labels else ""
            lines.append(prefix + " · ".join(values))
    return "\n".join(lines)
