/** 受配置驱动的 Form.Item 与 BusinessRegistrationField 布局项；拆分自 ConfigurableField.tsx。 */
import { Form, Radio } from "antd";
import type { FormItemProps, Rule } from "antd/es/form";
import { Children, cloneElement, isValidElement, useMemo } from "react";
import type { ReactElement, ReactNode } from "react";
import { BusinessRegistrationField, HelpHint, Select } from "../../ui";
import type { OrderFormField } from "../../api/types/forms";
import { fieldConfigFor, useFieldConfig } from "./context";
import type { FieldConfigMap } from "./context";
import { isFieldActive, fieldLabel, resolveRules, useFieldCondition } from "./rules";
import { resolveOptionItems } from "./custom-fields";

type ItemProps = {
  cfg?: FieldConfigMap;
  name: string;
  label?: string;
  /** 卡片式标题字段（如「账号号价」由外部卡片 div 展示）不渲染 antd 自带 label。 */
  hideLabel?: boolean;
  /** 系统自动填写的字段仍参与表单取值，不显示编辑控件。 */
  hidden?: boolean;
  /** 核心业务字段即使被旧配置误停用也必须保留，避免表单出现只有标题没有输入控件。 */
  alwaysActive?: boolean;
  /** 后端固定要求的字段不允许被历史配置改成选填。 */
  alwaysRequired?: boolean;
  rules?: Rule[];
  dependencies?: FormItemProps["dependencies"];
  valuePropName?: string;
  tooltip?: ReactNode;
  labelHelp?: ReactNode;
  /** 固定展示名称：字段键与配置仍保留，避免历史配置的旧文案影响统一业务术语。 */
  fixedLabel?: string;
  /** 字段下方的补充说明文案（antd Form.Item.extra）。 */
  extra?: ReactNode;
  /** 字段下方的校验/提示信息（antd Form.Item.help）。 */
  help?: ReactNode;
  /** 受控值转换：例如日期控件展示 Dayjs、提交仍保留后端日期字符串。 */
  getValueFromEvent?: FormItemProps["getValueFromEvent"];
  getValueProps?: FormItemProps["getValueProps"];
  className?: string;
  initialValue?: unknown;
  children: ReactNode;
};

type NestedItemProps = Pick<ItemProps, "cfg" | "name" | "label" | "fixedLabel" | "rules" | "initialValue" | "className" | "children"> & {
  /** 保留校验提示时关闭 noStyle；嵌套的紧凑字段默认不额外占位。 */
  noStyle?: boolean;
};

export function CfgItem(props: ItemProps) {
  return <ConfiguredItem {...props} />;
}

/** 布局项负责标签，内层 Form.Item 负责字段名和校验。 */
export function CfgNestedItem(props: NestedItemProps) {
  return <ConfiguredItem {...props} nested />;
}

type FieldProps = ItemProps & { nested?: boolean; noStyle?: boolean };
type ActiveFieldProps = FieldProps & { cfg: FieldConfigMap };

function ConfiguredItem(props: FieldProps) {
  const context = useFieldConfig();
  const cfg = props.cfg ?? context;
  const def = fieldConfigFor(cfg, props.name);
  const { values, watcher } = useFieldCondition(def?.required ? null : def?.required_when);
  if (!props.alwaysActive && def && !def.is_active) return null;
  return <><ResolvedItem {...props} cfg={cfg} values={values} />{watcher}</>;
}

function isRequired(rule: Rule) {
  return Boolean((rule as { required?: boolean }).required);
}

function ResolvedItem(props: ActiveFieldProps & { values?: Record<string, unknown> }) {
  const { cfg, name, rules: baseRules, alwaysRequired, values } = props;
  const { rules, required } = useMemo(() => {
    const resolved = resolveRules(cfg, name, baseRules, values);
    const required = resolved.some(isRequired);
    if (!alwaysRequired || required) return { rules: resolved, required };
    const original = baseRules?.filter(isRequired);
    return { rules: [...resolved, ...(original?.length ? original : [{ required: true }])], required: true };
  }, [cfg, name, baseRules, alwaysRequired, values]);
  const label = props.fixedLabel ?? fieldLabel(cfg, name, props.label ?? "");
  const control = injectOptionsIfMissing(props.children, fieldConfigFor(cfg, name), required);
  if (props.nested) return (
    <BusinessRegistrationField className={props.className} label={label} required={required}>
      <Form.Item noStyle={props.noStyle ?? true} name={name} rules={rules} initialValue={props.initialValue}>
        {control}
      </Form.Item>
    </BusinessRegistrationField>
  );
  return (
    <Form.Item
      name={props.name}
      dependencies={props.dependencies}
      hidden={props.hidden}
      label={props.hideLabel ? undefined : props.labelHelp ? <HelpHint label={label} text={label}>{props.labelHelp}</HelpHint> : label}
      rules={rules}
      valuePropName={props.valuePropName}
      tooltip={props.tooltip}
      extra={props.extra}
      help={props.help}
      getValueFromEvent={props.getValueFromEvent}
      getValueProps={props.getValueProps}
      className={props.className}
      initialValue={props.initialValue}
    >
      {control}
    </Form.Item>
  );
}

/** 为 Form.List 等自己管理字段名的组合控件提供配置驱动的显示与标签。 */
export function CfgGroup(props: { name: string; label: string; children: ReactNode }): ReactElement | null {
  const cfg = useFieldConfig();
  if (!isFieldActive(cfg, props.name)) return null;
  return <Form.Item label={fieldLabel(cfg, props.name, props.label)}>{props.children}</Form.Item>;
}

/** 若 children 内的 Select / Radio.Group 未显式传 options，且字段配置带有选项集，则注入。
 *  动态数据源下拉（options 由 pools.map 等运行时计算）因显式传了 options 不会被覆盖。 */
export function injectOptionsIfMissing(
  children: ReactNode,
  def?: OrderFormField,
  required = false,
): ReactNode {
  let items: ReturnType<typeof resolveOptionItems> | undefined;
  const inject = (child: ReactNode) => {
    if (!isValidElement<{ options?: unknown; placeholder?: unknown }>(child)) return child;
    const { options, placeholder } = child.props;
    const hidePlaceholder = required && typeof placeholder === "string" && placeholder.includes("可选填");
    const needsOptions = (child.type === Select || child.type === Radio.Group)
      && options === undefined && Boolean(def?.options?.length);
    if (!needsOptions && !hidePlaceholder) return child;
    if (needsOptions) items ??= resolveOptionItems(def?.options);
    return cloneElement(child, {
      ...(needsOptions ? { options: items } : {}),
      ...(hidePlaceholder ? { placeholder: undefined } : {}),
    });
  };
  if (isValidElement(children)) return inject(children);
  const mapped = Children.map(children, inject);
  // Form.Item(name) 必须接收单一控件。JSX 中控件前后的格式空白也可能被保留为
  // 非元素 child；按可渲染元素归一化，保证单控件场景还原为元素本身。
  const elements = Children.toArray(mapped).filter(isValidElement);
  return elements.length === 1 ? elements[0] : mapped;
}
