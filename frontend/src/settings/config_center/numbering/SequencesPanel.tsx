/** 编号序列只读面板：展示实际序列和按订单派生的编号规则。 */
import { Card, Descriptions, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback } from "react";
import { sequencesApi } from "../../../shared/api/misc.api";
import type { DocumentSequence } from "../../../shared/api/types/common";
import { configurableLabel } from "../../../shared/lib/optionSets";
import { useSettingsResource } from "../../../shared/state/useSettingsResource";
import { DataTable, ErrorBanner } from "../../../shared/ui";
import { SETTINGS_ITEMS } from "../../configCatalog";

const SEQUENCE_KEY_LABEL: Record<string, string> = {
  STOCK_NO: "库存编号",
  ORDER_HS: "回收编号",
  ORDER_TH: "提号编号",
  ORDER_DG: "代挂编号",
  CUSTOMER: "客户",
  COUNTERPARTY: "合作方",
  LEAD: "需求",
  NOTIFICATION: "通知",
  CASHFLOW_OUT: "支出流水",
  CASHFLOW_IN: "收入流水",
  GAME_CHANNEL: "游戏与渠道 · 游戏渠道",
};

const SEQUENCE_GROUPS: Array<{ label: string; keys: string[] }> = [
  { label: "库存", keys: ["STOCK_NO"] },
  { label: "业务订单", keys: ["ORDER_HS", "ORDER_TH", "ORDER_DG"] },
  { label: "档案", keys: ["CUSTOMER", "COUNTERPARTY"] },
  { label: "需求与通知", keys: ["LEAD", "NOTIFICATION"] },
  { label: "资金", keys: ["CASHFLOW_OUT", "CASHFLOW_IN"] },
  { label: "业务主数据", keys: ["GAME_CHANNEL"] },
];

type SequenceRow = DocumentSequence & { group: string; label: string };

const isOptionSequence = (key: string) => /^OPTION_[a-f0-9]{32}$/.test(key);

function sequenceLabel(row: DocumentSequence): string {
  if (!row.display_label) return configurableLabel("SEQUENCE_KEY", row.sequence_key, SEQUENCE_KEY_LABEL);
  if (row.display_label.includes(" · ")) return row.display_label;
  if (row.display_prefix === "studio_expense_item_") return "工作室费用科目 · 支出科目";
  if (row.display_prefix === "studio_income_item_") return "工作室费用科目 · 收入科目";
  if (row.display_prefix === "pool_type_") return "资金账户 · 账户类型";
  if (row.display_prefix === "team_") return `人员与团队 · ${row.display_label}`;
  const item = SETTINGS_ITEMS.find((entry) => entry.group === "MASTER" && entry.optionSetCodes?.some(
    (code) => `${code.toLowerCase()}_` === row.display_prefix,
  ));
  return item && item.label !== row.display_label ? `${item.label} · ${row.display_label}` : row.display_label;
}

const columns: ColumnsType<SequenceRow> = [
  { title: "分组", dataIndex: "group", key: "group" },
  { title: "编号类别", dataIndex: "label", key: "label" },
  {
    title: "编号格式",
    key: "format",
    render: (_value, row) => {
      if (isOptionSequence(row.sequence_key)) {
        return row.prefix === "D" && row.display_prefix
          ? `${row.display_prefix} + 至少 ${row.padding} 位`
          : "无法识别";
      }
      return row.sequence_key === "NOTIFICATION"
        ? `${row.prefix} + ${row.padding} 位（上限 NTF9999）`
        : `${row.prefix} + 至少 ${row.padding} 位`;
    },
  },
  { title: "当前序列值", dataIndex: "current_value", key: "current_value", align: "right" },
  {
    title: "预计下一编号", dataIndex: "next_number", key: "next_number",
    render: (_value, row) => {
      if (!isOptionSequence(row.sequence_key)) return row.next_number;
      return row.prefix === "D" && row.display_prefix && /^D\d+$/.test(row.next_number)
        ? `${row.display_prefix}${row.next_number.slice(1)}`
        : "无法识别";
    },
  },
];

export function SequencesPanel() {
  const load = useCallback(() => sequencesApi.list(), []);
  const { data: loadedRows, loading, error, reload } = useSettingsResource(load);
  const rows = loadedRows ?? [];
  const notificationSequence = rows.find((row) => row.sequence_key === "NOTIFICATION" && row.near_exhaustion && row.remaining != null);
  const byKey = new Map(rows.map((row) => [row.sequence_key, row]));
  const coveredKeys = new Set(SEQUENCE_GROUPS.flatMap((group) => group.keys));

  const makeRow = (row: DocumentSequence, group: string): SequenceRow => ({
    ...row,
    group,
    label: sequenceLabel(row),
  });
  const sequenceRows = SEQUENCE_GROUPS.flatMap((group) => group.keys.flatMap((key) => {
    const row = byKey.get(key);
    return row ? [makeRow(row, group.label)] : [];
  }));
  sequenceRows.push(...rows
    .filter((row) => !coveredKeys.has(row.sequence_key))
    .map((row) => makeRow(row, isOptionSequence(row.sequence_key) ? "业务主数据" : "其他／待核对")));
  const masterRows = sequenceRows.filter((row) => row.group === "业务主数据");
  const sourceOrder = SETTINGS_ITEMS.filter((item) => item.group === "MASTER" || item.group === "ORG")
    .map((item) => item.label);
  const sourceIndex = (row: SequenceRow) => {
    const index = sourceOrder.indexOf(row.label.split(" · ")[0]);
    return index < 0 ? sourceOrder.length : index;
  };
  masterRows.sort((a, b) => sourceIndex(a) - sourceIndex(b)
    || Number(isOptionSequence(a.sequence_key) && !a.display_label) - Number(isOptionSequence(b.sequence_key) && !b.display_label)
    || a.label.localeCompare(b.label, "zh-CN"));
  const arrangedRows = [
    ...sequenceRows.filter((row) => row.group !== "业务主数据" && row.group !== "其他／待核对"),
    ...masterRows,
    ...sequenceRows.filter((row) => row.group === "其他／待核对"),
  ];

  return (
    <Card className="glass sequences-panel" title={<h3 className="ui-card-heading">已配置编号序列</h3>}>
      <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
      {notificationSequence && <Typography.Paragraph type="warning">通知编号还剩 {notificationSequence.remaining} 个；用尽后需要生成通知的操作会失败，请联系管理员处理。</Typography.Paragraph>}
      <Typography.Paragraph type="secondary" className="ui-card-hint">
        编号由系统自动生成，预计下一编号仅供参考，实际创建时可能变化。编号允许存在间隔。
      </Typography.Paragraph>
      {error ? (
        <Typography.Paragraph type="warning">编号序列数据不可用，请点击重新加载</Typography.Paragraph>
      ) : (
        <>
          <DataTable<SequenceRow>
            className="settings-summary-records" mobileSummary={["label", "current_value", "next_number"]}
            ariaLabel="编号序列"
            columns={columns}
            rows={arrangedRows}
            rowKey="sequence_key"
            loading={loading}
            page={1}
            pageSize={sequenceRows.length || 1}
            total={sequenceRows.length}
            onPageChange={() => undefined}
            pagination={false}
            emptyText="暂无编号序列"
          />
          <Typography.Paragraph type="secondary" className="ui-card-hint">
            库存编号在新建库存账号时发放，例如普通建单或分期回收形成新库存时。
          </Typography.Paragraph>
          <Typography.Title level={3} className="ui-section-heading">按订单派生的编号</Typography.Title>
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label="分期合约号">首次为 HS0001-FQ；取消后重新创建可为 HS0001-FQ-02、HS0001-FQ-03。</Descriptions.Item>
            <Descriptions.Item label="返点单号">按订单递增，例如 HS0001-RB01、HS0001-RB02。</Descriptions.Item>
            <Descriptions.Item label="订单事件号">按订单和事件类型递增，例如 HS0001-EV-BUY-01。</Descriptions.Item>
          </Descriptions>
          <Typography.Title level={3} className="ui-section-heading">其他编号规则</Typography.Title>
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label="员工编号">由用户 ID 生成，例如 yy001，至少 3 位数字。</Descriptions.Item>
          </Descriptions>
        </>
      )}
    </Card>
  );
}
