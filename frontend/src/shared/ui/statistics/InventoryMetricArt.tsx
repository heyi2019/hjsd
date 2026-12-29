import { useId } from "react";

function StockBoxes({ id }: { id: string }) {
  return <>
    <defs>
      <linearGradient id={`${id}-top`} x2=".75" y2="1">
        <stop stopColor="#71caff" /><stop offset=".52" stopColor="var(--ledger-art-glint, #edffff)" /><stop offset="1" stopColor="#5cb6ff" />
      </linearGradient>
      <linearGradient id={`${id}-left`} x2=".85" y2="1">
        <stop stopColor="var(--ledger-art-glint, #e1faff)" /><stop offset=".46" stopColor="#86cbff" /><stop offset=".9" stopColor="#3088f5" />
      </linearGradient>
      <linearGradient id={`${id}-right`} x2="1" y2=".85">
        <stop stopColor="#1b65ee" /><stop offset=".54" stopColor="#63b7ff" /><stop offset="1" stopColor="var(--ledger-art-glint, #d4f9ff)" />
      </linearGradient>
    </defs>
    {["translate(28 4)", "translate(5 46) scale(.54)"].map(transform =>
      <g key={transform} transform={transform} strokeLinejoin="round" stroke="var(--ledger-art-glint, #dcfaff)" strokeWidth="1.2">
        <path d="M0 15 33 0 66 15 33 30Z" fill={`url(#${id}-top)`} />
        <path d="M0 15 33 30V71L0 56Z" fill={`url(#${id}-left)`} />
        <path d="M33 30 66 15V56L33 71Z" fill={`url(#${id}-right)`} />
        <path d="M12 20.5 45 5.5 54 9.5 21 25V36L12 32Z" fill="#439eff" fillOpacity=".55" strokeWidth=".7" />
        <path d="M12 20.5 21 25" stroke="white" />
        <g transform="translate(48 51) skewY(-24)" stroke="none">
          <rect width="13" height="8" rx="1.4" fill="#ecffff" />
          <path d="M2 2H11M2 4H7M2 6H9" stroke="#87bdff" strokeWidth=".8" />
        </g>
      </g>)}
  </>;
}

function CoinStacks({ id }: { id: string }) {
  return <>
    <defs>
      <linearGradient id={`${id}-edge`}>
        <stop stopColor="#20b36a" /><stop offset=".1" stopColor="#78e59a" /><stop offset=".29" stopColor="var(--ledger-art-glint, #e4fff0)" />
        <stop offset=".52" stopColor="#6dde95" /><stop offset=".78" stopColor="#13ae69" /><stop offset="1" stopColor="#60ecab" />
      </linearGradient>
      <linearGradient id={`${id}-face`} x2=".92" y2=".58">
        <stop stopColor="#65d797" /><stop offset=".7" stopColor="var(--ledger-art-glint, #f0fff4)" /><stop offset="1" stopColor="#a3efbc" />
      </linearGradient>
    </defs>
    {[[66, 59, 5], [31, 71, 2]].map(([x, y, count]) =>
      <g key={x} transform={`translate(${x} ${y})`}>
        {Array.from({ length: count }, (_, i) =>
          <path key={i} transform={`translate(0 ${-10 * i})`} fill={`url(#${id}-edge)`} stroke="var(--ledger-art-glint, #dbffe5)"
            d="M-24 -10 Q0 0 24 -10V0 C24 13 -24 13 -24 0Z" />)}
        <g transform={`translate(0 ${-10 * count})`}>
          <ellipse rx="24" ry="9.7" fill={`url(#${id}-face)`} stroke="var(--ledger-art-glint, #c8ffdc)" strokeWidth="1.5" />
          <ellipse rx="22.5" ry="8.4" fill="none" stroke="#47c37d" strokeOpacity=".7" />
        </g>
      </g>)}
  </>;
}

function ClockFace({ id }: { id: string }) {
  return <>
    <defs>
      <linearGradient id={`${id}-rim`} x2=".6" y2="1">
        <stop stopColor="#ffb93d" /><stop offset=".2" stopColor="#ffdf96" /><stop offset=".5" stopColor="#ff9c16" />
        <stop offset=".74" stopColor="var(--ledger-art-glint, #fff0bc)" /><stop offset="1" stopColor="#ff8f05" />
      </linearGradient>
      <linearGradient id={`${id}-dial`} x2=".9" y2=".5">
        <stop stopColor="var(--ledger-art-lowlight, #fff)" /><stop offset=".75" stopColor="var(--ledger-art-lowlight, #fff7df)" /><stop offset="1" stopColor="var(--ledger-art-lowlight, #ffdc9d)" />
      </linearGradient>
    </defs>
    <circle cx="54" cy="44" r="38" fill={`url(#${id}-rim)`} stroke="#ffe798" />
    <ellipse cx="48" cy="44" rx="36" ry="37" stroke="var(--ledger-art-glint, #fff5cf)" fill={`url(#${id}-rim)`} />
    <ellipse cx="48" cy="44" rx="31" ry="32" stroke="#ffb431" strokeWidth="2" fill={`url(#${id}-dial)`} />
    <path d="M48 16V19M48 69V72M21 44H24M72 44H75" stroke="#ffbe44" strokeWidth="2.5" strokeLinecap="round" />
    <path d="M48 24V44L62 53" fill="none" stroke="#ff9600" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="48" cy="44" r="3.5" fill="#ffab14" stroke="#fff2be" />
  </>;
}

function WarningTriangle({ id }: { id: string }) {
  return <>
    <defs>
      <linearGradient id={`${id}-rim`} x2=".45" y2="1">
        <stop stopColor="#ff745e" /><stop offset=".48" stopColor="var(--ledger-art-glint, #ffd7c8)" /><stop offset="1" stopColor="#fa4633" />
      </linearGradient>
      <linearGradient id={`${id}-face`} x2=".75" y2="1">
        <stop stopColor="#ffcbb9" /><stop offset=".42" stopColor="#ff5c46" /><stop offset=".72" stopColor="#ff8e77" />
        <stop offset="1" stopColor="#ff402b" />
      </linearGradient>
    </defs>
    <path d="M39 11Q50 -3 61 11L96 69Q102 82 87 82H14Z" fill={`url(#${id}-rim)`} stroke="#ffb4a6" />
    <path d="M38 12Q46 0 54 12L89 69Q96 82 81 82H11Q-4 82 3 69Z" fill={`url(#${id}-face)`} stroke="var(--ledger-art-glint, #ffdfd4)" strokeWidth="2" />
    <path d="M42 16Q46 9 50 16L84 70Q88 77 80 77H12Q4 77 8 70Z" fill="none" stroke="var(--ledger-art-glint, #fff2e6)" strokeOpacity=".64" />
    <path d="M42 34Q42 29 46 29Q50 29 50 34L49 54Q46 59 43 54Z" fill="white" />
    <circle cx="46" cy="66" r="4" fill="white" />
  </>;
}

const art = { stock: StockBoxes, cost: CoinStacks, aging: ClockFace, overdue: WarningTriangle };
const shadow = { stock: "#003ed9", cost: "#19b664", aging: "#fe930c", overdue: "#ff4932" };

export function InventoryMetricArt({ kind, inline }: { inline?: boolean; kind: keyof typeof art }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const Illustration = art[kind];
  return (
    <svg className="inventory-metric-art ledger-metric-art" data-kind={inline ? undefined : kind} viewBox="0 0 100 94" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={`${id}-shadow`}>
          <stop stopColor={shadow[kind]} stopOpacity="var(--ledger-art-shadow-opacity, .54)" />
          <stop offset="1" stopColor={shadow[kind]} stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="50" cy="82" rx="50" ry="11" fill={`url(#${id}-shadow)`} />
      <Illustration id={id} />
    </svg>
  );
}
