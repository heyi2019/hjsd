import { ClockCircleOutlined, RiseOutlined, TeamOutlined, WalletOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import "./H5OrderDisclosure.css";

export function H5GameAccountIcon() {
  return <svg aria-hidden width="1.1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <path d="M8 5h8c3 0 4 2 5 6l1 5c.6 3.5-2.5 5-4.7 2.4L15 16H9l-2.3 2.4C4.5 21 1.4 19.5 2 16l1-5c1-4 2-6 5-6Z" />
    <path d="M6 10.5h4m-2-2v4m7-1h.1M18 9h.1" />
  </svg>;
}

const icons = {
  游戏账号信息: H5GameAccountIcon,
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

export function H5OrderDisclosure({ title, label = title, children }: { title: OrderSectionTitle; label?: string; children: ReactNode }) {
  const Icon = icons[title];
  return <H5Disclosure className="h5-order-disclosure" defaultOpen summary={<>
    <span className="h5-order-section-icon" aria-hidden><Icon /></span>{label}
  </>}>
    {children}
  </H5Disclosure>;
}
