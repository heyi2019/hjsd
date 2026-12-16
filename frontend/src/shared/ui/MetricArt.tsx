import { useId } from "react";
import "./MetricArt.css";

type Shape = "team" | "user" | "calendar" | "list" | "clock" | "wallet" | "coins" | "shield" | "box" | "chart" | "pie" | "check";
export type MetricIllustration = [Shape, "blue" | "orange" | "green" | "teal" | "purple"];

const badgePaths = {
  list: "M40 29H32Q29 29 29 33V66Q29 70 33 70H63Q67 70 67 66V33Q67 29 63 29H56M40 25H56V34H40ZM39 46H57M39 56H51",
  clock: "M69 47A21 21 0 1 1 27 47A21 21 0 1 1 69 47ZM48 34V47L57 54",
  shield: "M48 24L67 32C66 51 61 61 48 69C35 61 30 51 29 32ZM39 45L46 52L57 40",
  chart: "M26 60L41 45L51 55L70 34M56 34H70V48",
  check: "M28 47L42 61L69 34",
};

function Artwork({ kind, id }: { kind: Shape; id: string }) {
  const pearl = `url(#${id}-pearl)`;
  const glass = `url(#${id}-glass)`;
  const edge = `url(#${id}-edge)`;
  const detail = "var(--metric-art-detail, white)";
  const plus = <g transform="translate(73 66)">
    <circle r="17" fill={edge} strokeWidth="2" />
    <path d="M-8 0H8M0-8V8" strokeWidth="3.5" />
  </g>;
  const person = <g>
    <circle cx="48" cy="28" r="17" fill={pearl} />
    <path d="M16 72C16 37 80 37 80 72Q80 82 48 82T16 72Z" fill={glass} />
  </g>;
  switch (kind) {
    case "team":
      return <>
        <g transform="translate(-7 18) scale(.61)">{person}</g>
        <g transform="translate(44 18) scale(.61)">{person}</g>
        {person}
      </>;
    case "user":
      return <>{person}{plus}</>;
    case "calendar":
      return <>
        <g transform="translate(9 0) skewX(-8)">
          <rect x="12" y="20" width="70" height="58" rx="11" fill={edge} />
          <rect x="9" y="17" width="70" height="58" rx="11" fill={glass} />
          <path d="M9 36V28Q9 17 20 17H68Q79 17 79 28V36Z" fill={edge} />
          {[26, 60].map(x => <rect key={x} x={x} y="9" width="6" height="17" rx="3" fill={pearl} />)}
          {[22, 39, 56, 22, 39].map((x,i) =>
            <rect key={i} x={x} y={i < 3 ? 43 : 57} width="10" height="8" rx="2" fill={detail} stroke="none" />)}
        </g>
        {plus}
      </>;
    case "wallet":
      return <g transform="rotate(-3 48 48)">
        <rect x="10" y="17" width="68" height="50" rx="10" transform="rotate(-12 44 42)" fill={edge} />
        <rect x="10" y="28" width="73" height="53" rx="11" fill={edge} />
        <rect x="8" y="25" width="73" height="53" rx="11" fill={glass} />
        <path d="M11 34Q12 28 20 28H70" fill="none" opacity=".6" />
        <rect x="54" y="41" width="35" height="23" rx="10" fill={edge} />
        <circle cx="65" cy="52.5" r="4" fill={detail} />
      </g>;
    case "coins":
      return <g transform="rotate(-12 48 47)">
        {[61, 46, 31, 16].map(y => <g key={y} transform={`translate(0 ${y})`}>
          <path d="M15 5V18C15 32 81 32 81 18V5Z" fill={glass} />
          <ellipse cx="48" cy="5" rx="33" ry="10" fill={edge} />
          <ellipse cx="48" cy="5" rx="26" ry="7" strokeOpacity=".4" fill="none" />
        </g>)}
      </g>;
    case "box":
      return <>
        <path d="M10 28L48 10L86 28L48 47Z" fill={pearl} />
        <path d="M10 28L48 47V86L10 66Z" fill={edge} />
        <path d="M48 47L86 28V66L48 86Z" fill={glass} />
        <path d="M27 20L65 39V54L71 51V36L33 17Z" fill={detail} fillOpacity=".6" />
      </>;
    case "pie":
      return <>
        <path d="M44 13A36 36 0 1 0 80 49H44Z" fill={glass} />
        <path d="M50 43V7A36 36 0 0 1 86 43Z" fill={edge} />
      </>;
    default:
      return <>
        <circle cx="48" cy="49" r="39" fill={edge} />
        <circle cx="48" cy="46" r="38" fill={glass} />
        <path d="M21 29Q40 4 68 21" fill="none" strokeOpacity=".45" />
        <path d={badgePaths[kind]} fill="none" strokeWidth="3.6" />
      </>;
  }
}

export function MetricArt({ illustration: [kind, tint] }: { illustration: MetricIllustration }) {
  const id = useId();
  return <svg aria-hidden focusable="false" className="desktop-metric-icon metric-art" data-kind={kind} data-tint={tint}
    viewBox="0 0 96 96" stroke="var(--metric-art-detail, white)" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round">
    <defs>
      <linearGradient id={`${id}-glass`} x1=".25" y1="0" x2=".68" y2="1">
        <stop stopColor="var(--metric-art-highlight, white)" /><stop offset=".32" stopColor="currentColor" stopOpacity=".72" />
        <stop offset=".54" stopColor="currentColor" /><stop offset="1" stopColor="var(--metric-art-reflection, white)" />
      </linearGradient>
      <linearGradient id={`${id}-edge`} x1=".18" y1="0" x2=".8" y2="1">
        <stop stopColor="var(--metric-art-highlight, white)" /><stop offset=".38" stopColor="currentColor" />
        <stop offset=".66" stopColor="currentColor" /><stop offset="1" stopColor="var(--metric-art-reflection, white)" />
      </linearGradient>
      <radialGradient id={`${id}-pearl`} cx=".28" cy=".16" r=".94">
        <stop stopColor="var(--metric-art-highlight, white)" /><stop offset=".64" stopColor="currentColor" />
        <stop offset="1" stopColor="var(--metric-art-reflection, white)" />
      </radialGradient>
    </defs>
    <Artwork kind={kind} id={id} />
  </svg>;
}
