/** 自定义字段渲染与选项解析；拆分自 ConfigurableField.tsx。 */
import { Form, Input, InputNumber, Switch, Typography } from "antd";
import type { Rule } from "antd/es/form";
import type { InputProps, InputRef } from "antd";
import { createContext, forwardRef, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { DateField, dateValueFromEvent, dateValueProps, Select } from "../../ui";
import type { OrderFormField, SectionLayout } from "../../api/types/forms";
import { useFieldConfig, useSectionLabels, type FieldConfigMap } from "./context";
import { useFieldCondition, type NestedFormRecord } from "./rules";
import { DeviceLayoutContext } from "./deviceLayout";
import { requiredTextRules } from "../../lib/validators";

const CUSTOM_SECTION_LABEL: Record<NonNullable<OrderFormField["section"]>, string> = {
  ACCOUNT_PRODUCT: "账号 / 产品补充信息",
  BUSINESS: "业务方案补充信息",
  DELIVER: "交付补充信息",
  OPERATION: "运营信息",
  FINANCE: "费用与资金补充信息",
  PARTICIPANT: "客户 / 供货方补充信息",
  EXTRA: "其他补充信息",
};

type SectionGroups = Map<string, OrderFormField[]>;
const emptyLayouts: Record<string, SectionLayout> = {};
const SectionLayouts = createContext(emptyLayouts);
function useSectionLayouts() {
  const original = useContext(SectionLayouts);
  const layout = useContext(DeviceLayoutContext);
  return useMemo(() => {
    if (!layout) return original;
    const result = { ...original };
    for (const [key, section] of Object.entries(layout.sections ?? {})) {
      result[key] = {
        columns: layout.columns ?? original[key]?.columns ?? 2,
        position: section.position ?? original[key]?.position,
        collapsed: section.collapsed ?? original[key]?.collapsed ?? false,
      };
    }
    return result;
  }, [original, layout]);
}

const CustomFieldSectionsContext = createContext<{ config: FieldConfigMap; groups: SectionGroups } | null>(null);

function groupCustomFields(config: FieldConfigMap): SectionGroups {
  const groups: SectionGroups = new Map();
  for (const field of Object.values(config)) {
    if (!field.is_custom || !field.is_active) continue;
    const section = field.section ?? "EXTRA";
    const defs = groups.get(section) ?? [];
    defs.push(field);
    groups.set(section, defs);
  }
  for (const defs of groups.values()) defs.sort((a, b) => a.sort_order - b.sort_order);
  return groups;
}

/** 多个独立板块共享当前表单的字段分组；每次表单重渲染时重新读取配置。 */
export function CustomFieldSectionsProvider({ children, layouts }: { children: ReactNode; layouts?: Record<string, SectionLayout> }): ReactElement {
  const config = useFieldConfig();
  // config 引用稳定（EMPTY_FIELD_CONFIG / state.config）；缓存 value 避免每次渲染重跑分组并让所有消费者重渲染。
  const value = useMemo(() => ({ config, groups: groupCustomFields(config) }), [config]);
  return <CustomFieldSectionsContext.Provider value={value}>
    <SectionLayouts.Provider value={layouts ?? emptyLayouts}>{children}</SectionLayouts.Provider>
  </CustomFieldSectionsContext.Provider>;
}

/** 渲染当前作用域（FieldConfigContext）下的自定义字段区块；无自定义字段时不渲染。
 *  值通过 CustomFormField 归集到 form_extra.<field_key>，随表单提交上报。 */
export function CustomFieldSection(props: { testIdSuffix?: string; section?: OrderFormField["section"] } = {}): ReactElement | null {
  const cfg = useFieldConfig();
  const cached = useContext(CustomFieldSectionsContext);
  const section = props.section ?? "EXTRA";
  // 仅建单提供了末尾的占位区。独立补充字段区绝不能因排序配置被隐藏。
  const layouts = useSectionLayouts();
  const positioned = cached?.config === cfg && layouts[section]?.position;
  const defs = useMemo(() => {
    if (positioned) return [];
    if (cached?.config === cfg) return cached.groups.get(section) ?? [];
    return Object.values(cfg).filter(field => field.is_custom && field.is_active && (field.section ?? "EXTRA") === section)
      .sort((a, b) => a.sort_order - b.sort_order);
  }, [cached, cfg, section, positioned]);
  if (positioned) return null;
  return <CustomFieldSectionContent defs={defs} section={props.section ?? "EXTRA"} testIdSuffix={props.testIdSuffix} />;
}

function CustomFieldSectionContent({ defs, section, testIdSuffix, className, flat, showValueTitle }: { showValueTitle?: boolean; flat?: boolean; defs: OrderFormField[]; section: string; testIdSuffix?: string; className?: string }): ReactElement | null {
  const sectionLabels = useSectionLabels();
  const device = useContext(DeviceLayoutContext);
  const layout = useSectionLayouts()[section];
  const order = device?.sections?.[section]?.field_order;
  const sorted = useMemo(() => {
    if (!order?.length) return defs;
    const ranks = new Map(order.map((id, index) => [id, index]));
    return [...defs].sort((a, b) => (ranks.get(a.id) ?? order.length) - (ranks.get(b.id) ?? order.length));
  }, [defs, order]);
  const [expanded, setExpanded] = useState<boolean>();
  const collapsed = !(expanded ?? !layout?.collapsed);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = root.current;
    if (!collapsed || !node) return;
    // 折叠只隐藏控件，仍参与校验；出现错误时自动展开。
    const revealErrors = () => {
      if (node.querySelector(".ant-form-item-has-error, [aria-invalid=true]")) setExpanded(true);
    };
    revealErrors();
    const observer = new MutationObserver(revealErrors);
    observer.observe(node, { subtree: true, attributes: true, attributeFilter: ["class", "aria-invalid"], childList: true });
    return () => observer.disconnect();
  }, [collapsed, defs.length]);
  if (defs.length === 0) return null;
  const title = sectionLabels[section] ?? CUSTOM_SECTION_LABEL[section] ?? section;
  return (
    <section ref={root} className={["ui-stack", "custom-field-section", className].filter(Boolean).join(" ")} data-columns={device?.columns ?? layout?.columns}
      data-collapsed={collapsed || undefined} data-testid={`custom-fields${testIdSuffix ? `-${testIdSuffix}` : ""}`}>
      {layout ? <button type="button" className="custom-field-section__toggle" aria-expanded={!collapsed}
        onClick={() => setExpanded(collapsed)}>{title}<span>{collapsed ? "展开" : "收起"}</span></button>
        : <Typography.Text type="secondary" strong>{title}</Typography.Text>}
      {sorted.map((def) => (
        <CustomFormField key={def.id} def={def} flat={flat} showValueTitle={showValueTitle} />
      ))}
    </section>
  );
}

/** 平铺值保留原来的字段路径，只有显式配置分组时才增加板块。 */
export function FlatCustomFields({ fields, showValueTitle }: { fields: OrderFormField[]; showValueTitle?: boolean }) {
  const device = useContext(DeviceLayoutContext);
  if (!device || !Object.keys(device.sections ?? {}).length) {
    return <>{fields.map(def => <CustomFormField key={def.field_key} def={def} flat showValueTitle={showValueTitle} />)}</>;
  }
  const groups = groupCustomFields(Object.fromEntries(fields.map(field => [field.field_key, field])));
  const position = (key: string) => device.sections[key]?.position ?? 0;
  return <>{[...groups].sort(([a], [b]) => position(a) - position(b)).map(([section, defs]) =>
    <CustomFieldSectionContent key={section} defs={defs} section={section} flat showValueTitle={showValueTitle} />)}</>;
}

/** 在没有固定板块布局的表单中展示所有已配置的自定义字段。 */
export function CustomFieldSections({ testIdSuffix, excludeSections = [], className }: { testIdSuffix?: string; excludeSections?: string[]; className?: string }): ReactElement {
  const cfg = useFieldConfig();
  const cached = useContext(CustomFieldSectionsContext);
  const excluded = new Set(excludeSections);
  const sections = cached?.config === cfg ? cached.groups : groupCustomFields(cfg);
  const layouts = useSectionLayouts();
  const ordered = [...sections].filter(([section]) => !excluded.has(section) || layouts[section]?.position)
    .sort(([left], [right]) => (layouts[left]?.position ?? 0) - (layouts[right]?.position ?? 0));
  return <>{ordered.map(([section, defs]) => <CustomFieldSectionContent key={section} section={section}
    defs={defs} className={className}
    testIdSuffix={testIdSuffix ? `${testIdSuffix}-${section.toLowerCase()}` : undefined} />)}</>;
}

/** 解析配置选项：后端只返回 {value,label} 对象。 */
export function resolveOptionItems(
  options: Array<{ value: string; label: string }> | null | undefined,
): Array<{ value: string; label: string }> {
  return (options ?? []).map((item) => {
    if (!item || typeof item !== "object" || typeof item.value !== "string" || typeof item.label !== "string") {
      throw new Error("选项必须使用 value/label 对象");
    }
    return item;
  });
}

/** 默认将值归集到 form_extra；flat 用于已有的平铺字段表单。 */
const ValueTitleInput = forwardRef<InputRef, InputProps>(function ValueTitleInput(props, ref) {
  return <Input {...props} ref={ref} title={typeof props.value === "string" ? props.value : undefined} />;
});

type TextDraft = { manual: boolean; previous?: string };

/** 来源变化时只同步未手填的建单草稿，手动清空也算接管。 */
function CopyTextDraft({ source, target, draft }: {
  source: string; target: string; draft: TextDraft;
}) {
  const form = Form.useFormInstance();
  const value = Form.useWatch(["form_extra", source], form);
  useEffect(() => {
    const path = ["form_extra", target];
    const current = form.getFieldValue(path);
    if (draft.manual || form.isFieldTouched(path) || (current != null && current !== draft.previous)) return;
    const next = typeof value === "string" ? value : undefined;
    if (current === next) return;
    draft.previous = next;
    form.setFields([{ name: path, value: next, touched: false, errors: [] }]);
  }, [form, source, target, value, draft]);
  return null;
}

type CustomFieldProps = {
  def: OrderFormField;
  flat?: boolean;
  nested?: NestedFormRecord;
  showValueTitle?: boolean;
};

type FieldWithDraft = CustomFieldProps & { draft: TextDraft };

export function CustomFormField(props: CustomFieldProps): ReactElement {
  // 隐藏或切换条件时保留手填标记，避免来源文本重新覆盖草稿。
  const draft = useRef<TextDraft>({ manual: false });
  const { active, watcher } = useFieldCondition(props.def.required ? null : props.def.required_when, props.nested);
  return <><CustomFieldControl {...props} draft={draft.current} required={props.def.required || Boolean(active)} />{watcher}</>;
}

function CustomFieldControl({ def, flat, nested, showValueTitle, draft, required }: FieldWithDraft & { required: boolean }) {
  const name = nested ? [nested.field, nested.extras, def.field_key] : flat ? def.field_key : ["form_extra", def.field_key];
  const sections = useContext(CustomFieldSectionsContext);
  const unmet = sections && !required && def.required_when && def.is_custom ? def.required_when : null;
  const disabled = Boolean(unmet?.readonly_when_unmet);
  const { hint, minimum, maximum, max_length, copy_from } = def.input_rules ?? {};
  const span = sections && def.input_rules?.column_span;
  const itemClass = span ? `custom-field-span-${span}` : undefined;
  const extra = disabled ? "条件未满足，当前值不会提交" : hint || undefined;
  const { label, field_type } = def;
  const rules = useMemo<Rule[]>(() => {
    const baseRules = required ? [{ required: true, message: `${label}必填` }] : [];
    const result: Rule[] = field_type === "TEXT" ? requiredTextRules(baseRules) : baseRules;
    if (disabled) return result;
    if (field_type === "TEXT" && max_length != null) {
      result.push({ validator: async (_, value) => {
        if (typeof value === "string" && Array.from(value).length > max_length) {
          throw new Error(`${label}最多填写 ${max_length} 个字符`);
        }
      } });
    }
    if (field_type === "NUMBER") {
      if (minimum != null) result.push({ type: "number", min: minimum, message: `${label}不能小于 ${minimum}` });
      if (maximum != null) result.push({ type: "number", max: maximum, message: `${label}不能大于 ${maximum}` });
    }
    return result;
  }, [required, label, field_type, disabled, max_length, minimum, maximum]);
  const hidden = Boolean(unmet?.hide_when_unmet);
  const options = useMemo(
    () => !hidden && (field_type === "SELECT" || field_type === "MULTI_SELECT")
      ? resolveOptionItems(def.options) : undefined,
    [hidden, field_type, def.options],
  );
  if (hidden) return null;
  switch (def.field_type) {
    case "NUMBER":
      return (
        <Form.Item className={itemClass} extra={extra} name={name} label={def.label} rules={rules}>
          <InputNumber disabled={disabled} className="ui-control-full" />
        </Form.Item>
      );
    case "DATE":
      return (
        <Form.Item
          name={name}
          label={def.label}
          rules={rules}
          className={itemClass} extra={extra}
          getValueFromEvent={dateValueFromEvent}
          getValueProps={dateValueProps}
        >
          <DateField disabled={disabled} />
        </Form.Item>
      );
    case "BOOLEAN":
      return (
        <Form.Item className={itemClass} extra={extra} name={name} label={def.label} valuePropName="checked" rules={rules}>
          <Switch disabled={disabled} />
        </Form.Item>
      );
    case "SELECT":
      return (
        <Form.Item className={itemClass} extra={extra} name={name} label={def.label} rules={rules}>
          <Select disabled={disabled} options={options} allowClear />
        </Form.Item>
      );
    case "MULTI_SELECT":
      return (
        <Form.Item className={itemClass} extra={extra} name={name} label={def.label} rules={rules}>
          <Select disabled={disabled} mode="multiple" options={options} allowClear />
        </Form.Item>
      );
    default:
      return <>
        {sections && copy_from && !flat && !nested && <CopyTextDraft key={copy_from} source={copy_from} target={def.field_key} draft={draft} />}
        <Form.Item className={itemClass} extra={extra} name={name} label={def.label} rules={rules}>
          {showValueTitle ? <ValueTitleInput disabled={disabled} /> : <Input disabled={disabled} onChange={() => { draft.manual = true; }} />}
        </Form.Item>
      </>;
  }
}
