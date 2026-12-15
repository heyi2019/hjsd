import { Alert, Card, Form, InputNumber, List, Space } from "antd";
import { useCallback, useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { profitAllocationApi } from "../../../../shared/api/profitAllocation.api";
import type { ProfitRule, ProfitRuleInput } from "../../../../shared/api/types/profitAllocation";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { BusinessRegistrationForm, ConfirmDialog, DateField, dateValueFromEvent, dateValueProps, ErrorBanner, HelpHint, PermissionButton, PermissionGate, Select } from "../../../../shared/ui";
import { appMessage } from "../../../../shared/ui/appFeedback";
import "./CompanyProfitSettingsPanel.css";
import { profitRuleGaps } from "./profitRuleGaps";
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
  const [gapReview, setGapReview] = useState<{ payload: ProfitRuleInput; gaps: string[] } | null>(null);
  const session = useRequestSession(editing);
  const inFlight = useRef(false);
  const load = useCallback(() => profitAllocationApi.rules(), []);
  const { data, loading, error: loadError, reload } = useSettingsResource(load);
  const editor = useRef<HTMLDivElement>(null);
  const { triggerId } = useInlineEditorFocus(useH5Viewport(), editing === null ? null : String(editing), loading || saving, editor);
  const ruleType = Form.useWatch("rule_type", form);
  const needsReload = mutationError?.code === "VERSION_CONFLICT";
  const editorDisabled = loading || Boolean(loadError) || saving || needsReload || Boolean(gapReview);
  const startEditing = (rule?: ProfitRule) => {
    if (inFlight.current || editorDisabled) return;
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
  const review = (values: Values) => {
    if (inFlight.current || editing === null || editorStale || editorDisabled || !data) return;
    const payload: ProfitRuleInput = {
      rule_type: values.rule_type,
      starts_on: values.starts_on || null,
      ends_on: values.ends_on || null,
      profit_rate: values.rule_type === "profit_allocation_rule_02" ? String(values.profit_rate) : null,
      loss_rate: values.rule_type === "profit_allocation_rule_02" ? String(values.loss_rate) : null,
    };
    const gaps = profitRuleGaps(data, editing, payload);
    if (gaps.length) {
      setGapReview({ payload, gaps });
      return;
    }
    return save(payload);
  };
  const save = async (payload: ProfitRuleInput) => {
    if (inFlight.current || editing === null || editorStale || (editing !== "new" && !snapshot)) return;
    const token = session.start();
    inFlight.current = true;
    setSaving(true);
    try {
      if (editing === "new") await profitAllocationApi.createRule(payload);
      else await profitAllocationApi.updateRule(editing, payload, snapshot!);
      if (!session.isCurrent(token)) return;
      setMutationError(null);
      await reload();
      if (!session.isCurrent(token)) return;
      setEditing(null);
      appMessage.success("分润规则已保存");
    } catch (cause) {
      if (!session.isCurrent(token)) return;
      const normalized = normalizeError(cause);
      setMutationError(normalized);
      if (normalized.code === "VERSION_CONFLICT") setEditorStale(true);
    } finally {
      inFlight.current = false;
      if (session.isCurrent(token)) {
        setGapReview(null);
        setSaving(false);
      }
    }
  };
  return <Card className="glass company-profit-settings" title={<h3 className="ui-card-heading">已配置分润规则<HelpHint label="分润规则">亏损按入库日期匹配分润比例，盈利或持平按出库日期匹配。利润报表和工资仍按出库日期归期。有效期包含起止当天。两个日期都留空时，规则适用于所有日期。各规则的有效期不能重叠。</HelpHint></h3>} extra={<PermissionButton permission="policy.manage" id={triggerId("new")} type="primary" aria-label="新增有效期" onClick={() => startEditing()} disabled={editorDisabled}>新增</PermissionButton>}>
    <ErrorBanner error={mutationError ?? loadError} onRetry={() => { setMutationError(null); void reload(); }} retrying={loading} />
    <PermissionGate permission="policy.manage">
      <ProfitStartDateSettings />
      <List
        loading={loading}
        dataSource={data ?? []}
        locale={{ emptyText: "尚未配置分润规则" }}
        renderItem={(rule) => {
          const name = rule.rule_type === "profit_allocation_rule_01" ? "规则一" : "规则二";
          return <List.Item actions={[<PermissionButton permission="policy.manage" id={triggerId(String(rule.id))} key="edit" aria-label={`编辑${name}`} disabled={editorDisabled} onClick={() => startEditing(rule)}>编辑</PermissionButton>]}>
            <div><div>{name} · {rule.starts_on ? <time dateTime={rule.starts_on}>{rule.starts_on}</time> : "不限开始"} 至 {rule.ends_on ? <time dateTime={rule.ends_on}>{rule.ends_on}</time> : "不限结束"}</div>
              <div className="muted">{rule.rule_type === "profit_allocation_rule_01" ? "公司比例由每笔订单填写" : `盈利公司 ${rule.profit_rate}% · 亏损公司 ${rule.loss_rate}%`}</div></div>
          </List.Item>;
        }}
      />
      {editing !== null ? <BusinessRegistrationForm className="company-profit-settings__form" form={form} layout="vertical" labelCol={{}} wrapperCol={{}} onFinish={review} disabled={editorDisabled}>
        {editorStale && <Alert type="warning" showIcon message="请重新加载并选择规则；当前输入暂时保留。" />}
        <div className="company-profit-settings__fields" ref={editor}>
          <Form.Item name="rule_type" label="分润规则" rules={[{ required: true, message: "请选择分润规则" }]}>
            <Select options={[{ value: "profit_allocation_rule_01", label: "规则一" }, { value: "profit_allocation_rule_02", label: "规则二" }]} />
          </Form.Item>
          <Form.Item name="starts_on" label="开始日期" getValueProps={dateValueProps} getValueFromEvent={dateValueFromEvent}
            extra={<span className="company-profit-settings__date-note">留空则不限开始日期<HelpHint label="开始日期">从当天起生效，留空则不设起点。亏损看入库日期，盈利或持平看出库日期。</HelpHint></span>}>
            <DateField />
          </Form.Item>
          <Form.Item name="ends_on" label="结束日期" getValueProps={dateValueProps} getValueFromEvent={dateValueFromEvent}
            extra={<span className="company-profit-settings__date-note">留空则长期有效<HelpHint label="结束日期">截至当天仍有效，留空则不设终点。亏损看入库日期，盈利或持平看出库日期。</HelpHint></span>}>
            <DateField />
          </Form.Item>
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
          <PermissionButton permission="policy.manage" type="primary" htmlType="submit" loading={saving} disabled={editorStale || editorDisabled}>保存</PermissionButton>
          <PermissionButton permission="policy.manage" onClick={() => setEditing(null)}>取消</PermissionButton>
        </Space>
      </BusinessRegistrationForm> : null}
      <ConfirmDialog
        open={gapReview !== null}
        title="分润规则有效期有空档"
        description={<>
          <div>以下日期没有分润规则。期间入库的亏损订单、期间出库的盈利或持平订单暂时无法分润。</div>
          <ul className="company-profit-settings__gaps">
            {gapReview?.gaps.map(gap => <li key={gap}>{gap}</li>)}
          </ul>
          <div>是否继续保存？</div>
        </>}
        okText="继续保存"
        cancelText="返回修改"
        onCancel={() => setGapReview(null)}
        onConfirm={async () => { if (gapReview) await save(gapReview.payload); }}
      />
    </PermissionGate>
  </Card>;
}
