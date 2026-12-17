import { Form, type FormProps } from "antd";
import { createContext, useContext, type ReactNode } from "react";
import { FormField } from "../AdaptiveFormGrid/FormField";
import { HelpHint } from "../HelpHint";
import "./BusinessRegistrationForm.css";

export const H5CreateContext = createContext(false);

function CreateSectionIcon({ icon }: { icon?: ReactNode }) {
  const create = useContext(H5CreateContext);
  return create && icon ? <span className="h5-create-form__icon" aria-hidden>{icon}</span> : null;
}

export type BusinessRegistrationFormProps<Values = Record<string, unknown>> = FormProps<Values> & {
  /** 当前业务表单的后端配置作用域，便于排查和自动化验证。 */
  scope?: string;
  children?: ReactNode;
};

/**
 * ERP 统一登记表容器。
 *
 * 复用建单表单的横向标签、控件列、间距、错误滚动和表单标识。
 * 字段数量对应的列数与弹窗宽度由外层 BusinessActionModal 统一控制。
 */
export function BusinessRegistrationForm<Values = Record<string, unknown>>({
  scope,
  className,
  layout = "horizontal",
  labelAlign = "left",
  labelCol = { flex: "108px" },
  wrapperCol = { flex: "auto" },
  scrollToFirstError = true,
  onFinish,
  children,
  ...props
}: BusinessRegistrationFormProps<Values>) {
  return (
    <Form
      {...props}
      onFinish={onFinish ? (values) => {
        if (values && typeof values === "object") {
          const cleaned = Object.fromEntries(Object.entries(values).filter(([key]) => !key.startsWith("__field_config_ready_")));
          return onFinish(cleaned as Values);
        }
        return onFinish(values);
      } : undefined}
      layout={layout}
      labelAlign={labelAlign}
      labelCol={labelCol}
      wrapperCol={wrapperCol}
      scrollToFirstError={scrollToFirstError}
      className={["ui-form-spaced", "business-registration-form", className].filter(Boolean).join(" ")}
      data-form-scope={scope}
    >
      {children}
    </Form>
  );
}

export type BusinessRegistrationSectionProps = {
  title: ReactNode;
  h5Icon?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
};

/** 建单式注册表的业务分区卡片。 */
export function BusinessRegistrationSection({
  title,
  h5Icon,
  description,
  action,
  children,
  className,
}: BusinessRegistrationSectionProps) {
  return (
    <section className={["business-registration-section", className].filter(Boolean).join(" ")}>
      <header className="business-registration-section__header">
        <div className="business-registration-section__heading">
          <h2 className="business-registration-section__title" aria-label={typeof title === "string" ? title : undefined}>
            <CreateSectionIcon icon={h5Icon} />
            {title}{description ? <HelpHint label={typeof title === "string" ? title : "分区"}>{description}</HelpHint> : null}
          </h2>
        </div>
        {action ? <div className="business-registration-section__action">{action}</div> : null}
      </header>
      <div className="business-registration-section__fields">{children}</div>
    </section>
  );
}

export type BusinessRegistrationGroupProps = {
  title?: ReactNode;
  h5Icon?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
};

export type BusinessRegistrationFieldProps = {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  required?: boolean;
};

/** 建单式二级容器内的横向字段。 */
export function BusinessRegistrationField(props: BusinessRegistrationFieldProps) {
  return (
    <FormField
      className={["business-registration-field", props.className].filter(Boolean).join(" ")}
      labelClassName="business-registration-field__label"
      label={props.label}
      required={props.required}
    >
      {props.children}
    </FormField>
  );
}

/** 建单式分区内部的二级字段容器。 */
export function BusinessRegistrationGroup({ title, h5Icon, action, children, className }: BusinessRegistrationGroupProps) {
  return (
    <div className={["business-registration-group", className].filter(Boolean).join(" ")}>
      {title || action ? (
        <div className="business-registration-group__header">
          {title ? <h3 className="business-registration-group__title"><CreateSectionIcon icon={h5Icon} />{title}</h3> : <span />}
          {action ? <div className="business-registration-group__action">{action}</div> : null}
        </div>
      ) : null}
      <div className="business-registration-group__fields">{children}</div>
    </div>
  );
}
