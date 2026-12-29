import { useId } from "react";

function Clipboard({ id }: { id: string }) {
  return <>
    <defs>
      <linearGradient id={`${id}-rim`} x2=".7" y2="1">
        <stop stopColor="var(--ledger-art-glint, #f1ffff)" /><stop offset=".45" stopColor="#86caff" />
        <stop offset=".8" stopColor="#217afb" /><stop offset="1" stopColor="var(--ledger-art-glint, #adf2ff)" />
      </linearGradient>
      <linearGradient id={`${id}-face`} x2=".85" y2="1">
        <stop stopColor="var(--ledger-art-glint, #b4e6ff)" /><stop offset=".39" stopColor="#5ca6ff" />
        <stop offset=".73" stopColor="#3286f6" /><stop offset="1" stopColor="var(--ledger-art-glint, #a4e7ff)" />
      </linearGradient>
      <linearGradient id={`${id}-clip`} x2=".85" y2=".55">
        <stop stopColor="#fff" /><stop offset=".5" stopColor="#72c5ff" /><stop offset="1" stopColor="#3190ff" />
      </linearGradient>
    </defs>
    <g transform="rotate(8 50 46)">
      <rect x="22" y="12" width="62" height="70" rx="9" fill={`url(#${id}-rim)`} stroke="#b7eaff" />
      <rect x="16" y="13" width="62" height="70" rx="9" fill={`url(#${id}-face)`} stroke="var(--ledger-art-glint, #e2f8ff)" strokeWidth="1.6" />
      <rect x="19" y="16" width="56" height="64" rx="7" fill="none" stroke="#fff" strokeOpacity=".42" />
      <path d="M20 49V24Q20 17 27 17H67Z" fill="#fff" opacity=".16" />
      <path d="M32 26V16H66V26Q66 29 62 29H36Q32 29 32 26Z" fill="#276fe6" opacity=".6" />
      <path d="M30 22V15Q30 11 34 11H40A8 8 0 0 1 56 11H62Q66 11 66 15V22Q66 25 63 25H33Q30 25 30 22Z"
        fill={`url(#${id}-clip)`} stroke="var(--ledger-art-glint, #d7f8ff)" strokeWidth="1.7" />
      <circle cx="48" cy="11" r="3.3" fill="#2379f5" stroke="#b4eaff" strokeWidth="1.4" />
      <g strokeLinecap="round" strokeWidth="4.5">
        <path d="M30 39H63M30 52H63M30 65H51" stroke="#2475dd" opacity=".55" />
        <path d="M30 37H63M30 50H63M30 63H51" stroke="#e5f8ff" />
      </g>
    </g>
  </>;
}

function Hourglass({ id }: { id: string }) {
  return <>
    <defs>
      <linearGradient id={`${id}-gold`}>
        <stop stopColor="#f59412" /><stop offset=".16" stopColor="var(--ledger-art-glint, #fff1be)" /><stop offset=".46" stopColor="#ffc95c" />
        <stop offset=".71" stopColor="#ed8914" /><stop offset=".92" stopColor="var(--ledger-art-glint, #ffe9ab)" /><stop offset="1" stopColor="#ffac26" />
      </linearGradient>
      <linearGradient id={`${id}-glass`}>
        <stop stopColor="#ffb843" /><stop offset=".13" stopColor="var(--ledger-art-lowlight, #fffef6)" /><stop offset=".54" stopColor="var(--ledger-art-lowlight, #ffe6b3)" />
        <stop offset=".8" stopColor="var(--ledger-art-lowlight, #fffefa)" /><stop offset="1" stopColor="#f6a525" />
      </linearGradient>
      <linearGradient id={`${id}-sand`} x2=".2" y2="1">
        <stop stopColor="#ffdd75" /><stop offset=".75" stopColor="#ffae15" /><stop offset="1" stopColor="#f58d02" />
      </linearGradient>
    </defs>
    <ellipse cx="50" cy="76" rx="31" ry="7" fill="#ffdc7d" stroke="#ffaf12" />
    <path d="M24 14Q24 34 43 43Q48 46 43 49Q24 59 24 76Q50 85 76 76Q76 59 57 49Q52 46 57 43Q76 34 76 14Z"
      fill={`url(#${id}-glass)`} stroke="#ffbe47" strokeWidth="1.5" />
    <path d="M31 26Q34 34 47 42L50 46L53 42Q66 34 69 26Z M29 75Q50 56 71 75Q50 81 29 75Z"
      fill={`url(#${id}-sand)`} />
    <ellipse cx="50" cy="26" rx="19" ry="3.5" fill="#ffd567" stroke="#ffeb9a" />
    <path d="M50 43V59M50 62V63" stroke="#f79a09" strokeLinecap="round" strokeWidth="1.6" />
    <path d="M29 17Q30 32 44 39 M43 52Q31 59 29 72 M70 62Q66 56 57 51" stroke="white"
      fill="none" strokeWidth="2.8" strokeLinecap="round" opacity=".85" />
    {[11, 76].map(y => <path key={y} transform={`translate(50 ${y})`}
      d="M-31 0C-31 8 31 8 31 0V6C31 14 -31 14 -31 6Z" fill={`url(#${id}-gold)`} stroke="var(--ledger-art-glint, #fff3cd)" />)}
    <ellipse cx="50" cy="11" rx="31" ry="6" fill="#ffe8ab" stroke="var(--ledger-art-glint, #fffaf0)" strokeWidth="1.6" />
    <ellipse cx="50" cy="10.5" rx="25" ry="3.5" fill={`url(#${id}-glass)`} />
  </>;
}

function CompletionMedal({ id }: { id: string }) {
  return <>
    <defs>
      <linearGradient id={`${id}-edge`} x2=".1" y2="1">
        <stop stopColor="var(--ledger-art-glint, #c3ffe1)" /><stop offset=".27" stopColor="#3ac885" /><stop offset=".5" stopColor="var(--ledger-art-glint, #d7fff0)" />
        <stop offset=".82" stopColor="#28c57d" /><stop offset="1" stopColor="#8df4bf" />
      </linearGradient>
      <linearGradient id={`${id}-face`} x2=".86" y2=".78">
        <stop stopColor="var(--ledger-art-glint, #e4fff0)" /><stop offset=".25" stopColor="#9cf4c6" />
        <stop offset=".56" stopColor="#48d98f" /><stop offset="1" stopColor="#8dfac5" />
      </linearGradient>
    </defs>
    <g transform="rotate(-18 50 45)">
      <ellipse cx="54" cy="46" rx="36" ry="39" fill={`url(#${id}-edge)`} stroke="#9ceec2" />
      <ellipse cx="46" cy="44" rx="36" ry="39" fill={`url(#${id}-face)`} stroke="var(--ledger-art-glint, #eafff3)" strokeWidth="2" />
      <ellipse cx="46" cy="44" rx="32.4" ry="35.7" fill="none" stroke="#fff" strokeOpacity=".6" />
      <path d="M14 39C17 11 43 1 61 13Q36 20 14 52Z" fill="white" opacity=".23" />
    </g>
    <g strokeLinecap="round" strokeLinejoin="round" fill="none" strokeWidth="8">
      <path d="M29 46L42 58 66 34" stroke="#149e62" opacity=".55" />
      <path d="M28 43L41 55 65 31" stroke="#f8fffd" />
    </g>
  </>;
}

function CancelledFolder({ id }: { id: string }) {
  return <>
    <defs>
      <linearGradient id={`${id}-back`} x2=".4" y2="1">
        <stop stopColor="var(--ledger-art-glint, #e0eafa)" /><stop offset=".62" stopColor="#8ca5d0" /><stop offset="1" stopColor="#667fae" />
      </linearGradient>
      <linearGradient id={`${id}-front`} x2=".64" y2=".86">
        <stop stopColor="var(--ledger-art-glint, #f6fbff)" /><stop offset=".34" stopColor="#c7d8ef" /><stop offset=".78" stopColor="#98b1d9" />
        <stop offset="1" stopColor="#b5caea" />
      </linearGradient>
      <linearGradient id={`${id}-disc`} x2=".88" y2="1">
        <stop stopColor="#fff" /><stop offset=".55" stopColor="#d1def0" /><stop offset="1" stopColor="#acc1df" />
      </linearGradient>
    </defs>
    <g strokeLinejoin="round" strokeWidth="1.6">
      <path d="M11 24L27 11Q30 8 36 9L76 15Q84 16 84 24V66L67 80L11 72Z" fill={`url(#${id}-back)`} stroke="var(--ledger-art-glint, #cbdaf3)" />
      <path d="M19 61V21Q19 16 24 17L70 23Q76 24 76 29V69Z" fill="var(--ledger-art-lowlight, #e4edfa)" stroke="white" />
      <path d="M9 27Q9 20 16 21L33 23Q36 23 38 26L43 33L62 36Q69 37 69 44V75Q69 81 62 80L16 73Q9 72 9 65Z"
        fill={`url(#${id}-front)`} stroke="var(--ledger-art-glint, #edf6ff)" />
      <path d="M13 29V65Q13 69 17 70L51 75" stroke="#fff" opacity=".55" fill="none" />
      <circle cx="77" cy="65" r="21.5" fill={`url(#${id}-back)`} />
      <circle cx="74" cy="63" r="21" fill={`url(#${id}-disc)`} stroke="var(--ledger-art-glint, #f5fcff)" />
    </g>
    <path d="M66 56L82 72M66 72L82 56" stroke="var(--ledger-art-glint, #f5fcff)" strokeWidth="6" strokeLinecap="round" />
    <path d="M66 55L82 71M66 71L82 55" stroke="#7790ba" strokeWidth="4.5" strokeLinecap="round" />
  </>;
}

const illustrations = {
  total: { Art: Clipboard, shadow: "#004fdb" },
  active: { Art: Hourglass, shadow: "#ff9702" },
  completed: { Art: CompletionMedal, shadow: "#1cd58f" },
  cancelled: { Art: CancelledFolder, shadow: "#607eb3" },
};

export function OrderMetricArt({ kind, inline }: { inline?: boolean; kind: keyof typeof illustrations }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const { Art, shadow } = illustrations[kind];
  return (
    <svg className="order-metric-art ledger-metric-art" data-kind={inline ? undefined : kind} viewBox="0 0 100 94" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={`${id}-shadow`}>
          <stop stopColor={shadow} stopOpacity="var(--ledger-art-shadow-opacity, .48)" />
          <stop offset="1" stopColor={shadow} stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="50" cy="84" rx="48" ry="10" fill={`url(#${id}-shadow)`} />
      <Art id={id} />
    </svg>
  );
}
