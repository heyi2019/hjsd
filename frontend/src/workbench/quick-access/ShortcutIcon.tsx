import { ShoppingCartOutlined, SyncOutlined, IdcardOutlined, ShopOutlined, WalletOutlined,
  SafetyCertificateOutlined, SearchOutlined, TeamOutlined, PictureOutlined, FileTextOutlined } from "@ant-design/icons";
import "./ShortcutIcon.css";

const shortcutIcons = {
  sell: ShoppingCartOutlined, HS: SyncOutlined, TH: IdcardOutlined, DG: ShopOutlined,
  studio: WalletOutlined, deposit: SafetyCertificateOutlined, finder: SearchOutlined,
  acquisition: TeamOutlined, artwork: PictureOutlined, describe: FileTextOutlined,
};

export function ShortcutIcon({ id }: { id: keyof typeof shortcutIcons }) {
  const Icon = shortcutIcons[id];
  return <Icon className={`dock-icon dock-icon--${id}`} aria-hidden />;
}
