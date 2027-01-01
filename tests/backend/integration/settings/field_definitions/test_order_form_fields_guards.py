"""FORM-01 tests/backend/test_order_form_fields：建单表单字段配置 CRUD + 护栏。

覆盖：
- 服务层：新增/列出（按 code、含/不含停用）/编辑/启用停用/删除；
- 护栏：核心字段(locked)禁止删除、重复键冲突、字段类型/选项/键名校验；
- 路由层：5 个端点 + 权限（viewer 403）。

建单表单字段表由 create_all 落地（测试不走迁移），故用例自行造数，
不依赖 0002 迁移的种子。
"""
from __future__ import annotations

import pytest
from sqlalchemy import select

from app.core.errors import Validation
from app.domain.options import OptionSet
from app.domain.trade_models.form_config import OrderFormField, OrderFormSectionLabel
import app.business.shared.form_config.form_field_admin_ops.list as field_list
import app.business.shared.form_config.form_field_admin_ops.writes as field_writes
import app.business.shared.form_config.form_field_admin_ops.lifecycle as field_lifecycle
import app.business.shared.form_config.section_labels as sections
from app.business.shared.form_config.schemas import OrderFormFieldCreate, SectionLabelsSaveIn
from app.shared.forms.form_field_rules import validate_compensation_required, validate_form_extra
from app.settings.field_definitions.catalog_seed import seed_catalog


# --------------------------------------------------------------------------- #
# 服务层
# --------------------------------------------------------------------------- #

@pytest.mark.parametrize("scope", ["HS", "TH"])
def test_purchase_pool_remains_required_for_legacy_optional_settings(seeded_client, seeded_db, headers, scope):
    from app.business.orders.creation.create_schema import OrderCreate
    from pydantic import ValidationError

    seed_catalog(seeded_db, actor="pytest")
    row = seeded_db.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == scope, OrderFormField.field_key == "payment_pool_id",
    ))
    row.required = row.is_active = False
    row.required_when = {"field": "game_type", "op": "filled", "values": None}
    seeded_db.commit()
    result = seeded_client.get("/api/order-form-fields", headers=headers,
                               params={"order_type_code": scope, "include_inactive": False})
    assert result.status_code == 200, result.text
    pools = [field for field in result.json() if field["field_key"] == "payment_pool_id"]
    assert len(pools) == 1
    pool = pools[0]
    assert pool["required_locked"] and pool["required"] and pool["is_active"] and pool["locked"]
    assert pool["required_when"] is None
    url = f"/api/order-form-fields/{row.id}"
    for patch in ({"required": False}, {"required_when": {"field": "game_type", "op": "filled"}}):
        assert seeded_client.patch(url, headers=headers, json=patch).status_code == 422
    assert seeded_client.patch(f"{url}/active", headers=headers, params={"active": False}).status_code == 422
    updated = seeded_client.patch(url, headers=headers, json={"sort_order": 73})
    assert updated.status_code == 200, updated.text
    seeded_db.refresh(row)
    assert row.required and row.is_active and row.locked and row.required_when is None

    with pytest.raises(ValidationError, match="initial_buy.pool_id"):
        OrderCreate.model_validate({"order_type": scope, "trade_date": "2026-01-01",
                                    "initial_buy": {"amount": "100.00", "occurred_on": "2026-01-01"}})


@pytest.mark.parametrize(("scope", "key"), [("TH", "supplier_source"), ("INSTFOLLOW", "result")])
def test_runtime_choices_allow_sorting_but_reject_manual_options(seeded_client, seeded_db, headers, scope, key):
    seed_catalog(seeded_db, actor="pytest")
    row = seeded_db.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == scope, OrderFormField.field_key == key,
    ))
    seeded_db.commit()
    url = f"/api/order-form-fields/{row.id}"
    updated = seeded_client.patch(url, headers=headers, json={"sort_order": 73})
    assert updated.status_code == 200, updated.text
    assert updated.json()["sort_order"] == 73 and not updated.json()["options"]
    invalid = seeded_client.patch(url, headers=headers, json={"options": [{"value": "", "label": "手填值"}]})
    assert invalid.status_code == 422 and "由业务提供" in invalid.text


def _seed_dependency(seeded_db, *, code: str = "HS", key: str = "src_pick") -> OrderFormField:
    row = field_writes.create_order_form_field(
        seeded_db,
        order_type_code=code,
        field_key=key,
        label="来源选择",
        actor="admin",
        field_type="SELECT",
        options=[{"value": "其他", "label": "其他"}, {"value": "微信", "label": "微信"}],
    )
    seeded_db.commit()
    return row

def _seed_conditional_pair(seeded_db) -> tuple[OrderFormField, OrderFormField]:
    """建依赖字段 + 条件字段（依赖前者等于「其他」）。"""
    dep = field_writes.create_order_form_field(
        seeded_db,
        order_type_code="HS",
        field_key="dep_src",
        label="来源X",
        actor="admin",
        field_type="SELECT",
        options=[{"value": "其他", "label": "其他"}, {"value": "微信", "label": "微信"}],
    )
    cond = field_writes.create_order_form_field(
        seeded_db,
        order_type_code="HS",
        field_key="dep_other",
        label="其他来源X",
        actor="admin",
        required_when={"field": "dep_src", "op": "eq", "values": ["其他"]},
    )
    seeded_db.commit()
    return dep, cond

def test_delete_rejected_when_dependent(seeded_db):
    dep, cond = _seed_conditional_pair(seeded_db)
    with pytest.raises(Validation) as exc:
        field_lifecycle.delete_order_form_field(seeded_db, dep.id, actor="admin")
    assert "无法删除" in str(exc.value)
    assert exc.value.details["field_key"] == "dep_src"
    field_lifecycle.delete_order_form_field(seeded_db, cond.id, actor="admin")
    seeded_db.commit()
    assert seeded_db.get(OrderFormField, cond.id) is None
    field_lifecycle.delete_order_form_field(seeded_db, dep.id, actor="admin")
    seeded_db.commit()
    assert seeded_db.get(OrderFormField, dep.id) is None


def test_dependent_check_is_scoped_by_order_type(seeded_db):
    """别的业务类型下同名 key 的条件不应干扰本作用域的停用。"""
    _dep, _cond = _seed_conditional_pair(seeded_db)
    # TH 作用域建一个自己的字段，key 相同但不引用 HS 的字段
    other = field_writes.create_order_form_field(
        seeded_db, order_type_code="TH", field_key="dep_src", label="来源Y", actor="admin"
    )
    seeded_db.commit()
    updated = field_lifecycle.set_order_form_field_active(seeded_db, other.id, False, actor="admin")
    seeded_db.commit()
    assert updated.is_active is False

def test_router_rejects_deactivate_dependent(seeded_client, headers):
    dep = seeded_client.post(
        "/api/order-form-fields",
        headers=headers,
        json=OrderFormFieldCreate(
            order_type_code="HS", field_key="rt_dep", label="路由依赖", field_type="TEXT"
        ).model_dump(mode="json"),
    ).json()
    seeded_client.post(
        "/api/order-form-fields",
        headers=headers,
        json=OrderFormFieldCreate(
            order_type_code="HS",
            field_key="rt_dep_child",
            label="路由子字段",
            required_when={"field": "rt_dep", "op": "filled"},
        ).model_dump(mode="json"),
    )
    blocked = seeded_client.patch(
        f"/api/order-form-fields/{dep['id']}/active?active=false", headers=headers
    )
    assert blocked.status_code == 422, blocked.text
    body = blocked.json()
    # 422 必须来自依赖防护（而非 schema 拒收字段）
    assert "路由子字段" in body["message"]
    assert body["details"]["dependents"] == ["路由子字段"]

    listing = seeded_client.get("/api/order-form-fields", headers=headers, params={"order_type_code": "HS"})
    assert next(item for item in listing.json() if item["id"] == dep["id"])["is_active"] is True

    # 启用方向不受限
    enabled = seeded_client.patch(
        f"/api/order-form-fields/{dep['id']}/active?active=true", headers=headers
    )
    assert enabled.status_code == 200, enabled.text

def test_rename_every_configurable_field_updates_references(seeded_db):
    """防回归（用户质疑「改名后引用处是否更新」的实证）：

    造一组覆盖**全部字段类型 + 条件依赖网**的字段，对每个字段改名，断言：
    ① 改名落库且 field_key 不变 → 所有按 key 的引用天然存活；
    ② 重新拉取配置（复刻前端 fieldLabel(config,key) 的输入）拿到新名；
    ③ 被本字段引用的条件，其展示依赖标签解析到新名
       （复刻前端面板 OrderFormFieldsPanel 行188：
        rows.find(i => i.field_key === dep.required_when.field)?.label）。
    """
    # —— 造数：核心锁定 / 自定义 / SELECT(静态·动态空选项) / MULTI_SELECT(动态) / 依赖网 ——
    # 锁定字段（locked）服务层固定为 False，故直接建 ORM 对象（与既有动态字段测试一致）
    seeded_db.add(OrderFormField(
        order_type_code="HS", field_key="game_type", label="游戏类型",
        field_type="SELECT", options=None, locked=True, is_active=True,
        required=False, is_custom=False,
    ))
    seeded_db.add(OrderFormField(
        order_type_code="HS", field_key="buyer", label="买家",
        field_type="TEXT", locked=True, is_active=True,
        required=False, is_custom=False,
    ))
    field_writes.create_order_form_field(seeded_db, order_type_code="HS", field_key="pay_method",
        label="支付方式", actor="admin", field_type="SELECT",
        options=[{"value": "微信", "label": "微信"}, {"value": "支付宝", "label": "支付宝"}])
    # 动态 MULTI_SELECT（options 为空，运行时由主数据填充）同样以 ORM 直接建
    seeded_db.add(OrderFormField(
        order_type_code="HS", field_key="custom_tag", label="自定义标签",
        field_type="MULTI_SELECT", options=None, locked=True, is_active=True,
        required=False, is_custom=False,
    ))
    # 条件依赖：pay_method==微信 → custom_tag 必填；buyer 有值 → game_type 必填
    field_writes.create_order_form_field(seeded_db, order_type_code="HS", field_key="pm_other",
        label="渠道备注", actor="admin",
        required_when={"field": "pay_method", "op": "eq", "values": ["微信"]})
    field_writes.create_order_form_field(seeded_db, order_type_code="HS", field_key="gt_note",
        label="游戏备注", actor="admin", required_when={"field": "buyer", "op": "filled"})
    seeded_db.commit()

    all_rows = field_list.list_order_form_fields(seeded_db, order_type_code="HS", include_inactive=True)
    assert len(all_rows) == 6

    # 计算每个字段被哪些条件引用（按 field_key，同作用域）
    references: dict[str, list[str]] = {}
    for r in all_rows:
        dep = (r.required_when or {}).get("field") if isinstance(r.required_when, dict) else None
        if dep:
            references.setdefault(dep, []).append(r.field_key)

    renamed = 0
    for row in all_rows:
        new_label = f"{row.label}·改名"
        field_writes.update_order_form_field(seeded_db, row.id, actor="admin", label=new_label)
        seeded_db.commit()

        # 复刻前端：重新拉取配置并建 map（fieldLabel 以 field_key 为键）
        fresh = field_list.list_order_form_fields(seeded_db, order_type_code="HS")
        config_by_key = {r.field_key: r for r in fresh}

        # ① 自身 label 落库 + key 不变
        assert config_by_key[row.field_key].label == new_label
        assert config_by_key[row.field_key].field_key == row.field_key

        # ② 被本字段引用的条件，其展示依赖标签解析到新名
        for dependent_key in references.get(row.field_key, []):
            dep = config_by_key[dependent_key]
            resolved = config_by_key.get((dep.required_when or {}).get("field"))
            assert resolved is not None, f"条件引用断裂：{dependent_key} → {dep.required_when}"
            assert resolved.label == new_label
        renamed += 1

    assert renamed == 6

    # 改名后整表再校验：没有任何条件引用指向不存在的字段（无悬空引用）
    final = field_list.list_order_form_fields(seeded_db, order_type_code="HS")
    keys = {r.field_key for r in final}
    for r in final:
        dep = (r.required_when or {}).get("field") if isinstance(r.required_when, dict) else None
        assert dep is None or dep in keys, f"悬空引用：{r.field_key} → {dep}"

def test_update_rejects_field_type_change(seeded_db):
    """字段类型创建后固定，禁止变更；历史 form_extra 值（字符串 vs 数组、类型语义）依赖类型。"""
    field = field_writes.create_order_form_field(
        seeded_db, order_type_code="HS", field_key="ty_text", label="类型探针",
        actor="admin", field_type="TEXT",
    )
    seeded_db.commit()  # 确保持久化，跨 fixture 事务配置稳定
    with pytest.raises(Validation):
        field_writes.update_order_form_field(seeded_db, field.id, actor="admin", field_type="NUMBER")
    seeded_db.rollback()
    # 回传与原类型相同不拦截（编辑弹窗会回传原类型）
    field_writes.update_order_form_field(seeded_db, field.id, actor="admin", field_type="TEXT")
    seeded_db.commit()
    assert seeded_db.get(OrderFormField, field.id).field_type == "TEXT"

def test_set_active_rejects_locked_field(seeded_db):
    """核心字段(locked)不可停用：前端硬编码 Section 不读 is_active，停用将导致状态矛盾。"""
    locked = OrderFormField(
        order_type_code="HS", field_key="ty_locked", label="锁字探针",
        field_type="TEXT", locked=True, is_active=True, is_custom=False,
    )
    seeded_db.add(locked)
    seeded_db.commit()
    with pytest.raises(Validation):
        field_lifecycle.set_order_form_field_active(seeded_db, locked.id, False, actor="admin")
    seeded_db.rollback()
    # 启用锁定字段不拦截
    field_lifecycle.set_order_form_field_active(seeded_db, locked.id, True, actor="admin")
    seeded_db.commit()
    assert seeded_db.get(OrderFormField, locked.id).is_active is True

def test_section_rename_rolls_back_field_updates(seeded_db, monkeypatch):
    field = field_writes.create_order_form_field(
        seeded_db, order_type_code="TH", field_key="rollback_section", label="回滚字段",
        section="CUSTOM_OLD", note="保留备注", actor="admin",
    )
    sections.save_section_labels(seeded_db, order_type_code="TH", labels={"CUSTOM_OLD": "原板块"}, actor="admin")
    seeded_db.flush()

    def fail_after_fields(*_args, **_kwargs):
        assert field.section == "CUSTOM_NEW"
        raise RuntimeError("模拟标题写入失败")

    monkeypatch.setattr("app.business.shared.form_config.section_labels.save_section_labels", fail_after_fields)
    with pytest.raises(RuntimeError, match="模拟标题写入失败"):
        with seeded_db.begin_nested():
            sections.rename_form_section(
                seeded_db, order_type_code="TH", from_key="CUSTOM_OLD",
                to_key="CUSTOM_NEW", label="新板块", actor="admin",
            )
    seeded_db.refresh(field)
    assert field.section == "CUSTOM_OLD" and field.note == "保留备注"
    assert sections.get_section_labels(seeded_db, order_type_code="TH")["CUSTOM_OLD"] == "原板块"

def test_reset_section_label_preserves_other_order_types(seeded_db):
    """板块标题按业务类型隔离：TH 的改名不影响 DG。"""
    sections.save_section_labels(seeded_db, order_type_code="HS", labels={"FINANCE": "资金明细改"}, actor="admin")
    sections.save_section_labels(seeded_db, order_type_code="TH", labels={"FINANCE": "T"}, actor="admin")
    sections.save_section_labels(seeded_db, order_type_code="DG", labels={"FINANCE": "D"}, actor="admin")
    seeded_db.commit()
    assert sections.get_section_labels(seeded_db, order_type_code="TH") == {"FINANCE": "T"}
    assert sections.get_section_labels(seeded_db, order_type_code="DG") == {"FINANCE": "D"}
    assert sections.get_section_labels(seeded_db, order_type_code="HS") == {"FINANCE": "资金明细改"}

    # 传空串 → 恢复默认
    sections.save_section_labels(seeded_db, order_type_code="HS", labels={"FINANCE": ""}, actor="admin")
    seeded_db.commit()
    assert sections.get_section_labels(seeded_db, order_type_code="HS") == {}
    # 物理行已删除
    rows = seeded_db.scalars(
        select(OrderFormSectionLabel).where(OrderFormSectionLabel.order_type_code == "HS")
    ).all()
    assert len(rows) == 0
    assert sections.get_section_labels(seeded_db, order_type_code="TH") == {"FINANCE": "T"}
    assert sections.get_section_labels(seeded_db, order_type_code="DG") == {"FINANCE": "D"}

@pytest.mark.parametrize(
    "fields, message",
    [
        pytest.param({'order_type_code': 'HS@', 'labels': {'FINANCE': 'x'}}, None, id="bad-code"),
        pytest.param({'order_type_code': 'ZZ', 'labels': {'FINANCE': '资金'}}, '未按注册表登记', id="unregistered-scope"),
    ],
)
def test_section_labels_require_registered_order_type(seeded_db, fields, message):
    with pytest.raises(Validation, match=message):
        sections.save_section_labels(
            seeded_db,
            actor='admin',
            **fields,
        )

def test_router_section_labels_roundtrip(seeded_client, seeded_db, headers):
    """保存多个标题后回读，重命名只更新当前作用域，冲突时保留原值。"""
    base = seeded_client.get(
        "/api/order-form-fields/section-labels", headers=headers,
        params={"order_type_code": "TH"},
    )
    assert base.status_code == 200, base.text
    assert base.json() == {}

    labels = {"FINANCE": "资金明细改名", "PARTICIPANT": "供货方信息改"}
    saved = seeded_client.put(
        "/api/order-form-fields/section-labels", headers=headers,
        json=SectionLabelsSaveIn(
            order_type_code="TH", labels=labels
        ).model_dump(mode="json"),
    )
    assert saved.status_code == 200, saved.text
    assert saved.json() == labels

    reread = seeded_client.get(
        "/api/order-form-fields/section-labels", headers=headers,
        params={"order_type_code": "TH"},
    )
    assert reread.json() == labels

    first = field_writes.create_order_form_field(
        seeded_db, order_type_code="TH", field_key="section_first", label="第一项",
        section="CUSTOM_OLD", note="原字段备注", actor="admin",
    )
    second = field_writes.create_order_form_field(
        seeded_db, order_type_code="TH", field_key="section_second", label="第二项",
        section="CUSTOM_OLD", actor="admin",
    )
    other_scope = field_writes.create_order_form_field(
        seeded_db, order_type_code="HS", field_key="section_other", label="其他表单",
        section="CUSTOM_OLD", actor="admin",
    )
    sections.save_section_labels(seeded_db, order_type_code="TH", labels={"CUSTOM_OLD": "原板块"}, actor="admin")
    long_section_key = "CUSTOM_" + "A" * 25  # 规则允许的 32 位板块键
    renamed = seeded_client.post(
        "/api/order-form-fields/section-labels/rename", headers=headers,
        json={"order_type_code": "TH", "from_key": "CUSTOM_OLD", "to_key": long_section_key, "label": "新板块"},
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json() == {**labels, long_section_key: "新板块"}
    seeded_db.refresh(first)
    seeded_db.refresh(second)
    seeded_db.refresh(other_scope)
    assert (first.section, first.note, second.section, other_scope.section) == (
        long_section_key, "原字段备注", long_section_key, "CUSTOM_OLD",
    )

    conflict = seeded_client.post(
        "/api/order-form-fields/section-labels/rename", headers=headers,
        json={"order_type_code": "TH", "from_key": long_section_key, "to_key": "FINANCE", "label": "重复板块"},
    )
    assert conflict.status_code in (409, 422), conflict.text
    seeded_db.refresh(first)
    assert first.section == long_section_key and first.note == "原字段备注"

def test_router_section_labels_requires_auth(seeded_client):
    resp = seeded_client.put(
        "/api/order-form-fields/section-labels",
        json=SectionLabelsSaveIn(order_type_code="TH", labels={"FINANCE": "x"}).model_dump(mode="json"),
    )
    assert resp.status_code in (401, 403)

@pytest.mark.parametrize("scope, key", [("TH", "bad key"), ("HS", "bad key!"), ("HS", "finance")])
def test_router_section_labels_rejects_bad_section_key(seeded_client, seeded_db, headers, scope, key):
    before = sections.get_section_labels(seeded_db, order_type_code=scope)
    resp = seeded_client.put(
        "/api/order-form-fields/section-labels", headers=headers,
        json={"order_type_code": scope, "labels": {"FINANCE": "暂存", key: "x"}},
    )
    assert resp.status_code == 422, resp.text
    assert "字段归属板块键不合法" in resp.json()["message"]
    assert sections.get_section_labels(seeded_db, order_type_code=scope) == before

def test_required_when_rejects_inactive_dependency(seeded_db):
    """条件必填不得依赖已停用字段（写入时即拒绝，避免静默失效）。"""
    field_writes.create_order_form_field(
        seeded_db, order_type_code="HS", field_key="dep_inactive", label="已停用来源",
        actor="admin", field_type="SELECT",
        options=[{"value": "其他", "label": "其他"}],
    )
    seeded_db.commit()
    field_lifecycle.set_order_form_field_active(seeded_db,
        seeded_db.scalar(
            select(OrderFormField).where(
                OrderFormField.order_type_code == "HS",
                OrderFormField.field_key == "dep_inactive",
            )
        ).id,
        False, actor="admin",
    )
    seeded_db.commit()
    with pytest.raises(Validation, match="不存在或已停用"):
        field_writes.create_order_form_field(
            seeded_db, order_type_code="HS", field_key="cond_on_inactive", label="条件字段",
            actor="admin",
            required_when={"field": "dep_inactive", "op": "eq", "values": ["其他"]},
        )



def test_delete_allowed_when_dependent_inactive(seeded_db):
    """已停用的依赖者不再拦截被依赖字段的删除。"""
    dep, cond = _seed_conditional_pair(seeded_db)
    field_lifecycle.set_order_form_field_active(seeded_db, cond.id, False, actor="admin")
    seeded_db.commit()
    field_lifecycle.delete_order_form_field(seeded_db, dep.id, actor="admin")
    seeded_db.commit()
    assert seeded_db.get(OrderFormField, dep.id) is None


def test_reenable_rejected_when_dependency_inactive(seeded_db):
    """重新启用时若条件必填依赖已被停用，则拒绝启用，防悬空依赖静默失效。"""
    dep, cond = _seed_conditional_pair(seeded_db)
    # 先停用条件字段，再停用其依赖（此时依赖已不被拦，因 cond 已失效）
    field_lifecycle.set_order_form_field_active(seeded_db, cond.id, False, actor="admin")
    seeded_db.commit()
    assert cond.is_active is False
    field_lifecycle.set_order_form_field_active(seeded_db, dep.id, False, actor="admin")
    seeded_db.commit()
    assert dep.is_active is False
    # 重新启用 cond：其依赖 dep 已停用，应拒绝
    with pytest.raises(Validation, match="不存在或已停用"):
        field_lifecycle.set_order_form_field_active(seeded_db, cond.id, True, actor="admin")


def test_section_labels_accepts_registered_scope(seeded_db):
    """已注册作用域（含非建单的订单操作作用域）仍可正常保存板块标题。"""
    saved = sections.save_section_labels(
        seeded_db, order_type_code="INVEDIT", labels={"FINANCE": "编辑页资金"}, actor="admin",
    )
    seeded_db.commit()
    assert saved == {"FINANCE": "编辑页资金"}


@pytest.mark.parametrize("scope", ["ORDEREDIT", "FUNDFLOW", "FUNDREVERSE", "FUNDREPAIR"])
def test_retired_form_config_cannot_be_read_or_changed(seeded_db, scope):
    """旧配置不可读取或继续更改。"""
    row = OrderFormField(order_type_code=scope, field_key="legacy_note", label="旧字段",
                         field_type="TEXT", is_custom=True, is_active=True,
                         created_by="pytest", updated_by="pytest")
    seeded_db.add(row)
    seeded_db.flush()
    with pytest.raises(Validation, match="已停用"):
        field_list.list_order_form_fields(seeded_db, order_type_code=scope)
    with pytest.raises(Validation, match="已停用"):
        sections.get_section_labels(seeded_db, order_type_code=scope)
    actions = [
        lambda: field_writes.create_order_form_field(seeded_db, order_type_code=scope, field_key="new_field", label="新字段", actor="admin"),
        lambda: field_writes.update_order_form_field(seeded_db, row.id, label="新名称", actor="admin"),
        lambda: field_lifecycle.set_order_form_field_active(seeded_db, row.id, False, actor="admin"),
        lambda: field_lifecycle.delete_order_form_field(seeded_db, row.id, actor="admin"),
        lambda: sections.save_section_labels(seeded_db, order_type_code=scope, labels={"EXTRA": "旧板块"}, actor="admin"),
        lambda: sections.rename_form_section(seeded_db, order_type_code=scope, from_key="EXTRA", to_key="OTHER", label="旧板块", actor="admin"),
    ]
    for action in actions:
        with pytest.raises(Validation, match="已停用"):
            action()


def test_validate_form_extra_enforces_preset_conditional(seeded_db):
    """预置字段（is_custom=False）的条件必填也须后端强制（此前仅前端拦截，API 直连可绕过）。"""
    seeded_db.add(OrderFormField(
        order_type_code="HS", field_key="it_type", label="中介类型",
        field_type="SELECT", options=[{"value": "baopei", "label": "包赔"}],
        locked=True, is_active=True, required=False, is_custom=False,
    ))
    seeded_db.add(OrderFormField(
        order_type_code="HS", field_key="comp_type", label="包赔类型",
        field_type="SELECT", options=[{"value": "a", "label": "A"}],
        locked=True, is_active=True, required=False, is_custom=False,
        required_when={"field": "it_type", "op": "eq", "values": ["baopei"]},
    ))
    seeded_db.commit()

    # 依赖命中但条件字段缺值 → 必填拦截
    with pytest.raises(Validation, match="必填"):
        validate_form_extra(seeded_db, order_type_code="HS", values={"it_type": "baopei"})

    # 依赖命中且条件字段有值 → 通过
    assert validate_form_extra(
        seeded_db, order_type_code="HS",
        values={"it_type": "baopei", "comp_type": "a"},
    ) == {"it_type": "baopei", "comp_type": "a"}

    # 依赖未命中 → 通过（条件字段缺值也不拦）
    assert validate_form_extra(
        seeded_db, order_type_code="HS", values={"it_type": "weixin"},
    ) == {"it_type": "weixin"}


def test_validate_form_extra_ignores_json_null_preset(seeded_db):
    """JSON null 脏数据的预置字段不被误判为条件必填（反序列化为 None，isinstance 过滤）。"""
    seeded_db.add(OrderFormField(
        order_type_code="HS", field_key="legacy_preset", label="旧预置字段",
        field_type="TEXT", locked=True, is_active=True, required=False, is_custom=False,
        required_when=None,
    ))
    seeded_db.commit()
    # 该字段缺值也不应被当作条件必填拦截（无 required_when）
    assert validate_form_extra(
        seeded_db, order_type_code="HS", values={"other": "x"},
    ) == {"other": "x"}


def test_validate_compensation_required_follows_behavior(seeded_db):
    """「包赔类型必填」按 COMPENSATION behavior 判断，与前端 compensationEnabled 同源。

    漂移根源：required_when 钉死 value 编码（intermediary_type_01），而 behavior 是语义。
    现后端按字典 COMPENSATION 标记判断，不再依赖 required_when 钉死 value。
    """
    seeded_db.add(OptionSet(
        code="INTERMEDIARY_TYPE", label="中介类型", group="BUSINESS", editable=True,
        options=[
            {"value": "intermediary_type_01", "label": "包赔", "behavior": "COMPENSATION"},
            {"value": "intermediary_type_02", "label": "普中"},
        ],
    ))
    seeded_db.commit()

    # 包赔（COMPENSATION）且缺 compensation_type → 必填拦截
    with pytest.raises(Validation, match="包赔类型"):
        validate_compensation_required(seeded_db, values={"intermediary_type": "intermediary_type_01"})

    # 包赔且有 compensation_type → 通过
    validate_compensation_required(
        seeded_db,
        values={"intermediary_type": "intermediary_type_01", "compensation_type": "a"},
    )

    # 非包赔（无 COMPENSATION behavior）→ 不触发（即便缺 compensation_type）
    validate_compensation_required(seeded_db, values={"intermediary_type": "intermediary_type_02"})

    # 未选中介类型 → 不触发
    validate_compensation_required(seeded_db, values={})


def test_section_rename_batches_field_audits(seeded_db):
    """板块改名批量写入字段审计，仍可按字段追溯原板块和新板块。"""
    from sqlalchemy import event
    from app.domain.foundation import AuditLog

    for key in ("batch_first", "batch_second"):
        seeded_db.add(OrderFormField(order_type_code="HS", field_key=key, label=key,
                                     field_type="TEXT", section="BATCH_OLD", is_custom=True))
    seeded_db.flush()
    writes = []

    def capture(conn, cursor, statement, parameters, context, executemany):
        if statement.lower().startswith("insert into audit_logs"):
            writes.append(statement)

    conn = seeded_db.connection()
    event.listen(conn, "before_cursor_execute", capture)
    try:
        sections.rename_form_section(seeded_db, order_type_code="HS", from_key="BATCH_OLD",
                                     to_key="BATCH_NEW", label="新板块", actor="batch_test")
    finally:
        event.remove(conn, "before_cursor_execute", capture)
    audits = seeded_db.scalars(select(AuditLog).where(
        AuditLog.entity_type == "order_form_field", AuditLog.actor == "batch_test"
    ).order_by(AuditLog.id)).all()
    assert [row.entity_id for row in audits] == ["HS.batch_first", "HS.batch_second"]
    assert all(row.before_json == {"section": "BATCH_OLD"}
               and row.after_json == {"section": "BATCH_NEW"} for row in audits)
    assert len(writes) == 2
