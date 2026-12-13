"""按本次账号截图的结构化证据生成可编辑配文，不读取参考样图和作图指令。"""
import re
from collections import Counter


def profile_facts(raw, count):
    if not isinstance(raw, dict) or raw.get("clear") is not True:
        return {}
    index = raw.get("index")
    if type(index) is not int or not 0 <= index < count:
        return {}
    facts = {}
    if raw.get("server") in ("安卓QQ", "苹果QQ", "安卓微信", "苹果微信"):
        facts["server"] = raw["server"]
    if isinstance(raw.get("vip"), str) and re.fullmatch(r"V(?:[1-9]|10)|无双V10", raw["vip"]):
        facts["vip"] = raw["vip"]
    for field in ("skins", "heroes"):
        value = raw.get(field)
        if type(value) is int and 0 < value < 10000:
            facts[field] = value
    return dict(index=index, **facts) if facts else {}


def account_description(profile, items):
    title = [profile[k] for k in ("server", "vip") if k in profile]
    if "skins" in profile:
        title.append(f'{profile["skins"]}皮')
    if "heroes" in profile:
        title.append(f'{profile["heroes"]}英雄')
    lines = ["✨ " + " · ".join(title)] if title else []
    names = []
    counts = Counter()
    for item in items:
        name = item.get("name")
        if not isinstance(name, str) or not re.fullmatch(r"[\w·•\- .（）()：:]{1,40}", name):
            continue
        if re.search(r"\d{5}|营地|账号|联系方式|手机号|密码|微信号|满皮|差无双", name):
            continue
        names.append(name)
        quality = item.get("quality")
        if quality in ("珍品无双", "无双", "荣耀典藏", "典藏", "珍品传说", "星传说", "传说", "史诗"):
            counts["荣耀典藏" if quality == "典藏" else quality] += 1
    if counts:
        lines.append("💎 图中可见 " + " · ".join(f"{n}款{q}" for q, n in counts.items()))
    if names:
        lines.append("💖 " + "、".join(names[:6]) + ("等" if len(names) > 6 else ""))
    return "\n".join(lines)
