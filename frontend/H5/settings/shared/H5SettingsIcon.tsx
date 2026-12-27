const paths = {
  right: "m9 5 7 7-7 7",
  fold: "m5 9 7 7 7-7",
  up: "M12 21V3m-8 8 8-8 8 8",
  down: "M12 3v18m-8-8 8 8 8-8",
  plus: "M12 4v16M4 12h16",
  search: "M17.2 17.2 22 22 M18.5 10.5a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z",
  pencil: "M3 21l1-5L17.6 2.5a1.2 1.2 0 0 1 1.7 0l2.2 2.2a1.2 1.2 0 0 1 0 1.7L8 20l-5 1Zm11-15 4 4M4 16l4 4",
  ban: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M5 5l14 14",
  key: "M11 11a5.9 5.9 0 1 1 3.1 3.1L11 17H8v3H5v2H2v-4l9-8M17 7h.01",
  bin: "M3 6h18m-12 0V3h6v3M5 6l1 15h12l1-15m-9 4v7m4-7v7",
  book: "M2 4q5-2 10 1v16q-5-3-10-1V4Zm20 0q-5-2-10 1v16q5-3 10-1V4Z",
  sliders: "M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Zm7 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z",
  list: "M5 2h14a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4q0-2 2-2ZM7 8h.2M11 8h6M7 12h.2M11 12h6M7 16h.2m3.8 0h6",
  hide: "m3 2 18 20M9 5q8-2 13 7l-2.6 3.6M6 6.7A15 15 0 0 0 2 12q5 9 15 6M9 10a3.3 3.3 0 0 0 4.6 4.8",
  game: "M8 5h8q4 0 5 5l1.5 7c.4 3-2.5 4.5-4.6 2.4L15.5 17h-7L6 19.5C4 21.4 1 20 1.6 17l1.5-7Q4 5 8 5Zm-3 6h5M7.5 8.5v5M15 12h.2m2-2.2h.2",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2",
  note: "M5 2h10l5 5v13a2 2 0 0 1-2 2H5q-1 0-1-2V4q0-2 1-2ZM14 2v6h6M8 12h8M8 16h8",
  upload: "M12 16V3m-6 6 6-6 6 6M3 14v5q0 2 2 2h14q2 0 2-2v-5",
  download: "M12 3v13m-6-6 6 6 6-6M3 14v5q0 2 2 2h14q2 0 2-2v-5",
  check: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7 12l3.5 3.5L17 9",
  inspect: "M10 21H5q-1 0-1-2V4q0-2 1-2h9l5 5v3M14 2v5h5M8 10h3m-3 4h2m10 2a4 4 0 1 1-8 0 4 4 0 1 1 8 0Zm-1 3 3 3",
  person: "M12 3a4 4 0 1 0 .01 8A4 4 0 0 0 12 3ZM4 21v-2a8 6 0 0 1 16 0v2Z",
  review: "M8 4H5v18h14V4h-3m-8-2h8v5H8Zm1 12 2.5 2.5L16 11",
  wallet: "M21 9v-2H5a2 2 0 0 1 0-4h12v4M3 5v14a2 2 0 0 0 2 2h16v-4m0-6h-4a2 2 0 0 0 0 5h4z",
  money: "M12 6a5 3 0 1 1-10 0 5 3 0 1 1 10 0ZM2 6v10c0 2 2 3 5 3m-5-8c0 2 2 3 5 3m5-8v3m10 5a6 6 0 1 1-12 0 6 6 0 1 1 12 0Zm-8-2 2 2 2-2m-4 3h4m-2-1v3",
  safety: "M12 2 3 6v6q0 6 9 10 9-4 9-10V6ZM8 11l3 3 5-5",
  team: "M3 20v-2a6.5 5 0 0 1 13 0v2Zm6.5-17a4 4 0 1 0 0 8 4 4 0 1 0 0-8ZM20 19v-2q0-4-4-4M16 4a3.5 3.5 0 0 1 0 7",
  add: "M10 21H5V2h10l5 5v3M14 2v6h6M8 12h2m-2 4h1m13 0a5 5 0 1 1-10 0 5 5 0 1 1 10 0Zm-5-2v4m-2-2h4",
  show: "M2 12q10-16 20 0-10 16-20 0ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z",
  box: "m3 7 9-5 9 5v10l-9 5-9-5V7Zm0 0 9 5 9-5m-9 5v10M7.5 4.5l9 5",
};

export type H5SettingsIconName = keyof typeof paths;

interface Props {
  name: H5SettingsIconName;
  size?: number;
  className?: string;
}

export function H5SettingsIcon({ name, size = 16, className = "" }: Props) {
  return (
    <svg
      className={`h5-settings-icon ${className}`.trim()}
      data-icon={name}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={name === "right" || name === "fold" ? 2.5 : 1.95}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill={name === "team" || name === "person" ? "currentColor" : "none"}
      aria-hidden="true"
      focusable="false"
    >
      <path d={paths[name]} />
    </svg>
  );
}
