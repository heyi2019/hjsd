import {
  EditOutlined, FileTextOutlined, PartitionOutlined, PercentageOutlined, PictureOutlined,
  RollbackOutlined, ShoppingCartOutlined, StopOutlined, TagOutlined, TransactionOutlined,
} from "@ant-design/icons";
import "./orderActionIcons.css";

/** 库存与订单台账从同一组动作构建桌面和手机菜单。 */
export const orderActionIcons = {
  sale: <ShoppingCartOutlined aria-hidden />,
  edit: <EditOutlined aria-hidden />,
  consignment: <TagOutlined aria-hidden />,
  offsale: <StopOutlined aria-hidden />,
  description: <FileTextOutlined aria-hidden />,
  images: <PictureOutlined aria-hidden />,
  rebate: <PercentageOutlined aria-hidden />,
  cashflow: <TransactionOutlined aria-hidden />,
  allocation: <PartitionOutlined aria-hidden />,
  refund: <RollbackOutlined aria-hidden />,
  cancel: <StopOutlined aria-hidden />,
};
