import { BusinessPeriodPicker } from "@/shared/ui/BusinessPeriodPicker";
import dayjs from "dayjs";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import "@h5/shared/ui/H5PeriodReport.css";
import { ApiOutlined } from "@ant-design/icons";
import { ExpandedDetailSection } from "@/shared/ui/details/ExpandedDetailSection";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { ColumnsType } from "antd/es/table";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { decimalCents, formatHundredths } from "@/shared/lib/money";
import { HelpHint, DataTable, PermissionButton } from "@/shared/ui";
import { Alert, Input, Space, Typography } from "antd";
import { useCallback, useEffect, useState, type Key } from "react";
import { normalizeError } from "../../shared/api/client";
import { wechatApi, type AiUsageFilters, type WechatAiUsage } from "../../shared/api/wechat.api";
import "./WechatAiUsagePanel.css";

const labels: Record<string, string> = { FINDER: "AI 找号", ANALYZE: "会话分析", SEGMENT: "分段分析", SYNTHESIS: "综合分析", VOICE: "语音转写", IMAGE: "图片识别" };
const number = (value: number) => value.toLocaleString("zh-CN");
const money = (value: string | null) => {
  if (value == null || !/^\d+(?:\.\d+)?$/.test(value)) return "待核对";
  const parsed = decimalCents(value);
  if (!parsed) return "待核对";
  return `¥${formatHundredths(parsed.cents)}`;
};

export function WechatAiUsagePanel() {
  const [filters, setFilters] = useState<AiUsageFilters>({});
  const [model, setModel] = useState("");
  const apply = (next: AiUsageFilters) => {
    if (next.model === filters.model && next.from_date === filters.from_date && next.to_date === filters.to_date) return;
    setData(null);
    setExpandedRows([]);
    setFilters(next);
  };
  const [data, setData] = useState<WechatAiUsage | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [expandedRows, setExpandedRows] = useState<Key[]>([]);
  const request = useRecoverableQuery(true);
  const load = useCallback(async (beforeId?: number) => {
    const token = request.start(); setError(""); setLoading(true);
    try {
      const result = filters.model || filters.from_date || filters.to_date
        ? await wechatApi.aiUsage(beforeId, filters)
        : await wechatApi.aiUsage(beforeId);
      if (!request.isCurrent(token)) return;
      setData(previous => beforeId && previous
        ? { ...result, recent: [...previous.recent, ...result.recent] }
        : result);
    }
    catch (err) {
      request.onFailure(token, err, () => void load(beforeId));
      if (request.isCurrent(token)) setError(normalizeError(err).message);
    }
    finally { if (request.isCurrent(token)) setLoading(false); }
  }, [request, filters]);
  useEffect(() => { void load(); }, [load]);
  const mobile = useH5Viewport();
  const { arrange } = useListViewColumns("AI_USAGE", !mobile);
  const columns: ColumnsType<WechatAiUsage["recent"][number]> = [
    { title: "项目", key: "project", fixed: mobile ? "left" : undefined, render: (_, item) => item.project === "FINDER" ? "AI 找号" : "AI获客分析" },
    { title: "操作人", key: "actor", render: (_, item) => item.actor_name ?? "未知" },
    { title: "操作时间", key: "time", render: (_, item) => item.created_at.replace("T", " ") },
    { title: "任务", key: "task", render: (_, item) => item.batch_id != null ? `任务 ${item.batch_id}` : labels[item.operation] ?? item.operation },
    { title: "模型", key: "model", dataIndex: "model" },
    { title: "调用次数", key: "calls", render: (_, item) => `${item.attempt_count ?? 1} 次` },
    { title: "输入 Token", key: "input", render: (_, item) => item.tokens ? number(item.tokens.input) : "—" },
    { title: "输出 Token", key: "output", render: (_, item) => item.tokens ? number(item.tokens.output) : "—" },
    { title: "合计 Token", key: "total", render: (_, item) => item.tokens ? number(item.tokens.total) : item.duration_ms != null ? `${item.duration_ms / 1000} 秒` : "待核对" },
    { title: "缓存命中", key: "cached", render: (_, item) => item.tokens?.cached != null ? number(item.tokens.cached) : "—" },
    { title: "预估费用", key: "cost", render: (_, item) => <>{money(item.estimated_yuan)}{(item.incomplete_calls ?? 0) > 0 && <Typography.Text type="warning"> · {item.incomplete_calls} 次待核对</Typography.Text>}</> },
    { title: "操作", key: "actions", fixed: mobile ? "right" : undefined, width: 110, render: (_, item) => (item.attempts?.length ?? 0) > 1 ? <PermissionButton permission="wechat.read" type="link" aria-label={expandedRows.includes(String(item.id)) ? "收起模型调用明细" : "查看模型调用明细"} onClick={() => setExpandedRows((keys) => keys.includes(String(item.id)) ? keys.filter((key) => key !== String(item.id)) : [...keys, String(item.id)])}>{expandedRows.includes(String(item.id)) ? "收起" : "查看明细"}</PermissionButton> : null },
  ];
  type Attempt = NonNullable<WechatAiUsage["recent"][number]["attempts"]>[number];
  const attemptColumns: ColumnsType<Attempt> = [
    { title: "调用时间", key: "time", render: (_, attempt) => attempt.created_at.replace("T", " ") },
    { title: "用途", key: "task", render: (_, attempt) => labels[attempt.operation] ?? attempt.operation },
    { title: "模型", key: "model", dataIndex: "model" },
    { title: "输入 Token", key: "input", align: "right", render: (_, attempt) => attempt.tokens ? number(attempt.tokens.input) : "—" },
    { title: "输出 Token", key: "output", align: "right", render: (_, attempt) => attempt.tokens ? number(attempt.tokens.output) : "—" },
    { title: "合计 Token", key: "total", align: "right", render: (_, attempt) => attempt.tokens ? number(attempt.tokens.total) : "用量待核对" },
    { title: "缓存命中", key: "cached", align: "right", render: (_, attempt) => attempt.tokens?.cached != null ? number(attempt.tokens.cached) : "—" },
    { title: "预估费用", key: "cost", align: "right", render: (_, attempt) => attempt.estimated_yuan == null
      ? <Typography.Text type="warning">费用待核对</Typography.Text> : money(attempt.estimated_yuan) },
  ];
  const visibleAttempts = mobile ? [] : arrange(attemptColumns);
  const byOperation = data?.by_operation ?? [];
  const recent = data?.recent ?? [];
  const nextId = data?.next_before_id;
  if (mobile && !data && !error && !filters.model && !filters.from_date) return <div role="status" aria-label="正在加载数据"><H5ListSkeleton rows={3} /></div>;
  return <section aria-busy={!data && !error} aria-label="AI 用量与费用" className="ui-stack ui-stack--compact-heading wechat-ai-usage">
    <Space wrap><HelpHint label="费用" text={<Typography.Text strong>AI 用量与费用</Typography.Text>}>从本功能启用后开始记录。费用按 2026-12-11 的 DeepSeek 高峰及语音刊例估算，优惠、计费规则或价格变动以服务商账单为准；无法获取用量的调用不会按零费用计算。金额按元四舍五入保留两位，汇总先合计再取整。</HelpHint><PermissionButton permission="wechat.read" onClick={() => void load()} loading={loading}>刷新</PermissionButton></Space>
    <Space wrap className="ai-usage-filters">
      <BusinessPeriodPicker label="调用日期" value={filters.from_date && filters.to_date ? [dayjs(filters.from_date), dayjs(filters.to_date)] : null}
        onChange={value => apply({ ...filters, from_date: value?.[0].format("YYYY-MM-DD"), to_date: value?.[1].format("YYYY-MM-DD") })} />
      <Input aria-label="模型名称" placeholder="完整模型名称" allowClear value={model} maxLength={256}
        onChange={event => setModel(event.target.value)} onPressEnter={() => apply({ ...filters, model: model.trim() || undefined })} />
      <PermissionButton permission="wechat.read" disabled={model.trim() === (filters.model ?? "")}
        onClick={() => apply({ ...filters, model: model.trim() || undefined })}>筛选模型</PermissionButton>
      <PermissionButton permission="wechat.read" onClick={() => { setModel(""); apply({}); }}>重置筛选</PermissionButton>
    </Space>
    {filters.model && <Typography.Text>当前模型 · {filters.model}</Typography.Text>}
    {error && <Alert type="error" showIcon message={error} />}
    {data && <>
      <Space wrap size="large" className="wechat-ai-usage-totals">
        <span>调用 {number(data.totals.calls)} 次</span>
        <span>输入 {number(data.totals.input_tokens)} Token</span><span>输出 {number(data.totals.output_tokens)} Token</span>
        <span>合计 {number(data.totals.total_tokens)} Token</span><span>缓存命中 {number(data.totals.cached_tokens)} Token</span>
        <span>语音 {(data.totals.voice_duration_ms / 1000).toLocaleString("zh-CN")} 秒</span><span>已计量预估 {money(data.totals.estimated_yuan)}</span>
      </Space>
      {(data.totals.unknown_calls > 0 || data.totals.unpriced_calls > 0) && <Alert type="warning" showIcon message={`${data.totals.unknown_calls} 次调用待核对，${data.totals.unpriced_calls} 次未能估价；这些费用未计入预估`} />}
    </>}
    {(data || loading) && <>
      {data && <Typography.Text strong>按用途统计</Typography.Text>}
      <DataTable ariaLabel="按用途统计" rowKey="operation" loading={loading} rows={byOperation} pagination={false} className="h5-paired-records" h5Summary={["operation", "cost", "calls", "usage"]} columns={[
        { title: "用途", key: "operation", render: (_, item) => labels[item.operation] ?? item.operation },
        { title: "调用次数", key: "calls", render: (_, item) => `${number(item.calls)} 次` },
        { title: "用量", key: "usage", render: (_, item) => item.operation === "VOICE" ? `${item.voice_duration_ms / 1000} 秒` : `${number(item.total_tokens)} Token` },
        { title: "预估费用", key: "cost", render: (_, item) => <>{money(item.estimated_yuan)}{item.incomplete_calls > 0 && <Typography.Text type="warning"> · {item.incomplete_calls} 次待核对</Typography.Text>}</> },
      ]} />
      {data && <Typography.Text strong>调用明细</Typography.Text>}
      <DataTable ariaLabel="调用明细" rowKey={(item) => String(item.id)} loading={loading} rows={recent} pagination={false} emptyText="暂无调用记录" h5Summary={["project", "actor", "time", "model", "total", "cost", "actions"]} expandable={{
        showExpandColumn: false,
        expandedRowKeys: expandedRows,
        expandedRowRender: (item) => mobile ? <div className="wechat-ai-usage-details">{item.attempts?.map((attempt) => <div key={attempt.id}>{attempt.created_at.replace("T", " ")} · {labels[attempt.operation] ?? attempt.operation} · {attempt.model} · {attempt.tokens ? `${number(attempt.tokens.total)} Token` : "用量待核对"} · {attempt.estimated_yuan != null ? `预估 ${money(attempt.estimated_yuan)}` : "费用待核对"}</div>)}</div> : (
          <ExpandedDetailSection title="模型调用明细" icon={<ApiOutlined />} count={`${item.attempts?.length ?? 0} 次`}>
            {visibleAttempts.length ? <DataTable<Attempt> desktopDetail ariaLabel="逐次调用" rowKey="id"
              columns={visibleAttempts} rows={item.attempts ?? []} pagination={false} size="small" scroll={{ x: "max-content" }} />
              : <Typography.Text type="secondary">当前列表配置已隐藏全部调用明细列</Typography.Text>}
          </ExpandedDetailSection>
        ),
      }} columns={arrange(columns)} />
      {nextId != null && <PermissionButton permission="wechat.read" loading={loading} onClick={() => void load(nextId)}>加载更多</PermissionButton>}
    </>}
  </section>;
}
