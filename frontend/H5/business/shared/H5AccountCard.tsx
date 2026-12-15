import type { ReactNode } from "react";
import { H5CardButton } from "@h5/shared/ui/H5CardList";

/** 订单和库存共用账号标题，第二行分别展示订单摘要或库存成本。 */
export function H5AccountCard({ className, game, account, fallback, loading, onOpen, children, footer }: {
  className: string;
  game?: string | null | false;
  account?: string | null | false;
  fallback: string;
  loading: boolean;
  onOpen: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return <div className={`h5-account-card ${className}`}>
    <H5CardButton className={`${className}__main`} loading={loading} onOpen={onOpen}>
      <span className="h5-account-card__identity">
        {game && account ? <>{game}<span> · {account}</span></> : game || account || fallback}
      </span>
      {children}
    </H5CardButton>
    {footer}
  </div>;
}
