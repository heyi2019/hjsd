import { useId } from "react";

const colors = { total: "#6dbaff", due: "#ffad17", paid: "#12d885", remaining: "#62addb", late: "#ff6266" };
export function ContractMetricArt({ kind, inline }: { inline?: boolean; kind: keyof typeof colors }) {
  const id = useId().replace(/:/g, "");
  const color = colors[kind];
  return <svg className="ledger-metric-art" data-kind={inline ? undefined : kind} viewBox="0 0 100 94" aria-hidden="true">
    <defs>
      <linearGradient id={id} x2=".75" y2="1">
        <stop stopColor="var(--ledger-art-glint, white)" /><stop offset=".38" stopColor={color} stopOpacity=".6" />
        <stop offset=".8" stopColor={color} /><stop offset="1" stopColor="var(--ledger-art-lowlight, white)" />
      </linearGradient>
    </defs>
    <ellipse cx="51" cy="82" rx="36" ry="5" fill={color} opacity="var(--ledger-art-shadow-opacity, .4)" filter="blur(4px)" />
    <g fill={`url(#${id})`} stroke="var(--ledger-art-glint, white)" strokeWidth="1.5" strokeLinejoin="round">
      {kind === "total" && <g transform="translate(16 6) skewX(-12) rotate(5)">
        <rect x="20" y="10" width="52" height="65" rx="8" /><rect x="10" width="52" height="65" rx="8" />
        <path d="M21 16h29M21 26h21M21 51q15-28 10-4t9-2l10-3" strokeWidth="3" fill="none" strokeLinecap="round" />
      </g>}
      {kind === "due" && <>
        {[58,46,34,22].map(y => <g key={y}><path d={`M30 ${y}v12a28 9 0 0 0 56 0v-12`} /><ellipse cx="58" cy={y} rx="28" ry="9" /></g>)}
        <circle cx="31" cy="60" r="22" /><circle cx="30" cy="60" r="18" />
        <path d="M22 49l8 11 8-11M30 60v12M22 61h16m-16 5h16" strokeWidth="3" fill="none" />
      </>}
      {kind === "paid" && <>
        <rect x="12" y="25" width="69" height="47" rx="9" transform="rotate(-14 12 25)" />
        <rect x="12" y="29" width="77" height="51" rx="10" /><path d="M34 52l11 11 22-23" fill="none" strokeWidth="6" strokeLinecap="round" />
      </>}
      {kind === "remaining" && <>
        <rect x="16" y="14" width="54" height="64" rx="7" /><path d="M27 31h31M27 42h23" strokeWidth="4" />
        <circle cx="66" cy="61" r="18" /><path d="M66 49v13l8 4" fill="none" strokeWidth="4" strokeLinecap="round" />
      </>}
      {kind === "late" && <>
        <rect x="11" y="17" width="72" height="60" rx="10" /><path d="M12 36h70M29 10v14m36-14v14" strokeWidth="5" strokeLinecap="round" />
        <path d="M25 48h7m7 0h7m7 0h7M25 60h7m7 0h7" strokeWidth="6" />
        <circle cx="75" cy="66" r="18" fill={color} /><path d="M75 56v11m0 7v1" strokeWidth="4" strokeLinecap="round" />
      </>}
    </g>
  </svg>;
}
