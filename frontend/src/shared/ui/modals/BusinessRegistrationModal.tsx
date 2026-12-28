import "./RegistrationDesign.css";
import { useRef, useLayoutEffect, type ReactNode } from "react";
import { useModalDiscard } from "./useModalDiscard";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { BusinessActionModal, type BusinessActionModalProps } from "./BusinessActionModal";
import { BusinessRegistrationForm, type BusinessRegistrationFormProps } from "./BusinessRegistrationForm";

export type BusinessRegistrationModalProps<Values = Record<string, unknown>> = BusinessActionModalProps & {
  /** 注册表属性集中放在 formProps，业务页面无需再拼接两个公共组件。 */
  formProps?: Omit<BusinessRegistrationFormProps<Values>, "children">;
  /** 在原有字段配置上下文中放置表单，保留表单外的提示和明细。 */
  renderContent?: (form: ReactNode) => ReactNode;
  children?: ReactNode;
  /** 建单有业务草稿快照及独立的放弃流程。 */
  ownDiscardCheck?: boolean;
  /** 同一弹窗切换编辑会话时清除上一轮修改标记。 */
  editSessionKey?: string;
};

/**
 * ERP 标准注册弹窗的唯一组合入口。
 *
 * 对外一次调用，内部统一组合弹窗外壳与建单式注册表；业务页面只提供字段和提交逻辑。
 */
export function BusinessRegistrationModal<Values = Record<string, unknown>>({
  formProps,
  renderContent,
  children,
  ownDiscardCheck = false,
  editSessionKey,
  ...modalProps
}: BusinessRegistrationModalProps<Values>) {
  const mobile = useH5Viewport();
  const dirty = useRef(false);
  useLayoutEffect(() => {
    dirty.current = false;
  }, [modalProps.open, formProps?.scope, formProps?.form, editSessionKey]);
  const busy = Boolean(modalProps.confirmLoading || modalProps.cancelButtonProps?.disabled);
  const { requestClose, confirmation } = useModalDiscard(modalProps.open, busy, modalProps.onCancel,
    () => !ownDiscardCheck && dirty.current, formProps?.scope);
  // 默认只判断输入框是否可见，短窗下方的校验文案仍可能被页脚挡住。
  const form = (
    <BusinessRegistrationForm
      scrollToFirstError={mobile ? true : {
        block: "center",
        scrollMode: "always",
        boundary: (parent) => !parent.classList.contains("ant-modal-content"),
      }}
      {...formProps}
      onValuesChange={(changed, values) => {
        dirty.current = true;
        formProps?.onValuesChange?.(changed, values);
      }}
    >
      {children}
    </BusinessRegistrationForm>
  );
  return <>
    <BusinessActionModal {...modalProps} layoutScope={modalProps.layoutScope ?? formProps?.scope}
      maskClosable={false} onCancel={requestClose}>
      {renderContent ? renderContent(form) : form}
    </BusinessActionModal>
    {confirmation}
  </>;
}
