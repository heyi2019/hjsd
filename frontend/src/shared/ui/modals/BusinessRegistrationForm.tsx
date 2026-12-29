import type { FixedFormPurpose } from "../FixedForm";
import { CompactActions } from "../CompactActions";
import { HistoryOutlined, InfoCircleOutlined, UnorderedListOutlined } from "@ant-design/icons";
import { Form, type FormProps } from "antd";
import { createContext, useContext, type ReactNode } from "react";
import { H5DisclosureButton } from "@h5/shared/ui/H5Disclosure";
import { useRequestSession } from "../../hooks/useLatestRequest";
import { useFormSectionCollapse } from "../../forms/useFormSectionCollapse";
import { FormField } from "../AdaptiveFormGrid/FormField";
import { HelpHint } from "../HelpHint";
import "./BusinessRegistrationForm.css";

export const H5CreateContext = createContext(false);
export const H5FormCardsContext = createContext(false);

function CreateSectionIcon({ icon }: { icon?: ReactNode }) {
  const create = useContext(H5CreateContext);
  return create && icon ? <span className="h5-create-form__icon" aria-hidden>{icon}</span> : null;
}

export type BusinessRegistrationFormProps<Values = Record<string, unknown>> = FormProps<Values> & {
  /** 当前业务表单的后端配置作用域，便于排查和自动化验证。 */
  scope?: string;
  fixedPurpose?: FixedFormPurpose;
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
  fixedPurpose,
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
  const cards = useContext(H5FormCardsContext);
  const validation = useRequestSession(props.form);
  const revealFirstError = cards && scrollToFirstError && props.form && !props.onFinishFailed;
  return (
    <Form
      {...props}
      onFinishFailed={revealFirstError ? ({ errorFields }) => {
        const first = errorFields[0];
        if (!first) return;
        const token = validation.start();
        // 等折叠区展开后再定位，避免按收起时的高度滚到页脚下方。
        requestAnimationFrame(() => {
          if (validation.isCurrent(token)) props.form?.scrollToField(first.name, { block: "center" });
        });
      } : props.onFinishFailed}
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
      scrollToFirstError={revealFirstError ? false : scrollToFirstError}
      className={["ui-form-spaced", "business-registration-form", className].filter(Boolean).join(" ")}
      data-form-scope={scope}
      data-form-purpose={fixedPurpose}
    >
      {children}
    </Form>
  );
}

export type BusinessRegistrationSectionProps = {
  title: ReactNode;
  h5Icon?: ReactNode;
  h5Submit?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
};

/** 建单式注册表的业务分区卡片。 */
export function BusinessRegistrationSection({
  title,
  h5Icon,
  h5Submit,
  description,
  action,
  children,
  className,
}: BusinessRegistrationSectionProps) {
  const cards = useContext(H5FormCardsContext);
  const collapsible = cards && typeof title === "string";
  const { root, collapsed, toggle } = useFormSectionCollapse(collapsible);
  return (
    <section ref={root} className={["business-registration-section", className].filter(Boolean).join(" ")}
      data-collapsed={collapsed || undefined}>
      <header className="business-registration-section__header">
        <div className="business-registration-section__heading">
          <h2 className="business-registration-section__title" aria-label={typeof title === "string" ? title : undefined}>
            <CreateSectionIcon icon={h5Icon} />
            {description ? <HelpHint label={typeof title === "string" ? title : "分区"} text={title}>{description}</HelpHint> : title}
          </h2>
        </div>
        {action ? <div hidden={collapsed} className="business-registration-section__action">{action}</div> : null}
        {collapsible && <H5DisclosureButton className="h5-form-card-toggle" label={title} expanded={!collapsed} onClick={toggle}>
          <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 15l7-7 7 7" />
          </svg>
        </H5DisclosureButton>}
      </header>
      <div hidden={collapsed} className="business-registration-section__fields">{children}</div>
      {cards && h5Submit}
    </section>
  );
}

/** PC 登记按钮跟随录入区，和下方历史记录的行内编辑分别操作。 */
export function RegistrationActions({ hint, busy, children }: { hint?: string; busy: boolean; children: ReactNode }) {
  return <div className="registration-actions">
    {hint && <span><InfoCircleOutlined aria-hidden /> {hint}</span>}
    <CompactActions cancelDisabled={busy} divider={false}>{children}</CompactActions>
  </div>;
}

/** 桌面历史区共用标题；笔数、汇总浮层和编辑状态由业务维护。 */
export function RegistrationHistoryTitle({ title, children }: { title: string; children?: ReactNode }) {
  return <h2 className="registration-history-title"><UnorderedListOutlined aria-hidden />{title}{children}</h2>;
}

/** 明细沿用原来的表单实例和编辑权限，仅在手机分卡时添加折叠标题。 */
export function RegistrationHistory({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const cards = useContext(H5FormCardsContext);
  if (!cards) return <>{children}</>;
  return <BusinessRegistrationSection title={title} action={action} className="h5-registration-history" h5Icon={<HistoryOutlined />}>
    {children}
  </BusinessRegistrationSection>;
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
