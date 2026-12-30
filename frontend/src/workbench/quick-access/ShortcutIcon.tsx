import { memo } from "react";
import { ShoppingCartOutlined, SyncOutlined, IdcardOutlined, ShopOutlined, WalletOutlined,
  SafetyCertificateOutlined, SearchOutlined, TeamOutlined, PictureOutlined, FileTextOutlined, WeiboOutlined } from "@ant-design/icons";
import { H5ShortcutIcon } from "@h5/workbench/quick-access/H5ShortcutIcon";
import "./ShortcutIcon.css";

const shortcutIcons = {
  sell: ShoppingCartOutlined, HS: SyncOutlined, TH: IdcardOutlined, DG: ShopOutlined,
  studio: WalletOutlined, deposit: SafetyCertificateOutlined, finder: SearchOutlined,
  acquisition: TeamOutlined, artwork: PictureOutlined, describe: FileTextOutlined, weibo: WeiboOutlined,
};

export const ShortcutIcon = memo(function ShortcutIcon({ id, mobile = false }: { id: keyof typeof shortcutIcons; mobile?: boolean }) {
  if (mobile && id !== "weibo") return <H5ShortcutIcon id={id} />;
  const Icon = shortcutIcons[id];
  return <Icon className={`dock-icon dock-icon--${id}`} aria-hidden />;
});
