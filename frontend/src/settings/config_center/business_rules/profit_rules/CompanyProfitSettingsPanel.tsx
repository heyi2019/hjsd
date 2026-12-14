import { Alert, Card, Form, InputNumber, List, Space } from "antd";
import { useCallback, useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { profitAllocationApi } from "../../../../shared/api/profitAllocation.api";
import type { ProfitRule, ProfitRuleInput } from "../../../../shared/api/types/profitAllocation";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { BusinessRegistrationForm, DateField, dateValueFromEvent, dateValueProps, ErrorBanner, HelpHint, PermissionButton, PermissionGate, Select } from "../../../../shared/ui";
import { appMessage } from "../../../../shared/ui/appFeedback";
import "./CompanyProfitSettingsPanel.css";
import { ProfitStartDateSettings } from "./ProfitStartDateSettings";

type Values = {
  rule_type: ProfitRule["rule_type"];
  starts_on?: string;
  ends_on?: string;
  profit_rate?: number;
  loss_rate?: number;
};

export function CompanyProfitSettingsPanel() {
  const [form] = Form.useForm<Values>();
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [snapshot, setSnapshot] = useState<ProfitRuleInput | null>(null);
  const [editorStale, setEditorStale] = useState(false);
  const [mutationError, setMutationError] = useState<NormalizedError | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const load = useCallback(() => profitAllocationApi.rules(), []);
  const { data, loading, error: loadError, reload } = useSettingsResource(load);
  const editor = useRef<HTMLDivElement>(null);
  const { triggerId } = useInlineEditorFocus(useH5Viewport(), editing === null ? null : String(editing), loading || saving, editor);
  const ruleType = Form.useWatch("rule_type", form);
  const needsReload = mutationError?.code === "VERSION_CONFLICT";
  const startEditing = (rule?: ProfitRule) => {
    if (inFlight.current || needsReload) return;
    setMutationError(null);
    setEditorStale(false);
    setEditing(rule?.id ?? "new");
    setSnapshot(rule ? { rule_type: rule.rule_type, starts_on: rule.starts_on, ends_on: rule.ends_on, profit_rate: rule.profit_rate, loss_rate: rule.loss_rate } : null);
    form.setFieldsValue({
      rule_type: rule?.rule_type ?? "profit_allocation_rule_02",
      starts_on: rule?.starts_on ?? "",
      ends_on: rule?.ends_on ?? "",
      profit_rate: rule?.profit_rate == null ? 40 : Number(rule.profit_rate),
      loss_rate: rule?.loss_rate == null ? 50 : Number(rule.loss_rate),
    });
  };
  const save = async (values: Values) => {
    if (inFlight.current || editing === null || editorStale || (editing !== "new" && !snapshot)) return;
    const payload: ProfitRuleInput = {
      rule_type: values.rule_type,
      starts_on: values.starts_on || null,
      ends_on: values.ends_on || null,
      profit_rate: values.rule_type === "profit_allocation_rule_02" ? String(values.profit_rate) : null,
      loss_rate: values.rule_type === "profit_allocation_rule_02" ? String(values.loss_rate) : null,
    };
    inFlight.current = true;
    setSaving(true);
    try {
      if (editing === "new") await profitAllocationApi.createRule(payload);
      else await profitAllocationApi.updateRule(editing, payload, snapshot!);
      setMutationError(null);
      await reload();
      setEditing(null);
      appMessage.success("分润规则已保存");
    } catch (cause) { const normalized = normalizeError(cause); setMutationError(normalized); if (normalized.code === "VERSION_CONFLICT") setEditorStale(true); }
    finally { inFlight.current = false; setSaving(false); }
  };
  return <Card className="glass company-profit-settings" title={<h3 className="ui-card-heading">已配置分润规则<HelpHint label="分润规则">订单按售出日期自动匹配规则。有效期不能重叠；开始或结束日期留空表示不限。</HelpHint></h3>} extra={<PermissionButton permission="policy.manage" id={triggerId("new")} type="primary" aria-label="新增有效期" onClick={() => startEditing()} disabled={loading || Boolean(loadError) || saving || needsReload}>新增</PermissionButton>}>
    <ErrorBanner error={mutationError ?? loadError} onRetry={() => { setMutationError(null); void reload(); }} retrying={loading} />
    <PermissionGate permission="policy.manage">
      <ProfitStartDateSettings />
      <List
        loading={loading}
        dataSource={data ?? []}
        locale={{ emptyText: "尚未配置分润规则" }}
        renderItem={(rule) => {
          const name = rule.rule_type === "profit_allocation_rule_01" ? "规则一" : "规则二";
          return <List.Item actions={[<PermissionButton permission="policy.manage" id={triggerId(String(rule.id))} key="edit" aria-label={`编辑${name}`} disabled={loading || Boolean(loadError) || saving || needsReload} onClick={() => startEditing(rule)}>编辑</PermissionButton>]}>
            <div><div>{name} · {rule.starts_on ? <time dateTime={rule.starts_on}>{rule.starts_on}</time> : "不限开始"} 至 {rule.ends_on ? <time dateTime={rule.ends_on}>{rule.ends_on}</time> : "不限结束"}</div>
              <div className="muted">{rule.rule_type === "profit_allocation_rule_01" ? "公司比例由每笔订单填写" : `盈利公司 ${rule.profit_rate}% · 亏损公司 ${rule.loss_rate}%`}</div></div>
          </List.Item>;
        }}
      />
      {editing !== null ? <BusinessRegistrationForm className="company-profit-settings__form" form={form} layout="vertical" labelCol={{}} wrapperCol={{}} onFinish={save} disabled={loading || Boolean(loadError) || saving}>
        {editorStale && <Alert type="warning" showIcon message="请重新加载并选择规则；当前输入暂时保留。" />}
        <div className="company-profit-settings__fields" ref={editor}>
          <Form.Item name="rule_type" label="分润规则" rules={[{ required: true, message: "请选择分润规则" }]}>
            <Select options={[{ value: "profit_allocation_rule_01", label: "规则一" }, { value: "profit_allocation_rule_02", label: "规则二" }]} />
          </Form.Item>
          <Form.Item name="starts_on" label="开始日期" getValueProps={dateValueProps} getValueFromEvent={dateValueFromEvent}><DateField /></Form.Item>
          <Form.Item name="ends_on" label="结束日期" getValueProps={dateValueProps} getValueFromEvent={dateValueFromEvent}><DateField /></Form.Item>
          {ruleType === "profit_allocation_rule_02" ? <>
            <Form.Item name="profit_rate" label="盈利时公司比例" rules={[{ required: true, message: "请输入盈利时公司比例" }, { type: "number", min: 0, max: 100, message: "请输入 0 至 100 的比例" }]}>
              <InputNumber min={0} max={100} precision={2} suffix="%" />
            </Form.Item>
            <Form.Item name="loss_rate" label="亏损时公司比例" rules={[{ required: true, message: "请输入亏损时公司比例" }, { type: "number", min: 0, max: 100, message: "请输入 0 至 100 的比例" }]}>
              <InputNumber min={0} max={100} precision={2} suffix="%" />
            </Form.Item>
          </> : null}
        </div>
        <Space className="company-profit-settings__actions">
          <PermissionButton permission="policy.manage" type="primary" htmlType="submit" loading={saving} disabled={editorStale}>保存</PermissionButton>
          <PermissionButton permission="policy.manage" onClick={() => setEditing(null)}>取消</PermissionButton>
        </Space>
      </BusinessRegistrationForm> : null}
    </PermissionGate>
  </Card>;
}
