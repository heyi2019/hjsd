import { ArrowDownOutlined, ArrowUpOutlined } from "@ant-design/icons";
import { Button, Space, Typography } from "antd";
import "./TimeOrderControl.css";

function timeOrderLabel(descending: boolean) {
  return descending ? "最新在前" : "最旧在前";
}

export function TimeOrderIndicator({ descending }: { descending: boolean }) {
  return <span className="muted">{timeOrderLabel(descending)}</span>;
}

export function TimeOrderControl({ descending, onChange, label = "时序", compact = false }: {
  descending: boolean;
  onChange: (descending: boolean) => void;
  label?: string;
  compact?: boolean;
}) {
  if (compact) {
    const next = timeOrderLabel(!descending);
    return <Button type="text" className="ui-time-order" aria-label={next} title={next}
      onClick={() => onChange(!descending)}>
      {label}{descending ? <ArrowDownOutlined /> : <ArrowUpOutlined />}
    </Button>;
  }
  return <Space className="ui-time-order" size={4}>
    <Typography.Text strong>{label}</Typography.Text>
    <Space.Compact className="ledger-sort-actions" aria-label={label}>
      <Button size="small" type="text" icon={<ArrowDownOutlined />} aria-label={timeOrderLabel(true)} title={timeOrderLabel(true)} aria-pressed={descending} onClick={() => onChange(true)} />
      <Button size="small" type="text" icon={<ArrowUpOutlined />} aria-label={timeOrderLabel(false)} title={timeOrderLabel(false)} aria-pressed={!descending} onClick={() => onChange(false)} />
    </Space.Compact>
  </Space>;
}
