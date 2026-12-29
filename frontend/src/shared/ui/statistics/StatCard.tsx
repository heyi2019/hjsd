/** 指标卡：资金/经营概览的统一容器，金额一律以字符串传入。 */
import "@h5/shared/ui/H5StatCards.css";
import type { ReactNode } from "react";
import { CalendarOutlined, ClockCircleOutlined, ContainerOutlined, DollarOutlined, FundOutlined, SafetyCertificateOutlined, TeamOutlined, UserAddOutlined, WalletOutlined } from "@ant-design/icons";
import { MetricArt, type MetricIllustration } from "./MetricArt";
import { MoneyText } from "../MoneyText";
import { HelpHint } from "../HelpHint";

/** 卡面语气：warn 只用于有风险但不是负数的场景。 */
export type StatTone = "plain" | "income" | "expense" | "warn";

export function StatCard(props: {
  label: string;
  icon?: ReactNode;
  labelIcon?: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  hintPersistent?: boolean;
  tone?: StatTone;
  pressed?: boolean;
  onClick?: () => void;
  testId?: string;
}) {
  const interactive = Boolean(props.onClick);
  return (
    <div
      className={`ui-stat ui-stat--${props.tone ?? "plain"}${interactive ? " ui-stat--interactive" : ""}`}
      data-testid={props.testId}
      aria-pressed={interactive ? props.pressed : undefined}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={props.onClick}
      onKeyDown={interactive ? (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          props.onClick?.();
        }
      } : undefined}
    >
      {props.icon}
      <span className="ui-stat__label muted">{props.labelIcon && <span aria-hidden className="ui-stat__art">{props.labelIcon}</span>}{props.hint && !props.hintPersistent ? <HelpHint label={props.label} text={props.label}>{props.hint}</HelpHint> : props.label}</span>
      <span className="ui-stat__value">{props.value}</span>
      {props.hint && props.hintPersistent ? <span className="ui-stat__hint muted">{props.hint}</span> : null}
    </div>
  );
}

const metricIcons = {
  wallet: WalletOutlined, coins: DollarOutlined, chart: FundOutlined, shield: SafetyCertificateOutlined,
  list: ContainerOutlined, team: TeamOutlined, user: UserAddOutlined, calendar: CalendarOutlined, clock: ClockCircleOutlined,
};

export function StatRow(props: {
  illustrations?: (keyof typeof metricIcons | MetricIllustration)[];
  className?: string;
  items: {
    label: string;
    icon?: ReactNode;
    labelIcon?: ReactNode;
    /** 未传则显示 "-"。金额以字符串透传，此处不做任何加减。 */
    amount?: string | number | null;
    /** count=计数（整数原样显示）；money=金额（千分位两位小数）。默认按 amount 推断。 */
    kind?: "count" | "money";
    yuan?: boolean;
    hint?: ReactNode;
    hintPersistent?: boolean;
    pressed?: boolean;
    onClick?: () => void;
    testId?: string;
    /** auto：按金额正负自动上色（中国区惯例：正红负绿）。 */
    tone?: StatTone | "auto";
  }[];
}) {
  return (
    <div className={`ui-stat-row${props.className ? ` ${props.className}` : ""}`}>
      {props.items.map((item, index) => {
        const illustration = props.illustrations?.[index];
        const Icon = typeof illustration === "string" ? metricIcons[illustration] : null;
        const artwork = Array.isArray(illustration)
          ? <MetricArt illustration={illustration} />
          : Icon && <Icon aria-hidden className="desktop-metric-icon" />;
        const kind = item.kind ?? (typeof item.amount === "number" ? "count" : "money");
        const isBlank = item.amount === undefined || item.amount === null;
        const value = isBlank ? (
          "-"
        ) : kind === "count" ? (
          String(item.amount)
        ) : (
          <MoneyText
            value={item.amount}
            yuan={item.yuan}
            tone={item.tone === "warn" ? "plain" : (item.tone ?? "plain")}
          />
        );
        return (
          <StatCard
            key={item.label}
            label={item.label}
            icon={item.icon ?? artwork}
            labelIcon={item.labelIcon}
            value={value}
            hint={item.hint}
            hintPersistent={item.hintPersistent}
            tone={item.tone === "auto" ? "plain" : item.tone}
            pressed={item.pressed}
            onClick={item.onClick}
            testId={item.testId}
          />
        );
      })}
    </div>
  );
}
