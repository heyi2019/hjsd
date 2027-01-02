import { CalendarOutlined, InfoCircleOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { InventoryMetricArt } from "@/shared/ui/statistics/InventoryMetricArt";
import "./H5ReportHint.css";

type ReportHint = {
  title: string;
  illustration: ReactNode;
  rows: [string, ReactNode][];
  note?: string;
};

const hints = {
  period: {
    title: "期间经营", illustration: <IndicatorArt inline kind="operatingProfit" />,
    rows: [
      ["经营利润", <>订单利润<b>−</b>工作室净收支</>],
      ["工作室净收支", <>工作室支出<b>−</b>工作室收入</>],
      ["净利润", <>订单净利润<b>−</b>工作室净收支</>],
    ],
  },
  stock: {
    title: "在库成本", illustration: <IndicatorArt inline kind="stockCost" />,
    rows: [
      ["订单范围", "所选期间入库且当前仍在库的订单"],
      ["计算方式", <>累计支出<b>−</b>累计收入<small>不含押金收支</small></>],
    ],
  },
  deposit: {
    title: "押金占用", illustration: <FinanceMetricArt inline kind="held" />,
    rows: [
      ["统计范围", "当前可见的账簿和资金账户"],
      ["统计时点", <>截至<strong>今天</strong>的在押余额</>],
    ],
    note: "不受报表期间影响",
  },
  sold: {
    title: "售出成本", illustration: <InventoryMetricArt inline kind="cost" />,
    rows: [
      ["统计范围", "所选期间内售出的账号"],
      ["成本口径", "订单利润已包含相应支出"],
    ],
  },
  trend: {
    title: "30 日趋势", illustration: <IndicatorArt inline kind="operatingProfit" />,
    rows: [
      ["日期范围", <>每次显示连续 <strong>30 天</strong></>],
      ["切换日期", "拖动折线逐日查看，轻点选中日期"],
    ],
    note: "趋势随团队筛选同步更新",
  },
  daily: {
    title: "每日经营明细", illustration: <IndicatorArt inline kind="recognizedOrders" />,
    rows: [
      ["入库资金占用", "当日入库且仍在库的订单，按累计支出减收入计算，不含押金收支。"],
      ["出库订单", "按实际出库日统计"],
      ["已核算订单", "按利润核算日统计，未结束的分期暂不计入。"],
      ["新增客户和需求", "按创建日期统计"],
      ["经营利润", <>订单利润<b>−</b>工作室净收支</>],
      ["工作室净收支", <>工作室支出<b>−</b>工作室收入</>],
      ["净利润", <>订单净利润<b>−</b>工作室净收支<small>订单净利润为订单利润减人员分润</small></>],
    ],
    note: "点击日期，可查看当天的分润排行榜",
  },
} satisfies Record<string, ReportHint>;

export function H5ReportHint({ kind, teamRule }: { kind: keyof typeof hints; teamRule?: string }) {
  const { title, illustration, rows, note }: ReportHint = hints[kind];
  const NoteIcon = kind === "daily" ? CalendarOutlined : InfoCircleOutlined;
  return <div className="h5-report-hint" data-kind={kind}>
    <div className="h5-report-hint__title">{illustration}{title}</div>
    <dl>
      {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      {teamRule && <div><dt>团队范围</dt><dd>{teamRule}</dd></div>}
    </dl>
    {note && <div className="h5-report-hint__note"><NoteIcon aria-hidden />{note}</div>}
  </div>;
}
