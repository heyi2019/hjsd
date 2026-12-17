import { useId } from "react";

/** 总额和账户共用同一钱包，只有总额图标带前景金币。 */
export function H5FundsWallet({ teal = false, coin = false }: { teal?: boolean; coin?: boolean }) {
  const id = useId();
  const base = teal ? "var(--chart-3)" : "var(--chart-2)";
  const edge = teal ? "darkcyan" : "var(--chart-1)";
  return <svg className="h5-funds-wallet" viewBox="0 0 36 36" width="28" height="28" aria-hidden="true">
    <defs>
      <linearGradient id={id} x1=".2" y1="0" x2=".8" y2="1">
        <stop stopColor={base} /><stop offset="1" stopColor={edge} />
      </linearGradient>
      <linearGradient id={id + "-light"} x1="0" y1="0" x2=".5" y2="1">
        <stop stopColor="white" stopOpacity=".48" /><stop offset="1" stopColor="white" stopOpacity="0" />
      </linearGradient>
      <linearGradient id={id + "-gold"} x1="0" y1="0" x2=".3" y2="1">
        <stop stopColor="lemonchiffon" /><stop offset=".35" stopColor="var(--chart-5)" />
        <stop offset="1" stopColor="orange" />
      </linearGradient>
    </defs>
    <path fill={edge} d="M3 12q0-4 4-5l17-5q4-1 4 3v8Z" />
    <rect x="3" y="7" width="27" height="17" rx="4" fill="var(--brand-200)" />
    <rect x="2" y="9" width="30" height="23" rx="5" fill={`url(#${id})`} />
    <rect x="2" y="9" width="30" height="23" rx="5" fill={`url(#${id}-light)`} />
    <rect x="4" y="11" width="26" height="19" rx="3" fill="none" stroke="white" strokeOpacity=".68" strokeWidth=".6" strokeDasharray="1.5 1" />
    <rect x="21" y="16" width="13" height="10" rx="4" fill={edge} stroke={base} strokeWidth=".7" />
    <circle cx="26" cy="21" r="2.6" fill={`url(#${id}-gold)`} />
    {coin && <g stroke="white">
      <circle cx="26" cy="26" r="8.5" fill={`url(#${id}-gold)`} strokeWidth=".8" />
      <path d="m23 22 3 4 3-4m-6 4h6m-6 2h6m-3-2v5" fill="none" strokeLinecap="round" strokeWidth="1.15" />
    </g>}
  </svg>;
}
