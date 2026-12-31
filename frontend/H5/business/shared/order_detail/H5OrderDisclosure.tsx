import { H5DeliveryIcon, H5GameAccountIcon } from "../H5OrderIcons";
import { ClockCircleOutlined, RiseOutlined, PieChartOutlined, TeamOutlined, WalletOutlined } from "@ant-design/icons";
import { createContext, useContext, useState, type ReactNode } from "react";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import "./H5OrderDisclosure.css";

const icons = {
  游戏账号信息: H5GameAccountIcon,
  交付信息: H5DeliveryIcon,
  运营信息: RiseOutlined,
  资金明细: WalletOutlined,
  参与方信息: TeamOutlined, 分润信息: PieChartOutlined,
  操作明细: ClockCircleOutlined,
  动作明细: ClockCircleOutlined,
};

export type OrderSectionTitle = keyof typeof icons;

export const H5OrderEmployeesContext = createContext<(() => void) | null>(null);

export function H5OrderDisclosure({ title, label = title, lazy = false, children }: { title: OrderSectionTitle; label?: string; lazy?: boolean; children: ReactNode }) {
  const Icon = icons[title];
  const requestEmployees = useContext(H5OrderEmployeesContext);
  const [opened, setOpened] = useState(false);
  return <H5Disclosure className="h5-order-disclosure" defaultOpen={!lazy}
    onOpenChange={lazy && !opened ? open => {
      if (!open) return;
      if (title === "交付信息" || title === "资金明细" || title === "分润信息") requestEmployees?.();
      setOpened(true);
    } : undefined} summary={<>
    <span className="h5-order-section-icon" aria-hidden><Icon /></span>{label}
  </>}>
    {(!lazy || opened) && children}
  </H5Disclosure>;
}
