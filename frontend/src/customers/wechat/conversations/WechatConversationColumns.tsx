import { formatWechatTime } from "../wechat-time";
import { Checkbox, Space, Typography, type TableColumnsType } from "antd";
import type { Dispatch, SetStateAction } from "react";
import { PermissionButton } from "@/shared/ui";
import type { WechatBusinessType, WechatConversation, WechatIntention } from "@/shared/api/wechat.api";

export const BUSINESS_LABELS: Record<WechatBusinessType, string> = { BUY: "买号", SELL: "卖号", CONSIGN: "代挂", COOP: "合作", OTHER: "其他" };
export const INTENTION_LABELS: Record<WechatIntention, string> = { HIGH: "高意向", MEDIUM: "中意向", LOW: "低意向", UNKNOWN: "待确认" };

type Options = {
  mobile: boolean;
  canReadCustomers: boolean;
  selectedConversations: number[];
  setSelectedConversations: Dispatch<SetStateAction<number[]>>;
  open: (row: WechatConversation) => void;
};

export function wechatConversationColumns({ mobile, canReadCustomers, selectedConversations, setSelectedConversations, open }: Options): TableColumnsType<WechatConversation> {
  const selectedIds = new Set(selectedConversations);
  const selectRow = (row: WechatConversation) => <Checkbox disabled={!row.can_manage} aria-label={`选择会话 ${row.name}`} checked={selectedIds.has(row.id)} onChange={(event) => setSelectedConversations((ids) => event.target.checked ? [...ids, row.id] : ids.filter((id) => id !== row.id))} />;
  const customers = (row: WechatConversation) => !canReadCustomers ? "无档案查看权限" : row.customer_ids.length ? `已关联 ${row.customer_ids.length} 位客户` : "待关联";
  const lastMessage = (row: WechatConversation) => row.last_message_at != null ? formatWechatTime(new Date(row.last_message_at * 1000)) : "无消息";
  const business = (row: WechatConversation) => row.latest_analysis ? row.latest_analysis.business_types.map((value) => row.latest_analysis?.business_type_labels?.[value] ?? BUSINESS_LABELS[value] ?? value).join("、") || "待确认" : "待分析";
  const intention = (row: WechatConversation) => row.latest_analysis ? <Space direction={mobile ? "vertical" : "horizontal"} size={mobile ? 0 : 8}><span>{INTENTION_LABELS[row.latest_analysis.intention] ?? row.latest_analysis.intention}</span>{row.latest_analysis.has_new_messages && <Typography.Text type="warning">有新消息待分析</Typography.Text>}{row.latest_analysis.has_updated_recognition && <Typography.Text type="warning">识别结果可能已更新，请核对分析</Typography.Text>}</Space> : "—";
  const followup = (row: WechatConversation) => row.latest_followup ? row.latest_followup.status_label ?? row.latest_followup.status_code ?? "未设置状态" : "未记录";
  const summary = (row: WechatConversation) => <div className="wechat-conversation-records__text-content" tabIndex={0} aria-label="AI 分析摘要">{row.latest_analysis?.summary || "—"}</div>;
  const manual = (row: WechatConversation) => <div className="wechat-conversation-records__text-content" tabIndex={0} aria-label="人工判断">{row.latest_manual_confirmation ? <Space direction="vertical" size={0}><Typography.Text type="secondary">{row.latest_manual_confirmation.is_latest_analysis ? "最新分析已确认" : "历史人工确认"}</Typography.Text><span>{row.latest_manual_confirmation.summary}</span><Typography.Text type="secondary">{row.latest_manual_confirmation.confirmed_by} · {row.latest_manual_confirmation.confirmed_at.replace("T", " ")}</Typography.Text></Space> : "未确认"}</div>;
  const demand = (row: WechatConversation) => <div className="wechat-conversation-records__text-content" tabIndex={0} aria-label="需求摘要">{row.latest_analysis?.demand || (row.latest_analysis ? "待确认" : "—")}</div>;
  const advice = (row: WechatConversation) => <div className="wechat-conversation-records__text-content" tabIndex={0} aria-label="建议跟进">{row.latest_analysis?.follow_up || (row.latest_analysis ? "待确认" : "—")}</div>;
  const analyzedAt = (row: WechatConversation) => row.latest_analysis?.analyzed_at ? formatWechatTime(new Date(row.latest_analysis.analyzed_at)) : "—";
  const action = (row: WechatConversation) => <PermissionButton permission="wechat.read" onClick={() => open(row)}>查看聊天</PermissionButton>;
  if (mobile) return [
      { title: "选择", key: "select", render: (_, row) => selectRow(row) },
      { title: "会话", dataIndex: "name", className: "wechat-conversation-records__name" },
      { title: "类型", dataIndex: "kind", render: (value: string) => value === "GROUP" ? "交易群" : "私信" },
      { title: "来源账号", dataIndex: "account", className: "ui-col-mobile-hide wechat-conversation-records__account" },
      { title: "客户", key: "customers", render: (_, row) => customers(row) },
      { title: "最近沟通", key: "last_message_at", className: "ui-col-mobile-hide", render: (_, row) => lastMessage(row) },
      { title: "业务类型", key: "business_type", render: (_, row) => business(row) },
      { title: "合作意向", key: "intention", render: (_, row) => intention(row) },
      { title: "人工跟进状态", key: "followup", render: (_, row) => followup(row) },
      { title: "AI 分析摘要", key: "summary", className: "ui-col-mobile-hide wechat-conversation-records__text", render: (_, row) => summary(row) },
      { title: "人工判断", key: "manual_summary", className: "ui-col-mobile-hide wechat-conversation-records__text", render: (_, row) => manual(row) },
      { title: "需求摘要", key: "demand", className: "ui-col-mobile-hide wechat-conversation-records__text", render: (_, row) => demand(row) },
      { title: "建议跟进", key: "follow_up", className: "ui-col-mobile-hide wechat-conversation-records__text", render: (_, row) => advice(row) },
      { title: "分析时间", key: "analyzed_at", className: "ui-col-mobile-hide", render: (_, row) => analyzedAt(row) },
      { title: "操作", key: "action", render: (_, row) => action(row) },
    ];
  const columns: TableColumnsType<WechatConversation> = [
      { title: "选择", key: "select", width: 54, align: "center", render: (_, row) => selectRow(row) },
      { title: "会话与客户", key: "name", render: (_, row) => <div className="wechat-contact">
        <strong>{row.name}</strong>
        <span>{row.kind === "GROUP" ? "交易群" : "私信"} · <span>{customers(row)}</span></span>
        <span>{lastMessage(row)}</span>
      </div> },
      { title: "意向与跟进", key: "intention", render: (_, row) => <div className="wechat-contact">
        {intention(row)}
        <span>{business(row)}</span>
        <span>跟进 · <span>{followup(row)}</span></span>
      </div> },
      { title: "AI 分析", key: "summary", render: (_, row) => <div className="wechat-insight">
        <details key={row.id}>
          <summary><span className="wechat-preview">{row.latest_analysis?.summary || "暂无分析"}</span>会话详情</summary>
          <div>来源账号 · <span>{row.account}</span></div>
          <div>分析时间 · {analyzedAt(row)}</div>
          <strong>人工判断</strong>{manual(row)}
          <strong>需求摘要</strong>{demand(row)}
          <strong>建议跟进</strong>{advice(row)}
        </details>
      </div> },
      { title: "操作", key: "actions", width: 112, render: (_, row) => action(row) },
  ];
  return columns;
}
