import { useId, type ReactElement } from "react";
import type { MobileNavKey } from "@/app/navigation";

interface NavIconProps {
  name: MobileNavKey;
  selected: boolean;
}

function Glyph({ name, selected }: NavIconProps): ReactElement {
  const cutout = selected ? "var(--color-antd-bg-container)" : "currentColor";
  switch (name) {
    case "business":
      return <>
        <path d="M8.2 6.6V5.1q0-2 2-2h3.6q2 0 2 2v1.5" fill="none" />
        <rect x="2.1" y="6.2" width="19.8" height="14.5" rx="3.4" />
        <path d="M2.1 11.4q9.9 3.2 19.8 0V9.6q0-3.4-3.4-3.4h-13q-3.4 0-3.4 3.4Z"
          fill={cutout} fillOpacity=".14" stroke="none" />
        <path d="M2.8 11.4q4 1.4 7.2 1.4m4 0q3.2 0 7.2-1.4" stroke={cutout} fill="none" />
        <rect x="10.3" y="11.1" width="3.4" height="3.7" rx="1.1" fill={cutout} stroke="none" />
      </>;
    case "customers":
      return <>
        <path opacity=".64" d="M15 5.3a3.4 3.4 0 1 1 0 6.6m2.4 2.1c3 .7 5.1 2.6 5.1 4.6q0 1.3-1.6 1.3h-1.8" />
        <circle cx="8.8" cy="7.7" r="3.8" />
        <path d="M1.5 19.1c.1-3.1 3.2-5.5 7.3-5.5s7.2 2.4 7.3 5.5q0 1.4-1.8 1.4h-11q-1.8 0-1.8-1.4Z" />
      </>;
    case "workbench":
      return <>
        <path d="M1.9 10.9 10.6 3.4q1.4-1.2 2.8 0l8.7 7.5" fill="none" strokeWidth={selected ? 2.5 : 1.7} />
        {selected
          ? <path d="M4.3 12.2 12 5.6l7.7 6.6v6.4q0 2.5-2.5 2.5h-2.9v-6.3q0-1.1-1.1-1.1h-2.4q-1.1 0-1.1 1.1v6.3H6.8q-2.5 0-2.5-2.5Z" stroke="none" />
          : <path d="M4.3 9v9.6q0 2.5 2.5 2.5h2.9v-6.3q0-1.1 1.1-1.1h2.4q1.1 0 1.1 1.1v6.3h2.9q2.5 0 2.5-2.5V9" />}
      </>;
    case "funds":
      return <>
        <path d="M2.3 9.7q0-3.5 3.2-4.4l10.3-2.7q2.8-.7 2.8 2v2.6" opacity=".65" />
        <rect x="2.3" y="7.2" width="19.4" height="13.9" rx="3.4" />
        <path d="M21.2 11.4h-4.3a2.8 2.8 0 1 0 0 5.6h4.3" stroke={cutout} fill={cutout} fillOpacity=".13" />
        <circle cx="17" cy="14.2" r=".95" fill={cutout} stroke="none" />
      </>;
    case "me":
      return <>
        <circle cx="12" cy="12" r="9.6" />
        <g fill={cutout} stroke="none">
          <circle cx="12" cy="9.5" r="3.45" />
          <path d="M5.7 18.3c.7-2.6 3.1-4 6.3-4s5.6 1.4 6.3 4a8.9 8.9 0 0 1-12.6 0Z" />
        </g>
      </>;
  }
}

/** 使用同一坐标系着色，保持屋檐、提手等细节的明暗方向一致。 */
export function H5NavIcon({ name, selected }: NavIconProps) {
  const id = useId();
  const ink = selected ? `url(#${id}) currentColor` : "currentColor";
  return (
    <svg aria-hidden="true" focusable="false" width="1em" height="1em" viewBox="0 0 24 24"
      fill={selected ? ink : "none"} stroke={ink}
      strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      {selected && <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="9" y1="2" x2="14" y2="21">
          <stop stopColor="var(--color-info)" />
          <stop offset="1" stopColor="currentColor" />
        </linearGradient>
      </defs>}
      <Glyph name={name} selected={selected} />
    </svg>
  );
}
