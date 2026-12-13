"""将【分类】清单转为商品长描述。标题总量与明细数量分别核对。"""
import re

LABELS = {
    "稀有英雄": "✨稀有英雄", "典藏": "💎荣耀典藏", "珍品无双": "👑珍品无双",
    "无双": "⚔️无双", "珍品传说": "🌟珍品传说", "珍宝阁": "🎁珍宝阁", "传说": "传说",
}
ALIASES = {"荣耀水晶": "典藏", "荣耀典藏": "典藏", "无双皮": "无双", "传说皮": "传说",
           "珍传": "珍品传说", "珍宝阁皮": "珍宝阁"}
COUNT = re.compile(r"(\d+)\s*(荣耀典藏|典藏|珍品无双|无双|珍品传说|珍传|传说|英雄|皮肤)")


def _item(name, category):
    name = re.sub(r"^([^-]+)-([\u4e00-\u9fff]{1,6})$", r"\1（\2）", name.strip())
    name = name.replace("(", "（").replace(")", "）")
    if category in ("典藏", "无双"):
        name = re.sub(r"（([^（）]+?)" + category + "）", r"（\1）", name)
        name = re.sub(r"（([^（）]+)）(?:（\1）)+$", r"（\1）", name)
        match = re.fullmatch(r"(.+)（([^（）]+)）", name)
        if match and match[1].startswith(match[2]):
            name = match[1]
    return name


def _header(text, warnings):
    counts = {}

    def collect(match):
        field = ALIASES.get(match[2], match[2])
        number = int(match[1])
        if field in counts and counts[field] != number:
            warnings.append(f"{field}总量有冲突，请对照原文核实")
        counts[field] = number
        return ""

    text = COUNT.sub(collect, text)
    vip = re.search(r"(?i)(?:无双)?V(?:10|[1-9])(?!\d)", text)
    if vip:
        text = text[:vip.start()] + " " + text[vip.end():]
    text = re.sub(r"(?<!不)可二次(?:实名)?\s+可修改实名", "可二次实名（可修改实名）", text)
    text = re.sub(r"(?<!\S)男号(?!\S)", "", text)
    other = " ".join(text.split()).strip(" ｜|")
    nums = " ".join(f"{counts[k]}{'珍传' if k == '珍品传说' else k}"
                    for k in LABELS if k in counts)
    totals = " ".join(f"{counts[k]}{k}" for k in ("英雄", "皮肤") if k in counts)
    return counts, other, vip[0].upper() if vip else "", "｜".join(filter(None, [nums, totals]))


def grouped_listing(text, details):
    sections = re.split(r"【([^【】\n]{1,24})】", text)
    if not any(ALIASES.get(k, k) in LABELS for k in sections[1::2]):
        return None
    warnings = []
    counts, other, vip, summary = _header(sections[0], warnings)
    account = "·".join(filter(None, [details.get("server"), other]))
    headline = "\n".join(filter(None, ["｜".join(filter(None, [account, vip])), summary]))
    groups = {}
    for label, raw in zip(sections[1::2], sections[2::2]):
        category = ALIASES.get(label, label)
        values = groups.setdefault(category, [])
        for value in re.split(r"[,，、;；\n]", raw):
            item = _item(value, category)
            if label == "荣耀水晶" and item == "武则天":
                warnings.append("荣耀水晶中的武则天未计入荣耀典藏皮肤")
            elif item and item not in values:
                values.append(item)
    lines = {}
    for key in dict.fromkeys([*LABELS, *groups]):
        values = groups.get(key)
        if not values:
            continue
        total = counts.get(key)
        label = LABELS.get(key, key)
        if total is not None and total < len(values):
            warnings.append(f"{key}明细有 {len(values)} 项，超过原文总数 {total}，请核实")
        elif total is not None:
            if key == "传说":
                label += str(total)
            elif total != 1:
                label += f"（{total}）"
            if total > len(values):
                label += "（部分展示）"
        lines[key] = label + "：" + "、".join(values)
    rare = lines.pop("稀有英雄", "")
    legend = lines.pop("传说", "")
    body = "\n\n".join(filter(None, [headline, rare, "\n".join(lines.values()), legend]))
    return body, warnings


def with_details(body, details):
    price = "💰" + details["price"] if details.get("price") else ""
    code = "编号：" + details["code"] if details.get("code") else ""
    header = "｜".join(filter(None, [price, code]))
    camp = "营地：" + details["camp"] if details.get("camp") else ""
    footer = "\n".join(filter(None, [camp, details.get("closing")]))
    return "\n\n".join(filter(None, ["\n".join(filter(None, [header, body])), footer]))
