import { useState, type ReactNode } from "react";
import { H5DisclosureButton } from "@h5/shared/ui/H5Disclosure";
import { H5DetailFields, type H5DetailField } from "@h5/shared/ui/H5Detail/H5DetailFields";
import { GameIcon } from "@/shared/ui/game_icon/GameIcon";
import { H5GameAccountIcon } from "../H5OrderIcons";
import { OrderProofFiles } from "@/business/shared/order_detail/OrderProofFiles";

export function H5OrderProfile({ title, game, icon, orderNo, fields, status }: {
  title: string;
  game?: string | null;
  icon?: string | null;
  orderNo?: string | null;
  fields: H5DetailField[];
  status: ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const primary = fields.filter(({ key }) => key === "gameType" || key === "gameAccount");
  const note = fields.find(({ key }) => key === "note");
  return <section className="order-detail__section order-detail__section--profile h5-detail-group">
    <header className="h5-order-profile-header">
      <h3 className="h5-detail-group__title">
        {game && primary.some(field => field.key === "gameType") ? <GameIcon name={game} icon={icon} /> : <H5GameAccountIcon />}
        {title}
      </h3>
      {orderNo && <OrderProofFiles key={orderNo} orderNo={orderNo} inline />}
    </header>
    {status}
    <H5DetailFields fields={expanded ? fields.filter((field) => field !== note) : primary} />
    {fields.length > primary.length && <footer>
      {expanded && note && <H5DetailFields fields={[note]} />}
      <H5DisclosureButton expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "收起资料" : "更多资料"}
      </H5DisclosureButton>
    </footer>}
  </section>;
}
