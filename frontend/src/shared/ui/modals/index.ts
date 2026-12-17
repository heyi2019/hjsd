/**
 * 弹窗族母文件。
 *
 * 业务弹窗统一从本入口引用：外壳 BusinessActionModal、建单式注册表
 * BusinessRegistrationForm 及其三级容器（Section/Group/Field）、组合入口
 * BusinessRegistrationModal、可缩放 ResizableModal、确认框 ConfirmDialog。
 * 新增弹窗类组件时在此登记导出，而非散落在 shared/ui/index.ts。
 */
export {
  BusinessActionModal,
  H5ActionFooterContext,
  ModalCancelContext,
} from "./BusinessActionModal";
export {
  BusinessRegistrationForm,
  BusinessRegistrationField,
  BusinessRegistrationGroup,
  BusinessRegistrationSection,
} from "./BusinessRegistrationForm";
export { BusinessRegistrationModal } from "./BusinessRegistrationModal";
export { ResizableModal } from "../AdaptiveFormGrid/ResizableModal";
export { ConfirmDialog } from "./ConfirmDialog";
export { OverlayTitle } from "./OverlayTitle";
export { FeatureModal } from "./FeatureModal";
