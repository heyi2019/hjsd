import { GameIcon } from "@/shared/ui/game_icon/GameIcon";
import type { ComponentProps, ReactNode } from "react";
import { H5CardButton } from "@h5/shared/ui/H5CardList";

/** 库存与订单共用账号标题，客户链接独立于打开详情的主按钮。 */
export function H5AccountCard({ className, game, icon, account, fallback, footer, ...card }: Omit<ComponentProps<typeof H5CardButton>, "heading" | "linkedLabel"> & {
  icon?: string | null;
  game?: string | null | false;
  account?: string | null | false;
  fallback: string;
  footer?: ReactNode;
}) {
  return <div className={`h5-card-row ${className}`}>
    <H5CardButton {...card} className={`${className}__main`} heading={<span className="h5-account-card__identity">
      {game && <GameIcon name={game} icon={icon} />}
      {game && account ? <>{game}<span> · {account}</span></> : game || account || fallback}
    </span>} />
    {footer}
  </div>;
}
