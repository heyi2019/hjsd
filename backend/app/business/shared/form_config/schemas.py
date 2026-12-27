"""业务表单配置的请求与响应模型。"""
from __future__ import annotations

from typing import Annotated, Any, Literal

from app.core.write_revision import write_revision
from pydantic import computed_field, BaseModel, ConfigDict, Field, model_serializer, model_validator
from app.domain.form_scopes import REQUIRED_CORE_FIELDS

FlowDirection = Literal["BASE", "IN", "OUT"]


class FieldOption(BaseModel):
    value: str = ""
    label: str
    disabled: bool | None = None
    is_default: bool | None = None

    @model_serializer(mode="wrap")
    def omit_unset_disabled(self, handler: Any) -> dict[str, Any]:
        data = handler(self)
        if data.get("disabled") is None:
            data.pop("disabled", None)
        if data.get("is_default") is None:
            data.pop("is_default", None)
        return data


class FieldCondition(BaseModel):
    """条件必填条件：依赖同作用域内某个字段的取值。

    - op=eq：依赖字段值属于 values 任一 → 必填；
    - op=ne：依赖字段值不属于 values → 必填；
    - op=filled：依赖字段有值（非空字符串/非 null）→ 必填，此时 values 必须为空。
    """

    model_config = ConfigDict(extra="forbid")

    field: str = Field(min_length=1, max_length=64)
    op: str = Field(default="eq", pattern="^(eq|ne|filled)$")
    values: list[str] | None = None


class RequiredWhen(FieldCondition):
    second: FieldCondition | None = None
    join: Literal["all", "any"] = "all"
    hide_when_unmet: bool = False
    readonly_when_unmet: bool = False

    @model_serializer(mode="wrap")
    def serialize_condition(self, handler):
        data = handler(self)
        if self.second is None:
            data.pop("second", None)
            data.pop("join", None)
        if not self.readonly_when_unmet:
            data.pop("readonly_when_unmet", None)
        if not self.hide_when_unmet:
            data.pop("hide_when_unmet", None)
        return data


class InputRules(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)
    confirm_on_create: bool | None = Field(default=None, strict=True)
    column_span: int | None = Field(default=None, strict=True, ge=1, le=4)
    max_length: int | None = Field(default=None, strict=True, gt=0)
    copy_from: str | None = Field(default=None, min_length=1, max_length=64)
    hint: str | None = Field(default=None, max_length=160)
    minimum: float | None = Field(default=None, strict=True)
    maximum: float | None = Field(default=None, strict=True)

    @model_serializer(mode="wrap")
    def serialize_rules(self, handler):
        return {key: value for key, value in handler(self).items() if value is not None}


class OrderFormFieldOut(BaseModel):
    """建单表单字段配置响应。"""

    model_config = ConfigDict(from_attributes=True)

    id: int
    order_type_code: str
    field_key: str
    label: str
    field_type: str
    options: list[FieldOption] | None = None
    flow_direction: FlowDirection | None = None
    required: bool
    required_when: RequiredWhen | None = None
    is_active: bool
    sort_order: int
    locked: bool
    required_locked: bool = False
    is_custom: bool
    section: str = "EXTRA"
    # 分润保存时是否用分润选中的人回写覆盖本字段（入库/售出默认允许，运营默认不允许）。
    override_allowed: bool = True
    input_rules: InputRules | None = None
    note: str | None = None

    @model_validator(mode="after")
    def apply_core_contract(self) -> "OrderFormFieldOut":
        if self.field_key in REQUIRED_CORE_FIELDS.get(self.order_type_code, ()):
            self.required = True
            self.required_when = None
            self.is_active = True
            self.locked = True
            self.required_locked = True
        elif (self.order_type_code, self.field_key) == ("SYSORDER", "name"):
            self.required_locked = True
        return self

    @computed_field
    @property
    def revision(self) -> str:
        return write_revision(self.model_dump(mode="json", exclude={"revision"}))


class ShortcutForm(BaseModel):
    fields: list[OrderFormFieldOut]
    labels: dict[str, str]


class FormScopeOut(BaseModel):
    """表单作用域（设置页「表单」下拉清单，来自 form_scopes 注册表）。"""

    code: str
    label: str
    group: str


class OrderFormFieldCreate(BaseModel):
    """新增建单表单字段（自定义字段）。核心字段由种子锁定，不可经此创建覆盖。"""

    model_config = ConfigDict(extra="forbid")

    order_type_code: str = Field(min_length=2, max_length=16)
    field_key: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=1, max_length=128)
    field_type: str = "TEXT"
    options: list[FieldOption] | None = None
    flow_direction: FlowDirection | None = None
    required: bool = False
    required_when: RequiredWhen | None = None
    is_active: bool = True
    sort_order: int = 0
    is_custom: bool = True
    section: str = Field(default="EXTRA", pattern="^[A-Z][A-Z0-9_]{0,31}$")
    override_allowed: bool = True
    input_rules: InputRules | None = None
    note: str | None = None


class DeviceSection(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    position: int | None = Field(default=None, ge=1)
    collapsed: bool | None = None
    field_order: list[Annotated[int, Field(gt=0)]] = Field(default_factory=list, max_length=500)

    @model_validator(mode="after")
    def unique_fields(self):
        if len(self.field_order) != len(set(self.field_order)):
            raise ValueError("字段排序不能重复")
        return self


class FormLayout(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    sections: dict[Annotated[str, Field(pattern="^[A-Z][A-Z0-9_]{0,31}$")], DeviceSection] = Field(
        default_factory=dict, max_length=100,
    )


class DesktopLayout(FormLayout):
    device: Literal["pc"]
    width: Literal[520, 720, 900, 1080, 1200] | None = None
    columns: int | None = Field(default=None, ge=1, le=4)


class MobileLayout(FormLayout):
    device: Literal["h5"]
    mode: Literal["sheet", "full"] | None = None
    columns: int | None = Field(default=None, ge=1, le=2)


DeviceLayout = Annotated[DesktopLayout | MobileLayout, Field(discriminator="device")]


class DeviceLayoutChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    layout: DeviceLayout
    expected: DeviceLayout | None


class SectionLayout(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    columns: int = Field(default=2, ge=1, le=4)
    position: int | None = Field(default=None, ge=1)
    collapsed: bool = False


class SectionSnapshot(BaseModel):
    expected_labels: dict[str, str] | None = None
    expected_layouts: dict[str, SectionLayout] | None = None


class SectionLabelsSaveIn(SectionSnapshot):
    """保存某业务类型的板块标题：order_type_code 须为已注册作用域，labels 为板块键→标题。"""

    model_config = ConfigDict(extra="forbid")

    order_type_code: str = Field(min_length=2, max_length=16)
    labels: dict[str, str]
    layouts: dict[str, SectionLayout] | None = None


class SectionRenameIn(SectionSnapshot):
    model_config = ConfigDict(extra="forbid")

    order_type_code: str = Field(min_length=2, max_length=16)
    layout: SectionLayout | None = None
    from_key: str = Field(min_length=1, max_length=32)
    to_key: str = Field(min_length=1, max_length=32)
    label: str = Field(min_length=1, max_length=128)


class OrderFormFieldUpdate(BaseModel):
    """编辑建单表单字段：label/类型/选项/必填态（含条件必填）/排序/备注均可改；field_key 与 code 固定。

    required_when 语义：不传=保持不变；传 null=清除条件（回退纯选填）；传对象=设为条件必填。
    """

    model_config = ConfigDict(extra="forbid")

    label: str | None = None
    field_type: str | None = None
    options: list[FieldOption] | None = None
    expected_options: list[FieldOption] | None = None
    flow_direction: FlowDirection | None = None
    required: bool | None = None
    required_when: RequiredWhen | None = None
    sort_order: int | None = None
    section: str | None = Field(default=None, pattern="^[A-Z][A-Z0-9_]{0,31}$")
    override_allowed: bool | None = None
    input_rules: InputRules | None = None
    note: str | None = None
