"""API-01 attachments.service 业务函数单测（覆盖 _validate_entity_type / _load_target /
_assert_permission / _assert_visible / _decode_content / _validate_file /
get_attachment / attachment_path / create_attachment 的守卫与分支）。"""
from __future__ import annotations

import base64
from datetime import date
from pathlib import Path

import pytest

from app.settings.attachments import access
from app.settings.attachments import deletion, files, reads, service as svc, validation
from app.core.errors import Conflict, NotFound, PermissionDenied, Validation
from app.core.money import to_money
from app.core.security import (
    PERM_DEPOSIT_POST,
    PERM_FINANCE_DETAIL_READ,
    PERM_FINANCE_READ,
    PERM_ORDER_CREATE,
    PERM_ORDER_UPDATE,
    CurrentUser,
    ROLE_ADMIN,
)
from app.domain.attachments import Attachment
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import OrderEvent
from app.business.orders.creation.create import create_order


D = date(2026, 10, 17)


class _Settings:
    def __init__(self, path: str):
        self.attachment_storage_path = Path(path)


def _user(uid=2, perms=(), pool_ids=(), owner_scope="SELF") -> CurrentUser:
    return CurrentUser(
        id=uid,
        username=f"u{uid}",
        roles=(),
        permissions=frozenset(perms),
        pool_ids=frozenset(pool_ids),
        owner_scope=owner_scope,
    )


ADMIN = CurrentUser(
    id=1, username="admin", roles=(ROLE_ADMIN,), permissions=frozenset(),
    pool_ids=frozenset(), owner_scope="ALL",
)


def _order(seeded_db, owner_id=2):
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=D, actor="pytest"
    )
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [owner_id]}
    seeded_db.flush()
    return order


# ---- 纯函数守卫 ----

def test_validate_entity_type_rejects_unknown():
    with pytest.raises(Validation, match="附件关联对象类型无效"):
        access.validate_entity_type("bogus")


def test_decode_content_strips_data_uri_prefix():
    assert validation._decode_content("data:image/png;base64,QUFB") == b"AAA"


@pytest.mark.parametrize(
    "content, message",
    [("", "附件内容不能为空"), ("@@@notbase64@@@", "附件内容必须是有效的 Base64")],
)
def test_decode_content_rejects_invalid_attachment(content, message):
    with pytest.raises(Validation, match=message):
        validation._decode_content(content)


def test_decode_content_rejects_oversize(monkeypatch):
    monkeypatch.setattr(validation, "MAX_ATTACHMENT_BYTES", 10)
    with pytest.raises(Validation, match="附件大小不能超过"):
        validation._decode_content(base64.b64encode(b"x" * 20).decode())


def test_validate_file_rejects_paths_and_blank_content_type():
    """附件拒绝路径穿越和空白类型。"""
    for filename, content_type, message in (
        ("../../etc/passwd", "text/plain", "附件文件名不能包含路径"),
        ("x.txt", "  ", "附件类型不能为空"),
    ):
        with pytest.raises(Validation, match=message):
            validation._validate_file(filename, content_type)


# ---- _load_target 各 entity_type 分支 ----

def test_load_target_rejects_blank_entity_id(seeded_db):
    with pytest.raises(Validation, match="附件关联对象编号不能为空"):
        access.load_target(seeded_db, "order", "  ")


def test_load_target_order_event_success(seeded_db):
    order = _order(seeded_db)
    event = OrderEvent(
        event_no="OE-TEST-1", order_id=order.id, event_type="BUY",
        amount=to_money("1000"), occurred_on=D,
    )
    seeded_db.add(event)
    seeded_db.flush()
    target = access.load_target(seeded_db, "order_event", event.event_no)
    assert target.entity_type == "order_event"
    assert target.order is not None


def test_load_target_identifies_missing_attachment_entity(seeded_db):
    """附件关联对象不存在时按业务类型返回具体原因。"""
    for kind, number, label in (
        ("cashflow", "NOPE-FLOW", "资金流水"),
        ("installment", "NOPE-INST", "分期合约"),
        ("order_event", "NOPE-EVENT", "订单事件"),
    ):
        with pytest.raises(NotFound, match=f"附件关联的{label}不存在"):
            access.load_target(seeded_db, kind, number)


def test_load_target_cashflow_success(seeded_db):
    flow = Cashflow(
        flow_no="CF-TEST-1", pool_id=1, occurred_on=D,
        direction="IN", amount=to_money("10"),
        accounting_attribute="REBATE_INCOME",
        category="REBATE",
    )
    seeded_db.add(flow)
    seeded_db.flush()
    target = access.load_target(seeded_db, "cashflow", flow.flow_no)
    assert target.entity_type == "cashflow"


def test_load_target_installment_success(seeded_db):
    order = _order(seeded_db)
    inst = Installment(
        inst_no="INST-TEST-1", order_id=order.id,
        contract_type="STOCK_SALE", periods=1,
    )
    seeded_db.add(inst)
    seeded_db.flush()
    target = access.load_target(seeded_db, "installment", inst.inst_no)
    assert target.entity_type == "installment"
    assert target.order is not None


# ---- _assert_permission 非 admin 各分支 ----

def test_assert_permission_cashflow_requires_finance_read(seeded_db):
    target = access.AttachmentTarget("cashflow", "x", pool_id=1, cashflow=Cashflow(ledger_type="BUSINESS"))
    for permissions in ((), (PERM_FINANCE_READ,), (PERM_FINANCE_READ, "cashflow.read.studio")):
        with pytest.raises(PermissionDenied, match="当前角色无权访问该附件"):
            access.assert_permission(_user(perms=permissions), target, write=False)
    read_only = _user(perms=(PERM_FINANCE_READ, "cashflow.read"))
    access.assert_permission(read_only, target, write=False)
    with pytest.raises(PermissionDenied, match="当前角色无权访问该附件"):
        access.assert_permission(read_only, target, write=True)
    with pytest.raises(PermissionDenied):
        access.assert_permission(_user(perms=(PERM_DEPOSIT_POST,)), target, write=True)


def test_cashflow_attachment_write_respects_finance_action(seeded_db):
    flow = Cashflow(flow_no="CF-SCOPE", pool_id=1, occurred_on=D, ledger_type="STUDIO",
                    direction="OUT", amount=to_money("10"), category="其他费用",
                    source_type="MANUAL", accounting_attribute="OTHER_EXPENSE")
    seeded_db.add(flow)
    seeded_db.flush()

    def check(allowed, denied):
        target = access.load_target(seeded_db, "cashflow", flow.flow_no)
        for code in denied:
            with pytest.raises(PermissionDenied):
                access.assert_permission(_user(perms=(code,)), target, write=True)
        access.assert_permission(_user(perms=allowed), target, write=True)

    check(("studio.update",), ("deposit.post", "finance.transfer", "studio.delete"))
    flow.source_type = "DEPOSIT"
    flow.source_id = "1"
    flow.category = "DEPOSIT_HOLD"
    flow.accounting_attribute = "DEPOSIT"
    check(("deposit.post.studio",), ("deposit.post", "studio.update", "deposit.release"))
    flow.category = "DEPOSIT_RELEASE"
    flow.direction = "IN"
    check(("deposit.release.studio",), ("deposit.release", "deposit.post", "deposit.loss"))
    flow.category = "违约扣费"
    flow.direction = "OUT"
    check(("deposit.loss.studio",), ("deposit.loss", "deposit.post", "deposit.release"))




def test_assert_permission_read_requires_create_or_event_post(seeded_db):
    target = access.AttachmentTarget("order", "x", order=_order(seeded_db))
    with pytest.raises(PermissionDenied, match="当前角色无权访问该附件"):
        access.assert_permission(_user(), target, write=False)
    access.assert_permission(_user(perms=(PERM_ORDER_CREATE,)), target, write=False)
    with pytest.raises(PermissionDenied, match="当前角色无权访问该附件"):
        access.assert_permission(_user(), target, write=True)
    access.assert_permission(_user(perms=(PERM_ORDER_UPDATE,)), target, write=True)


# ---- _assert_visible 各分支 ----

def test_assert_visible_order_owner_match_and_mismatch(seeded_db):
    order = _order(seeded_db, owner_id=2)
    target = access.AttachmentTarget("order", "x", order=order)
    access.assert_visible(seeded_db, _user(uid=2), target)  # 匹配
    with pytest.raises(NotFound, match="附件不存在"):
        access.assert_visible(seeded_db, _user(uid=9), target)  # 不匹配




def test_order_linked_cashflow_attachment_requires_both_order_and_pool_visibility(seeded_db):
    order = _order(seeded_db, owner_id=2)
    target = access.AttachmentTarget("cashflow", "SR-TEST", order=order, pool_id=1)
    with pytest.raises(NotFound, match="附件不存在"):
        access.assert_visible(seeded_db, _user(uid=2, pool_ids=()), target)
    with pytest.raises(NotFound, match="附件不存在"):
        access.assert_visible(seeded_db, _user(uid=9, pool_ids=(1,)), target)
    access.assert_visible(seeded_db, _user(uid=2, pool_ids=(1,)), target)


def test_order_detail_does_not_expose_cashflow_attachment_outside_pool_scope(seeded_db):
    from app.business.orders.router_outputs.detail import _order_details_output

    order = _order(seeded_db, owner_id=2)
    flow = Cashflow(
        flow_no="SR-ATTACH-SCOPE", order_id=order.id, pool_id=1, occurred_on=D,
        direction="IN", amount=to_money("10"), accounting_attribute="REBATE_INCOME", category="REBATE",
    )
    seeded_db.add(flow)
    attachment = Attachment(entity_type="cashflow", entity_id=flow.flow_no,
        file_name="x.txt", storage_key="ATT-SCOPE.txt", content_type="text/plain", size_bytes=1,
        sha256="a" * 64, created_by="pytest", updated_by="pytest")
    seeded_db.add(attachment)
    seeded_db.flush()
    detail = (PERM_FINANCE_READ, PERM_FINANCE_DETAIL_READ)
    hidden = _user(uid=2, perms=detail, pool_ids=())
    amounts_only = _user(uid=2, perms=(PERM_FINANCE_READ,), pool_ids=(1,))
    visible = _user(uid=2, perms=detail, pool_ids=(1,))
    assert not _order_details_output(seeded_db, [order], amounts_only)[0].attachments
    hidden_output = _order_details_output(seeded_db, [order], hidden)[0]
    visible_output = _order_details_output(seeded_db, [order], visible)[0]
    assert not any(item.id == attachment.id for item in hidden_output.attachments)
    assert any(item.id == attachment.id for item in visible_output.attachments)


def test_assert_visible_cashflow_without_pool(seeded_db):
    target = access.AttachmentTarget("cashflow", "x", pool_id=None)
    with pytest.raises(NotFound, match="附件不存在"):
        access.assert_visible(seeded_db, _user(), target)
    target = access.AttachmentTarget("cashflow", "x", pool_id=1)
    with pytest.raises(NotFound, match="附件不存在"):
        access.assert_visible(seeded_db, _user(pool_ids=()), target)


# ---- get_attachment / attachment_path ----

def test_get_attachment_not_found(seeded_db):
    with pytest.raises(NotFound, match="附件不存在"):
        reads.get_attachment(seeded_db, 999999, ADMIN)


def test_attachment_path_rejects_traversal(monkeypatch, tmp_path):
    monkeypatch.setattr(files, "get_settings", lambda: _Settings(str(tmp_path)))
    with pytest.raises(Validation, match="附件存储路径无效"):
        files.attachment_path(Attachment(storage_key="../evil"))


def test_attachment_path_rejects_missing_file(monkeypatch, tmp_path):
    monkeypatch.setattr(files, "get_settings", lambda: _Settings(str(tmp_path)))
    with pytest.raises(NotFound, match="附件文件不存在"):
        files.attachment_path(Attachment(storage_key="nope.bin"))


def test_create_attachment_unlinks_file_on_audit_error(seeded_db, monkeypatch, tmp_path):
    monkeypatch.setattr(files, "get_settings", lambda: _Settings(str(tmp_path)))
    monkeypatch.setattr(
        svc, "record_audit",
        lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")),
    )
    order = _order(seeded_db)
    with pytest.raises(RuntimeError):
        svc.create_attachment(
            seeded_db,
            entity_type="order",
            entity_id=order.order_no,
            file_name="x.txt",
            content_type="text/plain",
            content_base64=base64.b64encode(b"hi").decode(),
            user=ADMIN,
        )
    assert list(tmp_path.iterdir()) == []


def _upload_for_transaction(session, order):
    return svc.create_attachment(
        session, entity_type="order", entity_id=order.order_no, file_name="proof.txt",
        content_type="text/plain", content_base64=base64.b64encode(b"proof").decode(), user=ADMIN, allow_duplicate=True,
    )


def test_attachment_file_follows_rollback_and_commit(seeded_db, monkeypatch, tmp_path):
    monkeypatch.setattr(files, "get_settings", lambda: _Settings(str(tmp_path)))
    order = _order(seeded_db)
    seeded_db.commit()
    rolled_back = _upload_for_transaction(seeded_db, order)
    rolled_back_path = tmp_path / rolled_back.storage_key
    assert rolled_back_path.read_bytes() == b"proof"
    seeded_db.rollback()
    assert not rolled_back_path.exists()
    committed = _upload_for_transaction(seeded_db, order)
    committed_path = tmp_path / committed.storage_key
    seeded_db.commit()
    assert committed_path.read_bytes() == b"proof"
    assert committed_path != rolled_back_path


def test_attachment_savepoint_rollback_does_not_remove_outer_file(seeded_db, monkeypatch, tmp_path):
    monkeypatch.setattr(files, "get_settings", lambda: _Settings(str(tmp_path)))
    order = _order(seeded_db)
    seeded_db.commit()
    outer = _upload_for_transaction(seeded_db, order)
    outer_path = tmp_path / outer.storage_key
    nested = seeded_db.begin_nested()
    inner = _upload_for_transaction(seeded_db, order)
    inner_path = tmp_path / inner.storage_key
    nested.rollback()
    assert outer_path.exists()
    assert not inner_path.exists()
    seeded_db.commit()
    assert outer_path.exists()


def test_attachment_savepoint_commit_then_outer_rollback_removes_file(seeded_db, monkeypatch, tmp_path):
    monkeypatch.setattr(files, "get_settings", lambda: _Settings(str(tmp_path)))
    order = _order(seeded_db)
    seeded_db.commit()
    nested = seeded_db.begin_nested()
    inner = _upload_for_transaction(seeded_db, order)
    inner_path = tmp_path / inner.storage_key
    nested.commit()
    assert inner_path.exists()
    seeded_db.rollback()
    assert not inner_path.exists()


def test_attachment_session_close_without_commit_removes_file(seeded_db, monkeypatch, tmp_path):
    from sqlalchemy.orm import Session
    monkeypatch.setattr(files, "get_settings", lambda: _Settings(str(tmp_path)))
    order = _order(seeded_db)
    seeded_db.commit()
    with Session(seeded_db.get_bind()) as session:
        item = _upload_for_transaction(session, order)
        path = tmp_path / item.storage_key
        assert path.exists()
    assert not path.exists()


def test_duplicate_warning_respects_existing_attachment_visibility(seeded_db, monkeypatch, tmp_path):
    monkeypatch.setattr(files, "get_settings", lambda: _Settings(str(tmp_path)))
    other_order = _order(seeded_db, owner_id=9)
    my_order = _order(seeded_db, owner_id=2)
    _upload_for_transaction(seeded_db, other_order)
    user = _user(uid=2, perms=(PERM_ORDER_CREATE, PERM_ORDER_UPDATE))
    kwargs = dict(entity_type="order", entity_id=my_order.order_no, file_name="same.txt",
        content_type="text/plain", content_base64=base64.b64encode(b"proof").decode(), user=user)
    # An inaccessible attachment must not be disclosed by the duplicate warning.
    svc.create_attachment(seeded_db, **kwargs)
    with pytest.raises(Conflict) as error:
        svc.create_attachment(seeded_db, **kwargs)
    assert error.value.code == "DUPLICATE_ATTACHMENT"
    # An administrator can see the same content across distinct business objects.
    with pytest.raises(Conflict):
        svc.create_attachment(seeded_db, **{**kwargs, "user": ADMIN})


def test_catalog_reference_images_are_private_validated_and_deduplicated(seeded_db, monkeypatch, tmp_path):
    from io import BytesIO

    from PIL import Image
    from app.core.security import PERM_ORDER_TYPE_MANAGE
    from app.settings.field_definitions.games.game_catalog import CatalogDraft, list_entries, save_entry
    from app.settings.field_definitions.games.game_types import list_game_types
    from app.shared.games.game_knowledge import active_entries

    monkeypatch.setattr(files, "get_settings", lambda: _Settings(tmp_path))
    game, other = list_game_types(seeded_db)
    entry = save_entry(seeded_db, game.id, CatalogDraft(kind="item", name="水晶"), "pytest")
    manager = _user(perms=(PERM_ORDER_TYPE_MANAGE,))
    outsider = _user(perms=(PERM_ORDER_UPDATE, PERM_ORDER_CREATE, PERM_FINANCE_READ))
    args = dict(entity_type="game_catalog", entity_id=str(entry["id"]), file_name="sample.png",
                content_type="image/png", allow_duplicate=True)

    def upload(color):
        image = BytesIO()
        Image.new("RGB", (5, 5), color).save(image, "PNG")
        content = base64.b64encode(image.getvalue()).decode()
        return svc.create_attachment(seeded_db, user=manager, content_base64=content, **args)

    with pytest.raises(PermissionDenied):
        svc.create_attachment(seeded_db, user=outsider, content_base64="QUFB", **args)
    with pytest.raises(Validation, match="参考图"):
        svc.create_attachment(seeded_db, user=manager, content_base64="QUFB", **args)
    a, b = upload("red"), upload("blue")
    assert upload("red").id == a.id
    assert active_entries(seeded_db, game.id)[0].reference_images == [a.id, b.id]
    assert not active_entries(seeded_db, other.id)
    assert list_entries(seeded_db, game.id)[0]["reference_images"] == [a.id, b.id]
    with pytest.raises(PermissionDenied):
        reads.get_attachment(seeded_db, a.id, outsider)
    with pytest.raises(PermissionDenied):
        deletion.delete_attachment(seeded_db, a.id, user=outsider)
    deletion.delete_attachment(seeded_db, a.id, user=manager)
    assert active_entries(seeded_db)[0].reference_images == [b.id]


def test_event_attachment_requires_order_and_funding_scope(seeded_db):
    order = _order(seeded_db)
    target = access.AttachmentTarget("order_event", "event", order=order, pool_id=5)
    for reader in (_user(perms=[PERM_FINANCE_READ], pool_ids=[6], owner_scope="ALL"),
                   _user(perms=[PERM_ORDER_CREATE], pool_ids=[5])):
        with pytest.raises(NotFound):
            access.assert_visible(seeded_db, reader, target)
    access.assert_visible(seeded_db, _user(perms=[PERM_FINANCE_READ], pool_ids=[5]), target)


def test_repeat_delete_returns_original_attachment_and_one_audit(seeded_db, monkeypatch, tmp_path):
    from sqlalchemy import select
    from app.domain.foundation import AuditLog

    monkeypatch.setattr(files, "get_settings", lambda: _Settings(str(tmp_path)))
    item = _upload_for_transaction(seeded_db, _order(seeded_db))
    first = deletion.delete_attachment(seeded_db, item.id, user=ADMIN).deleted_at
    assert deletion.delete_attachment(seeded_db, item.id, user=ADMIN).deleted_at == first
    assert len(seeded_db.scalars(select(AuditLog).where(AuditLog.action == "ATTACHMENT_DELETE")).all()) == 1


def test_attachment_upload_rechecks_order_while_holding_reference(seeded_db, monkeypatch, tmp_path):
    from sqlalchemy import delete
    from app.domain.trade_models.order import Order

    monkeypatch.setattr(files, "get_settings", lambda: _Settings(str(tmp_path)))
    order = _order(seeded_db)
    original = svc.load_target

    def revert_after_read(*args, **kwargs):
        target = original(*args, **kwargs)
        seeded_db.execute(delete(Order).where(Order.id == order.id).execution_options(synchronize_session=False))
        return target

    monkeypatch.setattr(svc, "load_target", revert_after_read)
    with pytest.raises(NotFound):
        _upload_for_transaction(seeded_db, order)
    assert not list(tmp_path.iterdir())


def test_attachment_close_failure_removes_untracked_file(seeded_db, tmp_path, monkeypatch):
    """落盘关闭失败时保留原异常，清理尚未登记的文件。"""
    from unittest.mock import MagicMock

    create = files.tempfile.NamedTemporaryFile

    def failed_close(**kwargs):
        handle = create(**kwargs)
        wrapped = MagicMock(wraps=handle)
        wrapped.name = handle.name
        wrapped.__enter__.return_value = wrapped

        def close(*args):
            handle.close()
            raise OSError("flush failed")

        wrapped.__exit__.side_effect = close
        return wrapped

    monkeypatch.setattr(files, "_storage_root", lambda: tmp_path)
    monkeypatch.setattr(files.tempfile, "NamedTemporaryFile", failed_close)
    with pytest.raises(OSError, match="flush failed"):
        files.store_file(seeded_db, b"receipt")
    assert not list(tmp_path.iterdir())


def test_attachment_cleanup_errors_hide_paths_and_preserve_write_error(seeded_db, monkeypatch, tmp_path, caplog):
    """清理失败保留原写入错误，不把存储路径或业务内容写入日志。"""
    from app.settings.attachments import storage

    def fail_unlink(path, **kwargs):
        raise PermissionError(13, "private-sentinel", str(path))

    def fail_track(*args):
        raise RuntimeError("original-write-error")

    with monkeypatch.context() as patch:
        patch.setattr(files, "_storage_root", lambda: tmp_path)
        patch.setattr(files, "track_file", fail_track)
        patch.setattr(Path, "unlink", fail_unlink)
        with pytest.raises(RuntimeError, match="original-write-error"):
            files.store_file(seeded_db, b"private-sentinel")
        storage.remove_uncommitted_files(set(tmp_path.iterdir()))
    assert len(caplog.messages) == 2
    assert all("PermissionError" in message and "13" in message for message in caplog.messages)
    assert "private-sentinel" not in caplog.text and str(tmp_path) not in caplog.text
    for path in tmp_path.iterdir():
        path.unlink()
