import type { ReactElement, ReactNode } from "react";
import { DatabaseOutlined, FileTextOutlined, IdcardOutlined, PhoneOutlined, ProfileOutlined, UserOutlined, WalletOutlined } from "@ant-design/icons";
import "./RegistrationSummary.css";

const icons = {
  number: ProfileOutlined, name: IdcardOutlined, person: UserOutlined,
  phone: PhoneOutlined, note: FileTextOutlined, balance: WalletOutlined, cost: DatabaseOutlined,
};

type SummaryItem = {
  label: string;
  value: ReactNode;
  icon: keyof typeof icons | ReactElement;
  emphasis?: boolean;
};

/** 调用方选择可见字段和业务口径，模板只处理桌面摘要的排版。 */
export function RegistrationSummary({ label, items }: { label: string; items: (SummaryItem | false)[] }) {
  return <div className="registration-summary" aria-label={label}>
    {items.map(item => {
      if (!item) return null;
      const Icon = typeof item.icon === "string" ? icons[item.icon] : null;
      return <div key={item.label} data-kind={typeof item.icon === "string" ? item.icon : undefined} className={item.emphasis || item.icon === "number" ? "registration-summary__emphasis" : undefined}>
        <span>{Icon ? <Icon aria-hidden /> : item.icon}{item.label}</span>
        <strong>{item.value}</strong>
      </div>;
    })}
  </div>;
}
