"""游戏资料名称匹配规则。"""
import re
import unicodedata


def catalog_name_key(text: str) -> str:
    return re.sub(r"[\s·•-]", "", unicodedata.normalize("NFKC", text)).casefold()
