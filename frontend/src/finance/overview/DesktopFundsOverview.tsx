import { ChartLegendMarker } from "@/shared/ui/charts/ChartLegend";
import { HelpHint } from "@/shared/ui/HelpHint";
import type { ReactNode } from "react";
import { CalendarOutlined, CheckCircleFilled, DownloadOutlined, ExclamationCircleFilled, FundOutlined, UploadOutlined, WalletOutlined } from "@ant-design/icons";
import { Tooltip } from "antd";
import type { FinanceOverview } from "../../shared/api/types/finance";
import { money } from "../../shared/lib/format";
import { MoneyText, StatCard, StatRow } from "../../shared/ui";
import { MetricArt } from "@/shared/ui/statistics/MetricArt";
import { fundsComposition } from "./fundsComposition";
import "./DesktopFundsOverview.css";

const colors = ["var(--desk-blue)", "var(--chart-3)", "var(--chart-5)", "var(--desk-accent)"];

export function DesktopFundsCapital({ overview, items, help }: {
  overview: FinanceOverview;
  items: { label: string; value: string; onClick?: () => void; hint?: string }[];
  help: ReactNode;
}) {
  const { total_funds, period } = overview;
  const { slices, showShares, matchesTotal } = fundsComposition(total_funds, items);
  const longTotal = money(total_funds).length > 10;
  const longLegend = items.some(item => money(item.value).length > 10);
  return <section className="visual-panel finance-capital" aria-label="资金构成">
    <header>
      <h3 aria-label="资金构成"><HelpHint label="资金构成" text="资金构成">{help}</HelpHint></h3>
      <span>截至 {period.as_of}</span>
    </header>
    <div className="funds-composition" data-shares={showShares}>
      <div className="funds-total" data-long={longTotal || undefined}>
        {showShares && <svg viewBox="0 0 120 120" aria-hidden>
          {slices.map(({ label, share, start }, index) => share > 0 && <circle key={label}
            cx="60" cy="60" r="51" pathLength="100" fill="none" stroke={colors[index]} strokeWidth="15"
            strokeDasharray={`${share === 100 ? share : share - Math.min(.45, share / 5)} 100`}
            strokeDashoffset={-start} transform="rotate(-90 60 60)" />)}
        </svg>}
        <div className="funds-total-content">
          <MetricArt illustration={["wallet", "blue"]} />
          <StatCard label="资金总额" value={<MoneyText value={total_funds} yuan />} />
        </div>
      </div>
      <div className="funds-legend" data-long={longLegend || undefined}>
        {slices.map(({ label, value, precisePercent }, index) => (
          <StatCard key={label} label={label} hint={items[index].hint}
            icon={<ChartLegendMarker size={10} color={colors[index]} />}
            value={items[index].onClick ? <button type="button" className="funds-detail-link funds-share funds-occupation-link"
              aria-label={`查看${label}明细`} onClick={items[index].onClick}><MoneyText value={value} />
              {showShares && <span>{precisePercent}</span>}</button> : <Tooltip trigger={["focus", "hover"]}
              title={`${label} · ${money(value)} 元${showShares ? "（" + precisePercent + "）" : ""}`}>
              <span className="funds-share" tabIndex={0}>
                <MoneyText value={value} />{showShares && <span>{precisePercent}</span>}
              </span>
            </Tooltip>} />
        ))}
        {!showShares && <span className="muted">{!matchesTotal ? "分项合计与资金总额不一致" : items.some(item => Number(item.value) < 0)
          ? "含负数，仅展示金额" : "合计为零，暂无占比"}</span>}
      </div>
    </div>
  </section>;
}

const periodIcons = [WalletOutlined, DownloadOutlined, UploadOutlined, FundOutlined];

export function DesktopFundsPeriod({ overview, items, help, onPending }: { onPending?: () => void;
  overview: FinanceOverview;
  items: { label: string; amount: string }[];
  help: ReactNode;
}) {
  const Difference = onPending ? "button" : "div";
  const { period, open_count, open_difference } = overview;
  const long = items.some(item => money(item.amount).length > 12);
  return <section className="visual-panel funds-period" aria-label="本期资金变化" data-long={long || undefined}>
    <header>
      <h3 aria-label="本期资金变化"><HelpHint label="本期资金变化" text="本期资金变化">{help}</HelpHint></h3>
      <span><CalendarOutlined aria-hidden /> {period.start} 至 {period.end}</span>
    </header>
    <StatRow items={items.map((item, index) => {
      const Icon = periodIcons[index];
      return { ...item, icon: <Icon aria-hidden /> };
    })} />
    <div className="finance-period-transfers" role="group" aria-label="本期内部划转与校准">
      <span>转入 <MoneyText value={period.transfer_in} /> 元</span>
      <span>转出 <MoneyText value={period.transfer_out} /> 元</span>
      <span>余额校准 <MoneyText value={period.adjustment} /> 元</span>
    </div>
    <Difference onClick={onPending} type={onPending ? "button" : undefined} className="funds-difference" data-pending={open_count > 0 || undefined}>
      {open_count > 0 ? <ExclamationCircleFilled aria-hidden /> : <CheckCircleFilled aria-hidden />}
      <span>累计待核销对账差异 <strong>{open_count} 笔</strong>{open_count > 0 &&
        <>，逐笔绝对值合计 <MoneyText value={open_difference} strong /> 元</>}</span>
    </Difference>
  </section>;
}

export function DesktopPoolName({ name, index }: { name: string; index: number }) {
  return <span className="funds-account-name">
    <MetricArt illustration={["wallet", index % 2 ? "teal" : "blue"]} />
    <span>{name}</span>
  </span>;
}

/** 逐户对比条嵌在可用余额列中，按金额绝对值缩放，只用于绘图。 */
export function BalanceBar({ value, maximum, index }: { value: string; maximum: number; index: number }) {
  const amount = Number(value);
  return <span className="funds-balance-bar" aria-hidden>
    <svg viewBox="0 0 100 4" preserveAspectRatio="none">
      <rect width={maximum ? 100 * Math.abs(amount) / maximum : 0} height="4"
        fill={amount < 0 ? "var(--color-error)" : colors[index % 2]} />
    </svg>
  </span>;
}
