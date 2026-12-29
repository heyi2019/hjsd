import { GameIcon } from "@/shared/ui/game_icon/GameIcon";
import type { ComponentProps, ReactNode } from "react";
import { H5CardButton } from "@h5/shared/ui/H5CardList";
import { preloadLedgerDetail, preloadUnboundDetail } from "@/business/shared/order_detail/LedgerOrderDetail";

/** 库存与订单共用账号标题，客户链接独立于打开详情的主按钮。 */
export function H5AccountCard({ className, game, icon, account, fallback, footer, unbound, ...card }: Omit<ComponentProps<typeof H5CardButton>, "heading"> & {
  unbound?: boolean;
  icon?: string | null;
  game?: string | null | false;
  account?: string | null | false;
  fallback: string;
  footer?: ReactNode;
}) {
  // 按下时仅准备对应的详情组件。滚动取消、点击客户或分润链接均不读取订单资料。
  return <div className={`h5-card-row ${className}`} onPointerDown={event => {
    if (card.onOpen && !card.loading && (event.target as Element).closest(".h5-card-trigger")) {
      void (unbound ? preloadUnboundDetail() : preloadLedgerDetail());
    }
  }}>
    <H5CardButton {...card} className={`${className}__main`} heading={<span className="h5-account-card__identity">
      {game && <GameIcon name={game} icon={icon} />}
      {game && account ? <>{game}<span> · {account}</span></> : game || account || fallback}
    </span>} />
    {footer}
  </div>;
}
