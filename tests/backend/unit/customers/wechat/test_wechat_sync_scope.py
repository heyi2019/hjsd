"""WECHAT-01 微信同步批次的业务会话范围与消息标识。"""
import pytest

from app.customers.wechat.sync.sync_scope import SyncScopeError, validate_batch


def test_only_selected_account_and_conversation_are_accepted():
    scope = {("wx_a", "chat_a")}
    assert validate_batch(scope, [{"account": "wx_a", "conversation": "chat_a", "server_id": "23"}]) == [("wx_a", "chat_a", "23")]
    with pytest.raises(SyncScopeError):
        validate_batch(scope, [{"account": "wx_a", "conversation": "private", "server_id": "23"}])
    with pytest.raises(SyncScopeError):
        validate_batch(scope, [{"account": "wx_b", "conversation": "chat_a", "server_id": "23"}])
    with pytest.raises(SyncScopeError):
        validate_batch(scope, [{"account": "wx_a", "conversation": "chat_a", "server_id": "0"}])
    with pytest.raises(SyncScopeError):
        validate_batch(scope, [{"account": "wx_a", "conversation": "chat_a", "server_id": "1"}] * 2)
    two_chats = {("wx_a", "chat_a"), ("wx_a", "chat_b")}
    keys = validate_batch(two_chats, [{"account": "wx_a", "conversation": "chat_a", "server_id": "1"}, {"account": "wx_a", "conversation": "chat_b", "server_id": "1"}])
    assert len(keys) == 2
