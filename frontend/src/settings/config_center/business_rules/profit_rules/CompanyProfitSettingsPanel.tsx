import { useConfigDraft } from "../../useConfigDraft";
import { Alert, Form, InputNumber, List, Segmented, Space } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { useCallback, useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { profitRuleLabel } from "@/shared/lib/labels";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { profitAllocationApi } from "../../../../shared/api/profitAllocation.api";
import type { ProfitRule, ProfitRuleDirection, ProfitRuleInput } from "../../../../shared/api/types/profitAllocation";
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
  rate?: number;
};

export function CompanyProfitSettingsPanel() {
  const [form] = Form.useForm<Values>();
  const draft = useConfigDraft("分润规则");
  const [direction, setDirection] = useState<ProfitRuleDirection>("PROFIT");
  const isProfit = direction === "PROFIT";
  const rateLabel = isProfit ? "盈利时公司比例" : "亏损时公司比例";
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [snapshot, setSnapshot] = useState<ProfitRuleInput | null>(null);
  const [editorStale, setEditorStale] = useState(false);
  const [mutationError, setMutationError] = useState<NormalizedError | null>(null);
  const [saving, setSaving] = useState(false);
  const [gapReview, setGapReview] = useState<{ payload: ProfitRuleInput; gaps: string[] } | null>(null);
  const session = useRequestSession(`${direction}-${editing}`);
  const inFlight = useRef(false);
  const load = useCallback(() => profitAllocationApi.rules(), []);
  const { data, loading, error: loadError, reload } = useSettingsResource(load);
  const periods = (data ?? []).filter(rule => rule.direction === "BOTH" || rule.direction === direction);
  const editor = useRef<HTMLDivElement>(null);
  const mobile = useH5Viewport();
  const { triggerId } = useInlineEditorFocus(mobile, editing === null ? null : String(editing), loading || saving, editor);
  const ruleType = Form.useWatch("rule_type", form);
  const needsReload = mutationError?.code === "VERSION_CONFLICT";
  const editorDisabled = loading || Boolean(loadError) || saving || needsReload || Boolean(gapReview);
  const startEditing = (rule?: ProfitRule) => {
    if (inFlight.current || editorDisabled) return;
    setMutationError(null);
    setEditorStale(false);
    setEditing(rule?.id ?? "new");
    setSnapshot(rule ? { direction: rule.direction, rule_type: rule.rule_type, starts_on: rule.starts_on, ends_on: rule.ends_on, profit_rate: rule.profit_rate, loss_rate: rule.loss_rate } : null);
    form.setFieldsValue({
      rule_type: rule?.rule_type ?? "profit_allocation_rule_02",
      starts_on: rule?.starts_on ?? "",
      ends_on: rule?.ends_on ?? "",
      rate: Number(isProfit ? rule?.profit_rate ?? 40 : rule?.loss_rate ?? 50),
    });
  };
  const review = (values: Values) => {
    if (inFlight.current || editing === null || editorStale || editorDisabled || !data) return;
    const rate = values.rule_type === "profit_allocation_rule_02" ? String(values.rate) : null;
    const payload: ProfitRuleInput = {
      direction,
      rule_type: values.rule_type,
      starts_on: values.starts_on || null,
      ends_on: values.ends_on || null,
      profit_rate: isProfit ? rate : null,
      loss_rate: isProfit ? null : rate,
    };
    const gaps = profitRuleGaps(periods, editing, payload);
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
      draft.clear();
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
  return <ListCard className="company-profit-settings" headingLevel={mobile ? undefined : 3} title={<HelpHint label="分润规则" text={mobile ? "分润规则" : "已配置分润规则"}>亏损按入库日期匹配分润比例，盈利或持平按出库日期匹配。利润报表和工资仍按出库日期归期。有效期包含起止当天。两个日期都留空时，规则适用于所有日期。盈利和亏损分别设置有效期，同一方向内不能重叠。</HelpHint>} extra={<PermissionButton permission="policy.manage" id={triggerId("new")} type="primary" aria-label="新增有效期" onClick={() => draft.proceed(() => startEditing())} disabled={editorDisabled}>新增</PermissionButton>}>
    <ConfirmDialog {...draft.confirm} title="放弃未保存的分润规则？" description="已修改的有效期和比例将丢失。" danger okText="放弃修改" cancelText="继续编辑" />
    <ErrorBanner error={mutationError ?? loadError} onRetry={() => { setMutationError(null); void reload(); }} retrying={loading} />
    <PermissionGate permission="policy.read">
      <ProfitStartDateSettings />
      <Segmented<ProfitRuleDirection>
        className="company-profit-settings__direction" block aria-label="分配方向" value={direction} disabled={editorDisabled}
        options={[{ value: "PROFIT", label: "盈利分配" }, { value: "LOSS", label: "亏损分配" }]}
        onChange={next => {
          if (inFlight.current || editorDisabled) return;
          draft.proceed(() => {
            setEditing(null);
            setSnapshot(null);
            setMutationError(null);
            setEditorStale(false);
            setDirection(next);
          });
        }}
      />
      <List
        loading={loading}
        dataSource={periods}
        locale={{ emptyText: "尚未配置分润规则" }}
        renderItem={(rule) => {
          const name = profitRuleLabel(rule.rule_type, direction);
          return <List.Item actions={[<PermissionButton permission="policy.manage" id={triggerId(String(rule.id))} key="edit" aria-label={`编辑${name}`} disabled={editorDisabled} onClick={() => { if (editorStale) { draft.clear(); startEditing(rule); } else draft.proceed(() => startEditing(rule)); }}>编辑</PermissionButton>]}>
            <div><div>{name} · {rule.starts_on ? <time dateTime={rule.starts_on}>{rule.starts_on}</time> : "不限开始"} 至 {rule.ends_on ? <time dateTime={rule.ends_on}>{rule.ends_on}</time> : "不限结束"}</div>
              <div className="muted">{rule.rule_type === "profit_allocation_rule_01" ? "公司比例由每笔订单填写" : isProfit ? `盈利公司 ${rule.profit_rate}%` : `亏损公司 ${rule.loss_rate}%`}</div></div>
          </List.Item>;
        }}
      />
      {editing !== null ? <BusinessRegistrationForm fixedPurpose="configuration" className="company-profit-settings__form" form={form} layout="vertical" labelCol={{}} wrapperCol={{}} onValuesChange={draft.modified} onFinish={review} disabled={editorDisabled}>
        {editorStale && <Alert type="warning" showIcon message="请重新加载并选择规则；当前输入暂时保留。" />}
        <div className="company-profit-settings__fields" ref={editor}>
          <Form.Item name="rule_type" label="分润规则" rules={[{ required: true, message: "请选择分润规则" }]}>
            <Select options={["profit_allocation_rule_01", "profit_allocation_rule_02"].map(value => ({
              value, label: profitRuleLabel(value, direction),
            }))} />
          </Form.Item>
          <Form.Item name="starts_on" label="开始日期" getValueProps={dateValueProps} getValueFromEvent={dateValueFromEvent}
            extra={<span className="company-profit-settings__date-note"><HelpHint label="开始日期" text="留空则不限开始日期">从当天起生效，留空则不设起点。亏损看入库日期，盈利或持平看出库日期。</HelpHint></span>}>
            <DateField />
          </Form.Item>
          <Form.Item name="ends_on" label="结束日期" getValueProps={dateValueProps} getValueFromEvent={dateValueFromEvent}
            extra={<span className="company-profit-settings__date-note"><HelpHint label="结束日期" text="留空则长期有效">截至当天仍有效，留空则不设终点。亏损看入库日期，盈利或持平看出库日期。</HelpHint></span>}>
            <DateField />
          </Form.Item>
          {ruleType === "profit_allocation_rule_02" && (
            <Form.Item name="rate" label={rateLabel} rules={[{ required: true, message: `请输入${rateLabel}` }, { type: "number", min: 0, max: 100, message: "请输入 0 至 100 的比例" }]}>
              <InputNumber min={0} max={100} precision={2} suffix="%" />
            </Form.Item>
          )}
        </div>
        <Space className="company-profit-settings__actions">
          <PermissionButton permission="policy.manage" type="primary" htmlType="submit" loading={saving} disabled={editorStale || editorDisabled}>保存</PermissionButton>
          <PermissionButton permission="policy.manage" disabled={saving} onClick={() => { draft.clear(); setEditing(null); }}>取消</PermissionButton>
        </Space>
      </BusinessRegistrationForm> : null}
      <ConfirmDialog
        open={gapReview !== null}
        title="分润规则有效期有空档"
        description={<>
          <div>{isProfit ? "以下日期出库的盈利或持平订单暂时无法分润，不影响亏损订单。" : "以下日期入库的亏损订单暂时无法分润，不影响盈利订单。"}</div>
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
  </ListCard>;
}
