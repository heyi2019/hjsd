"""微信私信对方的来源标识。账号目录可能带四位十六进制后缀。"""
import re


def is_wechat_uid(value: str) -> bool:
    return bool(re.fullmatch(r"wxid_[a-zA-Z0-9]+", value))


def is_contact_uid(account: str, source_id: str) -> bool:
    return (is_wechat_uid(source_id) and source_id != account
            and source_id != re.sub(r"_[a-fA-F0-9]{4}$", "", account))
