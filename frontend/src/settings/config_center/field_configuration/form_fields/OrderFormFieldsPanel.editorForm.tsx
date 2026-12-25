import { HelpHint } from "@/shared/ui/HelpHint";
import { CfgGroup, CfgItem } from "../../../../shared/forms/configurable-field/items";
import { FieldConfigScope } from "../../../../shared/forms/configurable-field/context";
/** 字段编辑表单 JSX：从 useOrderFormFieldsPanelController 逐字提取（纯渲染函数，不调用 hooks）。 */
import { Checkbox, Form, Input, InputNumber, Space, Switch } from "antd";
import type { FormInstance } from "antd";
import type { ReactElement } from "react";
import { PermissionButton, PermissionGate, BusinessRegistrationForm, Select } from "../../../../shared/ui";
import { CONDITION_OP_OPTIONS, FLOW_DIRECTION_OPTIONS } from "./OrderFormFieldsPanel.fragments";
import type { OrderFormField } from "../../../../shared/api/types/forms";

type LabelOption = { value: string; label: string };

export function renderOrderFormFieldEditorForm(params: {
  form: FormInstance;
  editorFormId: string;
  mobile: boolean;
  scope: string;
  submit: (values: Record<string, unknown>) => void | Promise<void>;
  editingId: number | null;
  fixedLabelField: boolean;
  saving: boolean;
  sectionReady: boolean;
  editorFieldTypeOptions: LabelOption[];
  orderedSectionOptions: LabelOption[];
  editorSection: string | undefined;
  fieldType?: string;
  needsOptions: boolean;
  managedOptionField: boolean;
  onConfigureGameTypes?: () => void;
  onConfigureIntermediaryPlatforms?: () => void;
  onConfigurePools?: () => void;
  onConfigureCustomerSource?: () => void;
  editingField: OrderFormField | null;
  secondField?: string;
  secondOp?: string;
  secondOptions: LabelOption[];
  copyOptions: LabelOption[];
  condFieldKey: string | undefined;
  dependencyOptions: LabelOption[];
  triggerOptions: LabelOption[];
  condOp: string;
  cancelEditing: () => void;
}): ReactElement {
  const {
    form, editorFormId, scope, submit, editingId, fixedLabelField, sectionReady, saving,
    editorFieldTypeOptions, orderedSectionOptions, editorSection,
    fieldType, needsOptions, managedOptionField,
    onConfigureGameTypes, onConfigureIntermediaryPlatforms, onConfigurePools, onConfigureCustomerSource,
    secondField, secondOp, secondOptions, copyOptions,
    editingField, condFieldKey, dependencyOptions, triggerOptions, condOp, cancelEditing,
  } = params;
  const customOrder = ["HS", "TH", "DG"].includes(scope) && (!editingField || editingField.is_custom);
  const editorDisabled = !sectionReady || saving;
  const saveButton = <PermissionButton permission="field-definition.manage" type="primary" htmlType="submit"
    form={editorFormId} loading={saving} disabled={editorDisabled} aria-label={editingId === null ? "新增字段" : undefined}>
    {editingId === null ? "新增" : "保存字段"}
  </PermissionButton>;
  const cancelButton = <PermissionButton permission="field-definition.manage" onClick={cancelEditing}>取消编辑</PermissionButton>;
  return (
    <PermissionGate permission="field-definition.manage">
      <FieldConfigScope scope="SYSFIELD" active={true}><BusinessRegistrationForm
        form={form}
        id={editorFormId}
        layout="inline"
        onFinish={submit}
        disabled={editorDisabled}
        className="settings-editor"
        initialValues={{ field_type: "TEXT", sort_order: 0, section: "EXTRA" }}
      >
        {editingId === null && (
          <CfgItem alwaysActive name="field_key" label="字段键" rules={[{ required: true }, { pattern: /^[a-z][a-z0-9_]*$/, message: "仅支持小写字母与下划线，且以小写字母开头" }]}>
            <Input placeholder="按小写字母和下划线填写" disabled={editorDisabled} />
          </CfgItem>
        )}
        <CfgItem alwaysActive
          name="label"
          label="标签"
          rules={[{ required: true }]}
          labelHelp={fixedLabelField ? "系统统一术语，字段名称不可修改" : undefined}
          extra={fixedLabelField ? "系统统一术语，全站统一显示，不可改名" : undefined}
        >
          <Input placeholder="页面显示名" disabled={fixedLabelField || editorDisabled} />
        </CfgItem>
        <CfgItem name="field_type" label="类型">
          <Select options={editingField && !editingField.is_custom && ["business_proof_images", "proof_images"].includes(editingField.field_key) ? [{ label: "图片或视频", value: "TEXT" }] : editingField?.field_key === "sale_customer_link" && !editingField.is_custom ? [{ label: "关联检查", value: "TEXT" }] : editorFieldTypeOptions} className="ui-control-width-180" disabled={editingId !== null || editorDisabled} />
        </CfgItem>
        {customOrder && <>
          <Form.Item name="confirm_on_create" label={<HelpHint label="建单前复核" text="建单前复核">有值时，在创建订单前显示该字段并要求确认。</HelpHint>} valuePropName="checked">
            <Switch disabled={editorDisabled} />
          </Form.Item>
          <Form.Item name="column_span" label={<HelpHint label="字段占列" text="字段占列">最多占满当前板块的一行</HelpHint>}>
            <InputNumber min={1} max={4} precision={0} placeholder="1" />
          </Form.Item>
          <Form.Item name="input_hint" label="输入提示">
            <Input maxLength={160} placeholder="显示在控件下方" disabled={editorDisabled} />
          </Form.Item>
          {fieldType === "TEXT" && <>
            <Form.Item name="max_length" label="最多字符数">
              <InputNumber min={1} precision={0} placeholder="不限" />
            </Form.Item>
            <Form.Item name="copy_from" label={<HelpHint label="自动带入来源" text="自动带入来源">仅限自定义文本字段。手动修改或清空后停止跟随。</HelpHint>}>
              <Select allowClear showSearch optionFilterProp="label" options={copyOptions} placeholder="不带入" className="ui-control-width-180" />
            </Form.Item>
          </>}
          {fieldType === "NUMBER" && <>
            <Form.Item name="minimum" label="最小值"><InputNumber disabled={editorDisabled} /></Form.Item>
            <Form.Item name="maximum" label="最大值"><InputNumber disabled={editorDisabled} /></Form.Item>
          </>}
        </>}
        <CfgItem name="section" label="归属板块">
          <Select
            options={orderedSectionOptions}
            className="ui-control-width-160"
            classNames={{ popup: { root: "order-form-section-filter-pop" } }}
          />
        </CfgItem>
        {editorSection === "FINANCE" ? (
          <CfgItem name="flow_direction" label="资金流向性质">
            <Select allowClear placeholder="请选择资金流向性质" options={[...FLOW_DIRECTION_OPTIONS]} className="ui-control-width-160" classNames={{ popup: { root: "order-form-field-option-pop" } }} />
          </CfgItem>
        ) : null}
        {needsOptions && !managedOptionField && (
          <CfgGroup name="options" label="选项名称">
            <Form.List name="options">
              {(fields, { add, remove }) => (
                <Space direction="vertical" className="ui-control-full">
                  {fields.map(({ key, name, ...restField }) => (
                    <Space key={key} align="baseline" wrap>
                      <Form.Item {...restField} name={[name, "value"]} hidden><Input /></Form.Item>
                      <Form.Item {...restField} name={[name, "disabled"]} valuePropName="checked" hidden><Switch /></Form.Item>
                      <Form.Item {...restField} name={[name, "label"]} noStyle rules={[{ required: true, whitespace: true, message: "请输入选项名称" }]}>
                        <Input placeholder="选项名称" className="ui-control-width-200" />
                      </Form.Item>
                      {customOrder && (
                        <Form.Item name={[name, "is_default"]} valuePropName="checked" noStyle>
                          <Checkbox disabled={form.getFieldValue(["options", name, "disabled"])}
                            onChange={(event) => {
                              if (!event.target.checked) return;
                              for (const field of fields) {
                                if (field.name !== name) form.setFieldValue(["options", field.name, "is_default"], false);
                              }
                            }}>建单默认</Checkbox>
                        </Form.Item>
                      )}
                      <PermissionButton permission="field-definition.manage" danger size="small" onClick={() => remove(name)}>
                        删
                      </PermissionButton>
                    </Space>
                  ))}
                  <PermissionButton permission="field-definition.manage" onClick={() => add({ value: "", label: "" })}>
                    添加选项
                  </PermissionButton>
                </Space>
              )}
            </Form.List>
          </CfgGroup>
        )}
        {editingField?.field_key === "game_type" && onConfigureGameTypes ? (
          <Form.Item>
            <PermissionButton permission="field-definition.manage" onClick={onConfigureGameTypes}>配置游戏类型</PermissionButton>
          </Form.Item>
        ) : null}
        {editingField?.field_key === "channel_region" && onConfigureGameTypes ? (
          <Form.Item>
            <PermissionButton permission="field-definition.manage" onClick={onConfigureGameTypes}>配置游戏类型渠道／区服</PermissionButton>
          </Form.Item>
        ) : null}
        {editingField?.field_key === "intermediary_platform" && onConfigureIntermediaryPlatforms ? (
          <Form.Item>
            <PermissionButton permission="field-definition.manage" onClick={onConfigureIntermediaryPlatforms}>配置经手平台</PermissionButton>
          </Form.Item>
        ) : null}
        {editingField && ["intermediary_type", "compensation_type"].includes(editingField.field_key) && onConfigureIntermediaryPlatforms ? (
          <Form.Item>
            <PermissionButton permission="field-definition.manage" onClick={onConfigureIntermediaryPlatforms}>配置中介业务</PermissionButton>
          </Form.Item>
        ) : null}
        {(editingField?.field_key === "payment_pool_id" || (["INSTPAY", "INSTSETTLE"].includes(editingField?.order_type_code ?? "") && editingField?.field_key === "pool_id") || (["INSTCANCEL", "INVCANCEL"].includes(editingField?.order_type_code ?? "") && editingField?.field_key === "refund_pool_id")) && onConfigurePools ? (
          <Form.Item>
            <PermissionButton permission="field-definition.manage" onClick={onConfigurePools}>配置资金账户</PermissionButton>
          </Form.Item>
        ) : null}
        {editingField && ["customer_source", "dg_customer_source"].includes(editingField.field_key) && onConfigureCustomerSource ? (
          <Form.Item>
            <PermissionButton permission="field-definition.manage" onClick={onConfigureCustomerSource}>
              配置客户来源
            </PermissionButton>
          </Form.Item>
        ) : null}
        <CfgItem
          name="required"
          label="必填"
          valuePropName="checked"
          labelHelp={condFieldKey ? "已配置条件必填，二者互斥；清空依赖字段即可改回必填" : undefined}
        >
          <Switch disabled={Boolean(condFieldKey || editingField?.required_locked) || editorDisabled} />
        </CfgItem>
        {scope === "ALLOCATION" ? (
          <CfgItem
            name="override_allowed"
            label="分润保存时覆盖"
            valuePropName="checked"
            labelHelp="分润保存时是否用分润选中的人回写覆盖该操作人字段（入库/售出默认允许，运营默认不允许）"
          >
            <Switch disabled={editorDisabled} />
          </CfgItem>
        ) : null}
        <CfgItem name="cond_field" label="条件必填·依赖字段">
          <Select
            allowClear
            showSearch
            disabled={Boolean(editingField?.required_locked || (editingField && ["proof_images"].includes(editingField.field_key) && !editingField.is_custom)) || editorDisabled}
            optionFilterProp="label"
            placeholder="不启用"
            options={dependencyOptions}
            className="ui-control-width-180"
            classNames={{ popup: { root: "order-form-field-option-pop" } }}
            onChange={(value: string | undefined) => {
              if (value) {
                form.setFieldsValue({ required: false, cond_op: form.getFieldValue("cond_op") ?? "eq" });
              } else {
                // 清空依赖字段 = 取消条件必填，恢复为「必填」态（与 tooltip 文案一致，
                // 否则 required 仍停留 false，用户还需再手动点一次开关）。
                form.setFieldsValue({ required: true, cond_values: [], second_field: undefined, second_values: [], hide_when_unmet: false, readonly_when_unmet: false });
              }
            }}
          />
        </CfgItem>
        {condFieldKey ? (
          <CfgItem name="cond_op" label="条件" initialValue="eq">
            <Select options={CONDITION_OP_OPTIONS} className="ui-control-width-110" classNames={{ popup: { root: "order-form-field-option-pop" } }} />
          </CfgItem>
        ) : null}
        {condFieldKey && customOrder && <>
          <Form.Item name="hide_when_unmet" valuePropName="checked">
            <Checkbox disabled={editorDisabled} onChange={(e) => {
              if (e.target.checked) form.setFieldValue("readonly_when_unmet", false);
            }}>建单时条件不满足则隐藏</Checkbox>
          </Form.Item>
          <Form.Item name="readonly_when_unmet" valuePropName="checked">
            <Checkbox disabled={editorDisabled} onChange={(e) => {
              if (e.target.checked) form.setFieldValue("hide_when_unmet", false);
            }}>建单时条件不满足则只读（不提交）</Checkbox>
          </Form.Item>
        </>}
        {condFieldKey && condOp !== "filled" ? (
          <CfgItem name="cond_values" label="触发值">
            <Select
              mode="tags"
              optionFilterProp="label"
              options={triggerOptions}
              placeholder="选值或输入后回车"
              className="ui-control-width-200"
              classNames={{ popup: { root: "order-form-field-option-pop" } }}
            />
          </CfgItem>
        ) : null}
        {condFieldKey && customOrder && <>
          <Form.Item name="second_field" label="第二条件·依赖字段">
            <Select allowClear showSearch optionFilterProp="label" options={dependencyOptions} placeholder="不启用"
              onChange={() => form.setFieldsValue({ second_values: [], second_op: "filled" })} className="ui-control-width-180" />
          </Form.Item>
          {secondField && <>
            <Form.Item name="second_op" label="第二条件" initialValue="filled">
              <Select options={CONDITION_OP_OPTIONS} className="ui-control-width-110" />
            </Form.Item>
            {secondOp !== "filled" && <Form.Item name="second_values" label="第二触发值">
              <Select mode="tags" optionFilterProp="label" options={secondOptions} className="ui-control-width-200" />
            </Form.Item>}
            <Form.Item name="condition_join" label="组合方式" initialValue="all">
              <Select options={[{ label: "全部满足", value: "all" }, { label: "任一满足", value: "any" }]} />
            </Form.Item>
          </>}
        </>}
        <CfgItem name="sort_order" label="排序"><InputNumber min={0} className="ui-control-width-90" /></CfgItem>
        {params.mobile || editingId === null ? <>
          <Form.Item>{saveButton}</Form.Item>
          {editingId !== null && <Form.Item>{cancelButton}</Form.Item>}
        </> : <div className="order-form-fields__actions">{cancelButton}{saveButton}</div>}
      </BusinessRegistrationForm></FieldConfigScope>
    </PermissionGate>
  );

}
