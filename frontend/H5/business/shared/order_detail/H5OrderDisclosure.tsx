import { ClockCircleOutlined, RiseOutlined, TeamOutlined, WalletOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import "./H5OrderDisclosure.css";

const icons = {
  交付信息: () => <svg viewBox="0 0 24 24" width="1.1em" height="1.1em" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" fill="none">
    <path d="m12 2 9 5v10l-9 5-9-5V7l9-5Zm0 10 9-5M12 22V12L3 7m4.5-2.5 9 5" />
  </svg>,
  运营信息: RiseOutlined,
  资金明细: WalletOutlined,
  参与方信息: TeamOutlined,
  操作明细: ClockCircleOutlined,
  动作明细: ClockCircleOutlined,
};

export type OrderSectionTitle = keyof typeof icons;

export function H5OrderDisclosure({ title, children }: { title: OrderSectionTitle; children: ReactNode }) {
  const Icon = icons[title];
  return <H5Disclosure className="h5-order-disclosure" defaultOpen summary={<>
    <span className="h5-order-section-icon" aria-hidden><Icon /></span>{title}
  </>}>
    {children}
  </H5Disclosure>;
}
