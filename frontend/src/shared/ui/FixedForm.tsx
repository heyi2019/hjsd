import { Button, Form, type FormProps } from "antd";
import { createContext, useContext, type ReactNode } from "react";
import type purposes from "../forms/fixedFormPurposes.json";

export type FixedFormPurpose = keyof typeof purposes;
type FixedFormProps<Values> = Omit<FormProps<Values>, "children"> & {
  fixedPurpose: FixedFormPurpose;
  children: ReactNode;
};

const IdentityContext = createContext(false);

/** 后台无可配置字段的固定操作。可配置登记仍由 FieldConfigScope 等提供字段。 */
export function FixedForm<Values>({ fixedPurpose, ...props }: FixedFormProps<Values>) {
  return <IdentityContext.Provider value={fixedPurpose === "identity"}>
    <Form<Values> {...props} data-form-purpose={fixedPurpose} />
  </IdentityContext.Provider>;
}

export function IdentitySubmitButton({ block, loading, children }: { block?: boolean; loading: boolean; children: ReactNode }) {
  if (!useContext(IdentityContext)) throw new Error("身份提交按钮只能用于本人身份表单");
  return <Button type="primary" htmlType="submit" block={block} loading={loading}>{children}</Button>;
}

export function IdentityLogoutButton({ onLogout }: { onLogout: () => void }) {
  if (!useContext(IdentityContext)) throw new Error("退出登录按钮只能用于本人身份表单");
  return <Button type="link" htmlType="button" block onClick={onLogout}>退出登录</Button>;
}
