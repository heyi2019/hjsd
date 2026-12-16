import { useState, type ReactNode } from "react";
import { H5DisclosureButton } from "@h5/shared/ui/H5Disclosure";
import { H5DetailFields, type H5DetailField } from "@h5/shared/ui/H5Detail/H5DetailFields";
import { OrderProofFiles } from "@/business/shared/order_detail/OrderProofFiles";

export function H5OrderProfile({ title, orderNo, fields, status }: {
  title: string;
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
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M8 5h8c3 0 4 2 5 6l1 5c.6 3.5-2.5 5-4.7 2.4L15 16H9l-2.3 2.4C4.5 21 1.4 19.5 2 16l1-5c1-4 2-6 5-6Z" />
          <path d="M6 10.5h4m-2-2v4m7-1h.1M18 9h.1" />
        </svg>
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
