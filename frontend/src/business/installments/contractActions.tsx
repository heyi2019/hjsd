import {
  CheckCircleOutlined, ExportOutlined, FieldTimeOutlined, PercentageOutlined,
  RollbackOutlined, SwapOutlined, WalletOutlined, WarningOutlined,
} from "@ant-design/icons";

export const contractActions = {
  INSTPAY: { section: "收款信息", fieldCount: 5, icon: <WalletOutlined aria-hidden /> },
  INSTSETTLE: { section: "结清信息", fieldCount: 4, icon: <CheckCircleOutlined aria-hidden /> },
  INSTWAIVE: { section: "减免信息", fieldCount: 4, icon: <PercentageOutlined aria-hidden /> },
  INSTEXTEND: { section: "延期信息", fieldCount: 3, icon: <FieldTimeOutlined aria-hidden /> },
  INSTRECOVER: { section: "回收信息", fieldCount: 4, icon: <RollbackOutlined aria-hidden /> },
  INSTDELIVER: { section: "交付信息", fieldCount: 6, icon: <ExportOutlined aria-hidden /> },
  INSTCANCEL: { section: "退款信息", fieldCount: 5, icon: <SwapOutlined aria-hidden /> },
  INSTDEFAULT: { section: "违约信息", fieldCount: 2, icon: <WarningOutlined aria-hidden /> },
};
