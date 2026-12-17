import { useId } from "react";

const blue = ["#d7edff", "#87bfff", "#529afa"];
const mint = ["#d0fff5", "#76ead8", "#32cdbf"];
const violet = ["#eee5ff", "#b79bff", "#9066f5"];
const colors = {
  sell: blue, HS: mint, TH: blue, DG: mint,
  studio: blue, deposit: mint,
  finder: ["#e1deff", "#aba4ff", "#8172fb"], acquisition: violet, artwork: violet, describe: violet,
};
type Shortcut = keyof typeof colors;

function Glyph({ id, edge, highlight }: { id: Shortcut; edge: string; highlight: string }) {
  switch (id) {
    case "studio":
      return <>
        <path fill={edge} d="M7 20Q7 13 15 12L45 5Q51 4 51 11V29H7Z" />
        <rect x="6" y="16" width="53" height="41" rx="9" />
        <path fill={edge} d="M59 29H43A8 8 0 0 0 43 45H59Z" />
        <circle cx="44" cy="37" r="3" fill={highlight} />
      </>;
    case "deposit":
      return <>
        <path d="M32 4Q43 12 56 13V28Q56 49 32 60Q8 49 8 28V13Q21 12 32 4Z" />
        <path d="M23 22L32 31L41 22M22 31H42M22 38H42M32 31V46" stroke={highlight} strokeWidth="4" fill="none" />
      </>;
    case "sell":
      return <>
        <path d="M13 14H56Q64 14 62 21L58 36Q57 41 51 41H18Z" />
        <path fill={edge} d="M5 6H12Q16 6 17 11L22 40H54A3.5 3.5 0 0 1 54 47H21Q16 47 15 41L10 13H5A3.5 3.5 0 0 1 5 6Z" />
        <circle cx="23" cy="54" r="6" /><circle cx="50" cy="54" r="6" />
      </>;
    case "HS": {
      const arrow = <path d="M3 34A29 29 0 0 1 54 13L57 9Q61 6 61 12L59 25Q58 29 54 29H42Q37 29 40 25L44 22A16 16 0 0 0 16 34Z" />;
      return <>
        <circle cx="32" cy="32" r="26" fill={edge} />
        {arrow}<g transform="rotate(180 32 32)">{arrow}</g>
        <path d="M16 26A17 17 0 0 1 44 21M48 38A17 17 0 0 1 20 43" fill="none" strokeWidth="3" />
      </>;
    }
    case "TH":
      return <>
        <rect x="1" y="7" width="62" height="50" rx="9" />
        <path d="M5 44V17Q5 10 12 10H43" fill="none" strokeOpacity=".55" />
        <g fill={highlight}>
          <circle cx="21" cy="26" r="6.5" />
          <path d="M11 43Q11 33 21 33T31 43Z" />
          {[20, 28, 36].map(y => <rect key={y} x="38" y={y} width="15" height="3.5" rx="1.75" />)}
        </g>
      </>;
    case "DG":
      return <>
        <rect x="7" y="26" width="50" height="33" rx="5" fill={edge} />
        <path d="M25 59V49Q25 43 32 43T39 49V59Z" fill={highlight} />
        <path d="M3 22L10 8Q11 5 15 5H49Q53 5 54 8L61 22C66 36 44 41 41 30C40 39 24 39 23 30C20 41 -2 36 3 22Z" strokeWidth="2" />
        <path d="M7 20L13 10Q14 8 18 8H40" fill="none" strokeOpacity=".6" />
      </>;
    case "finder":
      return <>
        <path d="M40 47L48 39L60 50A6 6 0 0 1 52 59Z" fill={edge} />
        <circle cx="27" cy="28" r="25.5" />
        <circle cx="27" cy="28" r="14.5" fill={highlight} strokeWidth="3" />
        <path d="M5 27A22 22 0 0 1 34 7" fill="none" strokeOpacity=".6" />
      </>;
    case "acquisition":
      return <>
        <g opacity=".86">
          <circle cx="48" cy="27" r="10.5" />
          <path d="M35 56Q33 38 48 38Q62 38 63 52Q63 56 59 56Z" />
        </g>
        <circle cx="22" cy="19" r="14" />
        <path d="M2 52C4 27 41 27 43 52Q44 58 38 58H7Q1 58 2 52Z" strokeWidth="2" />
      </>;
    case "artwork":
      return <>
        <rect x="1" y="7" width="62" height="50" rx="9" />
        <path d="M5 42V17Q5 10 12 10H39" fill="none" strokeOpacity=".5" />
        <circle cx="20" cy="23" r="5.5" fill={highlight} />
        <path fill={highlight} d="M8 46L18 35Q20 32 23 35L29 41L39 28Q42 24 45 28L57 45Q60 51 54 51H11Q5 51 8 46Z" />
      </>;
    case "describe":
      return <>
        <path d="M14 4H39L58 23V52Q58 61 49 61H14Q6 61 6 52V13Q6 4 14 4Z" />
        <path d="M39 4V17Q39 23 45 23H58Z" fill={edge} />
        {[26, 36, 46].map(y => <rect key={y} x="19" y={y} width={y === 46 ? 18 : 26} height="4" rx="2" fill={highlight} />)}
      </>;
  }
}

export function H5ShortcutIcon({ id }: { id: Shortcut }) {
  const uid = useId().replace(/:/g, "");
  const [lightColor, midColor, deepColor] = colors[id];
  const light = `var(--h5-shortcut-light, ${lightColor})`;
  const mid = `var(--h5-shortcut-mid, ${midColor})`;
  const deep = `var(--h5-shortcut-deep, ${deepColor})`;
  const highlight = "var(--h5-shortcut-highlight, white)";
  return <svg className="h5-shortcut-icon" data-kind={id} viewBox="0 0 64 64" overflow="visible"
    aria-hidden="true" focusable="false" pointerEvents="none">
    <defs>
      <linearGradient id={`${uid}-face`} x1=".2" x2=".63" y2="1">
        <stop stopColor={light} /><stop offset=".34" stopColor={mid} />
        <stop offset=".72" stopColor={deep} /><stop offset="1" stopColor={mid} />
      </linearGradient>
      <linearGradient id={`${uid}-edge`} x2="1" y2=".28">
        <stop stopColor={light} /><stop offset=".34" stopColor={deep} />
        <stop offset=".75" stopColor={mid} /><stop offset="1" stopColor={light} />
      </linearGradient>
      <linearGradient id={`${uid}-highlight`} x2=".84" y2=".6">
        <stop stopColor={highlight} /><stop offset="1" stopColor={light} stopOpacity=".52" />
      </linearGradient>
      <filter id={`${uid}-shadow`} x="-50%" y="-50%" width="200%" height="220%" colorInterpolationFilters="sRGB">
        <feDropShadow dx="0" dy="7" stdDeviation="6"
          floodColor={`var(--h5-shortcut-shadow, ${deepColor})`} floodOpacity="var(--h5-shortcut-shadow-opacity, .34)" />
      </filter>
    </defs>
    <g fill={`url(#${uid}-face)`} stroke={highlight} strokeOpacity="var(--h5-shortcut-outline-opacity, .8)" strokeWidth="1.4"
      strokeLinecap="round" strokeLinejoin="round" filter={`url(#${uid}-shadow)`}>
      <Glyph id={id} edge={`url(#${uid}-edge)`} highlight={`url(#${uid}-highlight)`} />
    </g>
  </svg>;
}
