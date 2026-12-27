import { useId } from "react";

// 配置中心分组与字典章节沿用各自注册表中的键。每个实例独立引用渐变，避免多处渲染时冲突。
function glyph(code: string, id: string) {
  const blue = "url(#" + id + "-blue)";
  const aqua = "url(#" + id + "-aqua)";
  const ice = "url(#" + id + "-ice)";
  switch (code) {
    case "FIELD":
      return <>
        <path d="M18 44H8a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h23l7 7v6" stroke={blue} strokeWidth="3.8" />
        <path d="M30 4v8h8" fill="#9AC9FF" />
        <path d="M13 16h16m-16 7h14m-14 7h7" stroke="#A8CFFF" strokeWidth="3.2" />
        <path fill="#9CC9FF" d="m32 46 8-9v5a4 4 0 0 1-4 4Z" />
        <path fill={blue} d="m22 37 18-18q1.4-1.4 3 0l3 3q1.5 1.5 0 3L28 43l-8 3Z" />
        <path fill="#1172EE" d="m37 22 3-3q1.4-1.4 3 0l3 3q1.5 1.5 0 3l-3 3Z" />
        <path fill="#77B7FF" d="m22 37 6 6-8 3Z" />
      </>;
    case "MASTER":
      return <>
        <path transform="translate(0 20)" fill="#97E0E5" opacity=".89"
          d="M3.7 12.1 22 2.9a4.4 4.4 0 0 1 4 0l18.3 9.2a2.1 2.1 0 0 1 0 3.8L26 25a4.4 4.4 0 0 1-4 0L3.7 15.9a2.1 2.1 0 0 1 0-3.8Z" />
        <path transform="translate(0 10)" fill="#11BFC0" opacity=".89"
          d="M3.7 12.1 22 2.9a4.4 4.4 0 0 1 4 0l18.3 9.2a2.1 2.1 0 0 1 0 3.8L26 25a4.4 4.4 0 0 1-4 0L3.7 15.9a2.1 2.1 0 0 1 0-3.8Z" />
        <path transform="translate(0 0)" fill="#66E0AF" opacity=".89"
          d="M3.7 12.1 22 2.9a4.4 4.4 0 0 1 4 0l18.3 9.2a2.1 2.1 0 0 1 0 3.8L26 25a4.4 4.4 0 0 1-4 0L3.7 15.9a2.1 2.1 0 0 1 0-3.8Z" />
      </>;
    case "BUSINESS":
      return <>
        <path d="M24 2.8 42 9v17Q40 37 24 45 8 37 6 26V9Z" stroke="#0665E7" strokeWidth="3.6" fill="#FFFFFF" fillOpacity=".25" />
        <path d="M24 7.3v33C16 36 11 30 10 25V12Z" fill="#FFF" fillOpacity=".56" />
        <path d="m16 24 6 5 11-11" stroke="#2D7BFF" strokeWidth="3.8" />
      </>;
    case "SEQUENCE":
      return <>
        <path d="M18 10h26M18 24h26M18 38h26" stroke="#DD900E" strokeWidth="4.1" />
        <path d="m4 7 2.6-1.4v8.2M3.4 22q.4-2.4 3.2-2.3c2.7 0 3.4 2.6 1.3 4.3l-4.5 3.8H9M3.6 35q.8-1.6 3.1-1.4c3 .2 3 3.9-.5 4 4.3 0 3.7 4.5.2 4.5q-2 0-3.1-1.6" stroke="#D98900" strokeWidth="2.1" />
      </>;
    case "PREFERENCES":
      return <>
        <rect x="2" y="4" width="44" height="40" rx="4.8" fill={ice} />
        <rect x="5.2" y="12" width="37.6" height="28.3" rx="2" fill="#EFF7FF" />
        <path fill={blue} d="M2 16V9a5 5 0 0 1 5-5h34a5 5 0 0 1 5 5v7Z" />
        <path d="M8.5 10h.1m5.4 0h.1m5.4 0h.1" stroke="white" strokeWidth="3.4" />
        <path d="M12 35a12 12 0 0 1 24 0" stroke="#81B9FC" strokeWidth="3.2" />
        <path d="M32.5 26.5Q36 30 36 35M24 35l5.8-6.6" stroke="#1579F7" strokeWidth="2.8" />
        <circle cx="24" cy="35" r="2.3" fill="#1471E8" />
      </>;
    case "基础信息":
      return <>
        <rect x="3" y="9.2" width="42" height="29.6" rx="3" stroke={blue} fill="#FFF" strokeWidth="3.5" />
        <circle cx="16" cy="20" r="4" fill={blue} />
        <path d="M9 31a7 6 0 0 1 14 0q0 1.3-1.5 1.3h-11Q9 32.3 9 31Z" fill={aqua} />
        <path d="M28 18h10m-10 5.5h10" stroke="#4F9BFF" strokeWidth="3.4" />
        <path d="M28 29h10" stroke="#39C7BE" strokeWidth="3.4" />
      </>;
    case "业务动作":
      return <>
        <path d="M8 15h33M33 7l8 8-8 8" stroke={blue} strokeWidth="6.3" />
        <path d="M40 33H7m8-8-8 8 8 8" stroke={aqua} strokeWidth="6.3" />
      </>;
    case "状态机":
      return <>
        <path d="M24 16v7" stroke="#47A1FF" strokeWidth="3.2" />
        <path d="M10 32v-6a2 2 0 0 1 2-2h24a2 2 0 0 1 2 2v6" stroke="#54D7C3" strokeWidth="3.2" />
        <rect x="15.5" y="3.5" width="17" height="15" rx="3.6" fill={blue} />
        <rect x="2" y="30" width="16" height="14" rx="3.4" fill={aqua} />
        <rect x="30" y="30" width="16" height="14" rx="3.4" fill={aqua} />
      </>;
    case "返点规则":
      return <>
        <g fill={blue}>
          <ellipse cx="17" cy="11.5" rx="14.8" ry="6.7" />
          <path d="M2.2 16v5c4 6.5 25 6.5 29.6 0v-5c-6 6-24 6-29.6 0Z" />
          <path d="M2.2 23.5v5c4 6.5 25 6.5 29.6 0v-5c-6 6-24 6-29.6 0Z" />
          <path d="M2.2 31v4c2 8 27 8 29.6 0v-4c-6 6-24 6-29.6 0Z" />
        </g>
        <circle cx="34.2" cy="31.4" r="13.1" fill={aqua} stroke="#F6FAFF" strokeWidth="2" />
        <path d="m30 36 8.4-9.5M30 28h.1m8.2 7h.1" stroke="#FFF" strokeWidth="1.8" />
        <circle cx="30" cy="28" r="1.7" stroke="#FFF" strokeWidth="1.3" />
        <circle cx="38.3" cy="35" r="1.7" stroke="#FFF" strokeWidth="1.3" />
      </>;
    case "分润规则":
      return <>
        <path d="M23 5a20 20 0 1 0 20 20H23Z" fill={blue} />
        <path d="M26 3a19 19 0 0 1 19 19H26Z" fill={aqua} />
      </>;
    case "取消模型":
      return <>
        <path d="M10 36h21a11 11 0 0 0 11-11" stroke={aqua} strokeWidth="6.6" />
        <path d="M42 25a11 11 0 0 0-11-11H6m8-8-8 8 8 8" stroke={blue} strokeWidth="6.6" />
      </>;
    case "入库规则":
      return <>
        <path d="M3.6 15h40.8v25a3 3 0 0 1-3 3H6.6a3 3 0 0 1-3-3Z" stroke={blue} strokeWidth="3.7" fill="#FAFDFF" />
        <path d="m2 15 7-10q.7-1.3 2.2-1.3h25.6Q38.3 3.7 39 5l7 10Z" fill={blue} />
        <path d="M20 4h8l1 14H19Z" fill={aqua} />
        <path d="M24 23v12m-5.4-5.1L24 35l5.4-5.1" stroke={aqua} strokeWidth="3.6" />
      </>;
    default:
      return <rect x="5" y="5" width="38" height="38" rx="8" fill={blue} />;
  }
}

export function H5SettingsIllustration({ code }: { code: string }) {
  const id = useId();
  return <svg viewBox="0 0 48 48" aria-hidden="true" fill="none" strokeLinecap="round" strokeLinejoin="round">
    <defs>
      <linearGradient id={id + "-blue"} x1="0" y1="0" x2=".83" y2="1">
        <stop stopColor="#64B3FF" /><stop offset="1" stopColor="#2582FF" />
      </linearGradient>
      <linearGradient id={id + "-aqua"} x1="0" y1="0" x2=".83" y2="1">
        <stop stopColor="#77E7C8" /><stop offset="1" stopColor="#26C4C0" />
      </linearGradient>
      <linearGradient id={id + "-ice"} x1="0" y1="0" x2=".83" y2="1">
        <stop stopColor="#D7EFFF" /><stop offset="1" stopColor="#90C0FF" />
      </linearGradient>
    </defs>
    {glyph(code, id)}
  </svg>;
}
