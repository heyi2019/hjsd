"""微信同步批次的账号、会话和来源消息标识校验。"""
from collections.abc import Iterable, Mapping


class SyncScopeError(ValueError):
    """同步内容不属于选定范围，或消息标识无法安全去重。"""


def validate_batch(
    selected: set[tuple[str, str]], messages: Iterable[Mapping[str, object]]
) -> list[tuple[str, str, str]]:
    keys: list[tuple[str, str, str]] = []
    seen: set[tuple[str, str, str]] = set()
    for message in messages:
        account = message.get("account")
        conversation = message.get("conversation")
        source_id = message.get("server_id")
        if not isinstance(account, str) or not isinstance(conversation, str):
            raise SyncScopeError("缺少来源账号或会话")
        if (account, conversation) not in selected:
            raise SyncScopeError("消息不属于选定的业务会话")
        if not isinstance(source_id, str) or not source_id.strip() or source_id.strip() == "0":
            raise SyncScopeError("消息缺少有效的来源标识")
        key = (account, conversation, source_id.strip())
        if key in seen:
            raise SyncScopeError("同步批次包含重复消息")
        seen.add(key)
        keys.append(key)
    return keys
