import type { GameTypeOption } from "@/shared/api/types/org";
import honor from "./989673964.jpg";
import genshin from "./1467190251.jpg";
import peace from "./1321803705.jpg";
import delta from "./1642894547.jpg";
import identity from "./1330863325.jpg";
import supernatural from "./6544797261.jpg";
import valorant from "./6535673811.jpg";
import star from "./1632344522.jpg";
import "./GameIcon.css";

// 文件名为中国区 App Store 应用 ID，保留历史快照中的简称。
const official = new Map([
  ["王者荣耀", honor], ["原神", genshin], ["和平精英", peace], ["三角洲", delta],
  ["三角洲行动", delta], ["第五人格", identity], ["超自然", supernatural],
  ["超自然行动组", supernatural], ["无畏契约", valorant], ["无畏契约：源能行动", valorant], ["元梦之星", star],
]);

export function customIcon(games: GameTypeOption[] | undefined, code?: string | null) {
  return games?.find(game => game.value === code || game.name === code)?.icon;
}

export function GameIcon({ name, icon }: { name: string; icon?: string | null }) {
  const src = icon || official.get(name.trim());
  return src ? <img className="game-icon" src={src} alt="" /> :
    <span className="game-icon" aria-hidden>{Array.from(name.trim() || "游")[0]}</span>;
}
