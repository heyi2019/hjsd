import { useId } from "react";
import "./IndicatorArt.css";

const marks = {
  add: "M0-10V10M-10 0H10",
  ok: "M-10 0L-3 7 10-8",
  time: "M0-10V0L8 5",
  up: "M0 11V-10M-9-1L0-10 9-1",
  down: "M0-11V10M-9 1L0 10 9 1",
  net: "M-9-4H9M-9 4H9",
  minus: "M-9 0H9",
  trend: "M-11 7L-4-1 1 3 10-8M2-8H10V0",
  warn: "M0-10V2M0 9v.3",
  yen: "M-8-9L0 0 8-9M0 0V11M-8 0H8M-8 6H8",
  split: "M-10 0H0M0 0V-8H9M0 0V8H9",
  edit: "M-9 9L-6 2 6-10 10-6-2 6Z",
  person: "M-8 9Q0-3 8 9M0-10A4 4 0 1 0 .1-10",
  day: "M-9-7H9V9H-9ZM-9-2H9M-4-9V-6M4-9V-6",
  next: "M-9-8L-1 0-9 8M1-8L9 0 1 8",
  link: "M-4-3L2-9Q12-12 9-2L5 2M4 3L-2 9Q-12 12-9 2L-5-2M-4 4L4-4",
} as const;

// 业务含义决定图形，同一指标跨页面和设备复用。
const indicators = {
  myCustomers: ["person", "purple", marks.person],
  todayDue: ["calendar", "orange", marks.yen],
  soonDue: ["calendar", "blue", marks.next],
  customers: ["people", "blue", null],
  recentCustomers: ["people", "orange", marks.day],
  newCustomers: ["person", "green", marks.add],
  partners: ["shop", "blue", null],
  recentPartners: ["shop", "orange", marks.day],
  newPartners: ["shop", "green", marks.add],
  requests: ["message", "blue", null],
  followUp: ["message", "orange", marks.time],
  linkedOrders: ["doc", "blue", marks.link],
  lifetimeProfit: ["chart", "green", marks.yen],
  overdueTerms: ["calendar", "red", marks.warn],
  totalFunds: ["bank", "blue", marks.yen],
  available: ["bag", "green", marks.ok],
  installmentFunds: ["layers", "teal", marks.time],
  account: ["card", "blue", marks.yen],
  opening: ["calendar", "blue", null],
  netFlow: ["chart", "blue", marks.net],
  difference: ["ledger", "orange", marks.warn],
  recognizedIncome: ["ledger", "green", marks.down],
  recognizedExpense: ["ledger", "orange", marks.up],
  operatingProfit: ["chart", "green", marks.trend],
  stockCost: ["box", "blue", marks.yen],
  orderProfit: ["doc", "green", marks.trend],
  assignedOrders: ["doc", "blue", marks.person],
  assignedProfit: ["chart", "green", marks.person],
  teamResults: ["people", "purple", marks.trend],
  pending: ["doc", "orange", marks.edit],
  unconfigured: ["doc", "red", marks.warn],
  commission: ["pie", "teal", marks.split],
  netProfit: ["ribbon", "purple", marks.yen],
  recognizedOrders: ["doc", "blue", marks.ok],
  orderIncome: ["doc", "green", marks.down],
  orderExpense: ["doc", "orange", marks.up],
  rebate: ["coin", "purple", marks.link],
  payrollExpense: ["envelope", "blue", marks.up],
  deduction: ["envelope", "orange", marks.minus],
  payrollCount: ["ledger", "purple", marks.yen],
  staff: ["card", "blue", marks.person],
  activeStaff: ["card", "green", marks.ok],
  teams: ["people", "purple", marks.split],
} as const;

export type Indicator = keyof typeof indicators;

export function IndicatorArt({ kind, inline = false, className }: {
  kind: Indicator;
  inline?: boolean;
  className?: string;
}) {
  const id = useId();
  const [shape, tint, mark] = indicators[kind];
  const classes = className ?? (inline ? "indicator-inline" : "desktop-metric-icon metric-art");
  return <svg className={`indicator-art ${classes}`} data-kind={inline ? undefined : kind} data-tint={tint}
    aria-hidden focusable="false" viewBox="0 0 100 100" stroke="white" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
    <defs>
      <linearGradient id={id} x2=".38" y2="1">
        <stop stopColor="var(--metric-art-highlight, white)" /><stop offset=".57" stopColor="currentColor" />
      </linearGradient>
      <linearGradient id={id + "-paper"} x2=".4" y2="1">
        <stop stopColor="white" /><stop offset="1" stopColor="#dfecff" />
      </linearGradient>
    </defs>
    <Shape shape={shape} id={id} />
    {mark && <g transform="translate(73 71)">
      <circle r="21" fill="currentColor" />
      <path d={mark} fill="none" strokeWidth="3.6" />
    </g>}
  </svg>;
}

function Shape({ shape, id }: { shape: (typeof indicators)[Indicator][0]; id: string }) {
  const glass = `url(#${id})`;
  const paper = `url(#${id}-paper)`;
  switch (shape) {
    case "person":
      return <>
        <path d="M13 76Q13 48 42 48T71 76Q71 84 42 84T13 76" fill={glass} strokeWidth="2" />
        <circle cx="42" cy="31" r="21" fill={glass} />
      </>;
    case "calendar":
      return <>
        <rect x="10" y="20" width="72" height="63" rx="8" fill={glass} />
        <rect x="15" y="36" width="62" height="41" rx="5" fill={paper} />
        <path d="M26 13v14M65 13v14" fill="none" stroke="currentColor" strokeWidth="7" />
        <path d="M25 48h8m8 0h8m8 0h8M25 61h8m8 0h8" fill="none" stroke="currentColor" strokeWidth="5" />
      </>;
    case "people":
      return <>
        <g transform="translate(32 12) scale(.76)">
        <path d="M13 76Q13 48 42 48T71 76Q71 84 42 84T13 76" fill={glass} strokeWidth="2" />
        <circle cx="42" cy="31" r="21" fill={glass} />
        </g>
        <path d="M13 76Q13 48 42 48T71 76Q71 84 42 84T13 76" fill={glass} strokeWidth="2" />
        <circle cx="42" cy="31" r="21" fill={glass} />
      </>;
    case "shop":
      return <>
        <rect x="13" y="31" width="66" height="51" rx="8" fill={glass} />
        <path d="M14 13H77L86 37Q76 55 66 38Q56 54 46 38Q36 54 26 38Q16 54 5 37Z" fill={glass} strokeWidth="2" />
        <rect x="25" y="54" width="18" height="28" rx="2" fill={paper} />
      </>;
    case "message":
      return <>
        <path d="M9 28Q9 16 21 16H71Q83 16 83 28V56Q83 66 71 66H41L20 83V66Q9 66 9 56Z" fill={glass} strokeWidth="2" />
        <path d="M24 34h41M24 48h25" fill="none" strokeWidth="4" />
      </>;
    case "doc":
      return <>
        <rect x="15" y="11" width="58" height="76" rx="8" fill={glass} />
        <rect x="22" y="19" width="44" height="59" rx="4" fill={paper} />
        <path d="M30 32h26M30 43h19M30 54h25" fill="none" stroke="currentColor" strokeWidth="4" />
      </>;
    case "chart":
      return <>
        <rect x="11" y="49" width="17" height="33" rx="4" fill={glass} />
        <rect x="33" y="32" width="17" height="50" rx="4" fill={glass} />
        <rect x="55" y="15" width="17" height="67" rx="4" fill={glass} />
      </>;
    case "bank":
      return <>
        <path d="M6 33L45 9 84 33Z" fill={glass} strokeWidth="2" />
        <g>
        <rect x="10" y="36" width="10" height="37" rx="3" fill={glass} />
        </g>
        <g>
        <rect x="30" y="36" width="10" height="37" rx="3" fill={glass} />
        </g>
        <g>
        <rect x="50" y="36" width="10" height="37" rx="3" fill={glass} />
        </g>
        <g>
        <rect x="70" y="36" width="10" height="37" rx="3" fill={glass} />
        </g>
        <rect x="6" y="74" width="79" height="10" rx="4" fill={glass} />
      </>;
    case "bag":
      return <>
        <path d="M33 29L21 10H67L55 29Q93 61 72 81Q44 92 16 81Q-5 61 33 29Z" fill={glass} strokeWidth="2" />
        <path d="M29 28H59" fill="none" strokeWidth="4" />
        <path d="M34 37l10 12 10-12m-10 12v17m-10-16h20M34 57h20" fill="none" strokeWidth="4" />
      </>;
    case "layers":
      return <>
        <g transform="translate(0 32)">
        <path d="M6 31L44 12 82 31 44 51Z" fill={glass} strokeWidth="2" />
        </g>
        <g transform="translate(0 16)">
        <path d="M6 31L44 12 82 31 44 51Z" fill={glass} strokeWidth="2" />
        </g>
        <g transform="translate(0 0)">
        <path d="M6 31L44 12 82 31 44 51Z" fill={glass} strokeWidth="2" />
        </g>
      </>;
    case "card":
      return <>
        <rect x="7" y="21" width="76" height="56" rx="10" fill={glass} />
        <circle cx="30" cy="43" r="11" fill={paper} />
        <path d="M17 65q13-21 26 0Z" fill={paper} strokeWidth="4" />
        <path d="M50 38h21M50 48h14" fill="none" strokeWidth="4" />
      </>;
    case "ledger":
      return <>
        <rect x="15" y="11" width="58" height="76" rx="8" fill={glass} />
        <rect x="22" y="19" width="44" height="59" rx="4" fill={paper} />
        <path d="M30 32h26M30 43h19M30 54h25" fill="none" stroke="currentColor" strokeWidth="4" />
        <path d="M9 29h13M9 45h13M9 61h13" fill="none" stroke="currentColor" strokeWidth="6" />
      </>;
    case "box":
      return <>
        <path d="M9 29L43 10 80 29 80 69 43 88 9 69Z" fill={glass} strokeWidth="2" />
        <path d="M9 29L43 49 80 29M43 49V87M26 20L61 40V54" fill="none" strokeWidth="3" />
      </>;
    case "pie":
      return <>
        <path d="M44 12A37 37 0 1 0 81 49H44Z" fill={glass} strokeWidth="2" />
        <path d="M51 10V42H83Q80 14 51 10" fill={glass} strokeWidth="2" />
      </>;
    case "ribbon":
      return <>
        <path d="M29 47L17 87 36 79 47 91 57 47" fill={glass} strokeWidth="4" />
        <circle cx="43" cy="37" r="29" fill={glass} />
        <path d="M43 19l5 11 12 1-9 9 2 12-10-6-11 6 3-12-10-9 12-1Z" fill={paper} strokeWidth="1" />
      </>;
    case "coin":
      return <>
        <circle cx="43" cy="49" r="37" fill={glass} />
        <circle cx="43" cy="49" r="30" fill={paper} />
        <circle cx="43" cy="49" r="26" fill={glass} />
        <path d="M34 37l10 12 10-12m-10 12v17m-10-16h20M34 57h20" fill="none" strokeWidth="4" />
      </>;
    case "envelope":
      return <>
        <rect x="8" y="23" width="77" height="55" rx="8" fill={glass} />
        <path d="M10 28L46 55 83 28" fill="none" strokeWidth="5" />
      </>;
  }
}
