import { useId } from "react";
import "./FinanceMetricArt.css";

const tints = {
  studioIn: "green",
  studioOut: "orange",
  net: "blue",
  studioCount: "purple",
  flowIn: "green",
  flowOut: "orange",
  ledger: "purple",
  investment: "green",
  withdrawal: "orange",
  voucher: "purple",
  payable: "blue",
  paid: "green",
  remaining: "orange",
  held: "blue",
  deposit: "purple",
  released: "green",
  lost: "orange",
  matched: "green",
  open: "orange",
  resolved: "blue",
  calibrated: "purple",
} as const;

export type FinanceMetric = keyof typeof tints;

export function FinanceMetricArt({ kind, inline = false }: { kind: FinanceMetric; inline?: boolean }) {
  const id = useId();
  return <svg aria-hidden focusable="false" className={inline ? "finance-inline-art" : "desktop-metric-icon metric-art finance-metric-art"}
    data-kind={inline ? undefined : kind} data-metric={kind} data-tint={tints[kind]} viewBox="0 0 100 100" stroke="white" strokeWidth="1.4"
    strokeLinejoin="round" strokeLinecap="round">
    <defs>
      <linearGradient id={id} x2=".42" y2="1">
        <stop stopColor="var(--metric-art-highlight, white)" />
        <stop offset=".54" stopColor="currentColor" />
      </linearGradient>
      <linearGradient id={`${id}-paper`} x2=".42" y2="1">
        <stop stopColor="white" /><stop offset=".54" stopColor="#f6fbff" /><stop offset="1" stopColor="#bcd6f5" />
      </linearGradient>
      <linearGradient id={`${id}-coin`} x2=".42" y2="1">
        <stop stopColor="#fff4b6" /><stop offset=".54" stopColor="#ffc245" /><stop offset="1" stopColor="#df8111" />
      </linearGradient>
    </defs>
    <Shape kind={kind} id={id} />
  </svg>;
}

function Shape({ kind, id }: { kind: FinanceMetric; id: string }) {
  const glass = `url(#${id})`;
  const paper = `url(#${id}-paper)`;
  const coin = `url(#${id}-coin)`;
  switch (kind) {
    case "studioIn":
      return <>
        <rect x="10" y="27" width="74" height="56" rx="13" fill={glass} />
        <path d="M19 33l43-18 7 19Z" fill={paper} stroke="white" strokeWidth="3" />
        <rect x="10" y="34" width="75" height="50" rx="12" fill={glass} />
        <rect x="60" y="49" width="30" height="19" rx="7" fill={paper} />
        <circle cx="69" cy="58" r="3" fill="currentColor" />
        <circle cx="73" cy="70" r="19" fill={glass} />
        <path d="M73 59v21m-9-9 9 9 9-9" fill="none" stroke="white" strokeWidth="3" />
      </>;
    case "studioOut":
      return <>
        <rect x="10" y="27" width="74" height="56" rx="13" fill={glass} />
        <path d="M19 33l43-18 7 19Z" fill={paper} stroke="white" strokeWidth="3" />
        <rect x="10" y="34" width="75" height="50" rx="12" fill={glass} />
        <rect x="60" y="49" width="30" height="19" rx="7" fill={paper} />
        <circle cx="69" cy="58" r="3" fill="currentColor" />
        <circle cx="73" cy="70" r="19" fill={glass} />
        <path d="M73 81V60m-9 9 9-9 9 9" fill="none" stroke="white" strokeWidth="3" />
      </>;
    case "net":
      return <>
        <rect x="12" y="64" width="16" height="20" rx="4" fill={glass} />
        <rect x="33" y="48" width="16" height="36" rx="4" fill={glass} />
        <rect x="54" y="31" width="16" height="53" rx="4" fill={glass} />
        <circle cx="71" cy="65" r="20" fill={glass} />
        <path d="M61 61h20M61 69h20" fill="none" stroke="white" strokeWidth="3" />
      </>;
    case "studioCount":
      return <>
        <rect x="19" y="12" width="57" height="75" rx="9" fill={glass} />
        <rect x="25" y="17" width="45" height="62" rx="5" fill={paper} />
        <path d="M33 32h26M33 43h17M33 54h21" fill="none" stroke="currentColor" strokeWidth="3" />
        <rect x="32" y="8" width="31" height="12" rx="5" fill={glass} />
        <circle cx="73" cy="70" r="19" fill={glass} />
        <path d="M64 64h17m-17 7h17m-17 7h12" fill="none" stroke="white" strokeWidth="3" />
      </>;
    case "flowIn":
      return <>
        <rect x="10" y="58" width="76" height="25" rx="9" fill={glass} />
        <rect x="19" y="65" width="57" height="6" rx="3" fill={paper} />
        <circle cx="32" cy="38" r="19" fill={coin} />
        <path d="M28 33l4 5 4-5m-4 5v7m-4-6h8m-8 3h8" fill="none" stroke="white" strokeWidth="2" />
        <path d="M69 12V53M56 40l13 13 13-13" fill="none" stroke="currentColor" strokeWidth="8" />
      </>;
    case "flowOut":
      return <>
        <rect x="10" y="58" width="76" height="25" rx="9" fill={glass} />
        <rect x="19" y="65" width="57" height="6" rx="3" fill={paper} />
        <circle cx="32" cy="38" r="19" fill={coin} />
        <path d="M28 33l4 5 4-5m-4 5v7m-4-6h8m-8 3h8" fill="none" stroke="white" strokeWidth="2" />
        <path d="M69 53V12M56 25l13-13 13 13" fill="none" stroke="currentColor" strokeWidth="8" />
      </>;
    case "ledger":
      return <>
        <rect x="17" y="12" width="65" height="75" rx="9" fill={glass} />
        <rect x="26" y="17" width="49" height="62" rx="5" fill={paper} />
        <path d="M36 30h28M36 41h28M36 52h28M50 30v34" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M12 28h13M12 47h13M12 66h13" fill="none" stroke="currentColor" strokeWidth="6" />
      </>;
    case "investment":
      return <>
        <path d="M15 54Q16 31 45 31L64 20 65 35 76 44H88V62L75 65 68 82H56V74H35V82H23L18 65Q5 63 9 49Z" fill={glass} stroke="white" strokeWidth="3" />
        <circle cx="65" cy="46" r="3" fill="#234" />
        <circle cx="38" cy="20" r="13" fill={coin} />
        <path d="M34 15l4 5 4-5m-4 5v7m-4-6h8m-8 3h8" fill="none" stroke="white" strokeWidth="2" />
        <path d="M27 36h22" fill="none" stroke="white" strokeWidth="3" />
      </>;
    case "withdrawal":
      return <>
        <rect x="13" y="11" width="70" height="70" rx="10" fill={glass} />
        <rect x="23" y="19" width="50" height="24" rx="5" fill={paper} />
        <rect x="20" y="49" width="56" height="8" rx="4" fill="#354a68" />
        <path d="M28 54H67L77 88H19Z" fill={paper} stroke="white" strokeWidth="3" />
        <circle cx="48" cy="71" r="10" fill={glass} />
      </>;
    case "voucher":
      return <>
        <path d="M9 26H87V44Q74 51 87 59V77H9V59Q21 51 9 44Z" fill={glass} stroke="white" strokeWidth="3" />
        <path d="M60 31v7m0 7v7m0 7v7M20 38h24M20 49h18" fill="none" stroke="white" strokeWidth="3" />
        <circle cx="72" cy="64" r="14" fill={coin} />
        <path d="M72 55v18m-9-9h18" fill="none" stroke="white" strokeWidth="3" />
      </>;
    case "payable":
      return <>
        <rect x="9" y="28" width="77" height="53" rx="10" fill={glass} />
        <path d="M11 34L47 61 84 34" fill={paper} stroke="white" strokeWidth="3" />
        <rect x="26" y="14" width="44" height="28" rx="6" fill={paper} />
        <path d="M35 24h25M35 32h17" fill="none" stroke="currentColor" strokeWidth="3" />
        <path d="M10 36L47 61 85 36V72Q85 82 74 82H20Q10 82 10 72Z" fill={glass} stroke="white" strokeWidth="3" />
        <circle cx="48" cy="62" r="15" fill={coin} />
        <path d="M44 57l4 5 4-5m-4 5v7m-4-6h8m-8 3h8" fill="none" stroke="white" strokeWidth="2" />
      </>;
    case "paid":
      return <>
        <rect x="9" y="28" width="77" height="53" rx="10" fill={glass} />
        <path d="M11 34L47 61 84 34" fill={paper} stroke="white" strokeWidth="3" />
        <rect x="26" y="14" width="44" height="28" rx="6" fill={paper} />
        <path d="M35 24h25M35 32h17" fill="none" stroke="currentColor" strokeWidth="3" />
        <path d="M10 36L47 61 85 36V72Q85 82 74 82H20Q10 82 10 72Z" fill={glass} stroke="white" strokeWidth="3" />
        <circle cx="73" cy="70" r="19" fill={glass} />
        <path d="M64 70l6 6 12-13" fill="none" stroke="white" strokeWidth="3" />
      </>;
    case "remaining":
      return <>
        <rect x="9" y="28" width="77" height="53" rx="10" fill={glass} />
        <path d="M11 34L47 61 84 34" fill={paper} stroke="white" strokeWidth="3" />
        <rect x="26" y="14" width="44" height="28" rx="6" fill={paper} />
        <path d="M35 24h25M35 32h17" fill="none" stroke="currentColor" strokeWidth="3" />
        <path d="M10 36L47 61 85 36V72Q85 82 74 82H20Q10 82 10 72Z" fill={glass} stroke="white" strokeWidth="3" />
        <circle cx="73" cy="70" r="19" fill={glass} />
        <path d="M73 59v12l8 5" fill="none" stroke="white" strokeWidth="3" />
      </>;
    case "held":
      return <>
        <circle cx="40" cy="47" r="33" fill={glass} />
        <circle cx="40" cy="47" r="26" fill={paper} />
        <circle cx="40" cy="47" r="21" fill={glass} />
        <path d="M33 38l7 8 7-8M40 46v13M33 47h14M33 52h14" fill="none" stroke="white" strokeWidth="3" />
        <path d="M58 59V49Q69 27 80 49V59" fill="none" stroke="currentColor" strokeWidth="7" />
        <rect x="50" y="55" width="38" height="31" rx="6" fill={glass} />
        <circle cx="69" cy="68" r="4" fill={paper} />
        <path d="M69 68v8" fill="none" stroke="white" strokeWidth="3" />
      </>;
    case "deposit":
      return <>
        <rect x="11" y="15" width="74" height="70" rx="12" fill={glass} />
        <rect x="18" y="21" width="60" height="56" rx="8" fill={paper} />
        <circle cx="44" cy="49" r="20" fill={glass} />
        <circle cx="44" cy="49" r="8" fill={paper} />
        <path d="M44 30v10m-16 18 9-5m14 0 9 5" fill="none" stroke="white" strokeWidth="5" />
        <rect x="70" y="35" width="5" height="26" rx="2" fill={glass} />
      </>;
    case "released":
      return <>
        <circle cx="40" cy="47" r="33" fill={glass} />
        <circle cx="40" cy="47" r="26" fill={paper} />
        <circle cx="40" cy="47" r="21" fill={glass} />
        <path d="M33 38l7 8 7-8M40 46v13M33 47h14M33 52h14" fill="none" stroke="white" strokeWidth="3" />
        <path d="M58 59V47Q59 24 81 36" fill="none" stroke="currentColor" strokeWidth="7" />
        <rect x="50" y="55" width="38" height="31" rx="6" fill={glass} />
        <circle cx="69" cy="68" r="4" fill={paper} />
        <path d="M69 68v8" fill="none" stroke="white" strokeWidth="3" />
      </>;
    case "lost":
      return <>
        <path d="M51 12A37 37 0 1 0 85 54L51 49Z" fill={glass} stroke="white" strokeWidth="3" />
        <path d="M60 9V40L91 44Q88 18 60 9Z" fill={coin} stroke="white" strokeWidth="3" />
        <path d="M24 43l10 10 11-10M34 53v16m-9-16h18m-18 6h18" fill="none" stroke="white" strokeWidth="3" />
      </>;
    case "matched":
      return <>
        <rect x="22" y="79" width="52" height="8" rx="4" fill={glass} />
        <path d="M48 15v62M13 27h70" fill="none" stroke="currentColor" strokeWidth="6" />
        <circle cx="48" cy="25" r="8" fill={glass} />
        <path d="M7 58L21 28 35 58M61 58L75 28 89 58" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M5 57H37Q21 83 5 57M59 57H91Q75 83 59 57" fill={glass} stroke="white" strokeWidth="3" />
      </>;
    case "open":
      return <>
        <rect x="19" y="12" width="57" height="75" rx="9" fill={glass} />
        <rect x="25" y="17" width="45" height="62" rx="5" fill={paper} />
        <path d="M33 32h26M33 43h17M33 54h21" fill="none" stroke="currentColor" strokeWidth="3" />
        <path d="M69 40L94 84H44Z" fill={glass} stroke="white" strokeWidth="3" />
        <path d="M69 55v13m0 7v1" fill="none" stroke="white" strokeWidth="4" />
      </>;
    case "resolved":
      return <>
        <rect x="19" y="12" width="57" height="75" rx="9" fill={glass} />
        <rect x="25" y="17" width="45" height="62" rx="5" fill={paper} />
        <path d="M33 32h26M33 43h17M33 54h21" fill="none" stroke="currentColor" strokeWidth="3" />
        <rect x="49" y="68" width="42" height="12" rx="4" fill={glass} />
        <path d="M58 68Q65 61 59 48C55 27 86 27 81 48Q75 61 82 68Z" fill={glass} stroke="white" strokeWidth="3" />
        <path d="M49 84h41" fill="none" stroke="currentColor" strokeWidth="3" />
      </>;
    case "calibrated":
      return <>
        <rect x="11" y="12" width="74" height="72" rx="14" fill={glass} />
        <path d="M24 30h48M24 48h48M24 66h48" fill="none" stroke="white" strokeWidth="3" />
        <circle cx="37" cy="30" r="7" fill={paper} />
        <circle cx="60" cy="48" r="7" fill={paper} />
        <circle cx="43" cy="66" r="7" fill={paper} />
      </>;
  }
}
