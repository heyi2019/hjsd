import { orderLayoutFields, type groupSectionFields } from "./sectionFields";
import { HelpHint } from "@/shared/ui/HelpHint";
import { InputNumber, Segmented, Typography } from "antd";
import { useMemo, useState } from "react";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import type { DeviceLayout, DeviceSection } from "@/shared/api/types/forms";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useScopedReference } from "@/shared/reload/useScopedReference";
import { ErrorBanner, PermissionButton, Select } from "@/shared/ui";
import { appMessage } from "@/shared/ui/appFeedback";
import type { SectionManagementRow } from "../OrderFormFieldsPanel.fragments";

type Props = {
  scope: string;
  device: DeviceLayout["device"];
  sectionFields: ReturnType<typeof groupSectionFields>;
  sections: SectionManagementRow[];
};

const widths = [
  { value: 520, label: "简易 · 520px" }, { value: 720, label: "标准 · 720px" },
  { value: 900, label: "标准 · 900px" }, { value: 1080, label: "复杂 · 1080px" },
  { value: 1200, label: "复杂 · 1200px" },
];

/** 每个表单、每端各自保存，切换布局页签时不提交另一端的草稿。 */
export function DeviceLayoutEditor({ scope, device, sectionFields, sections }: Props) {
  const resource = useScopedReference("formSections", scope, orderFormFieldsApi.deviceLayouts, undefined);
  const [drafts, setDrafts] = useState<Record<string, { value: DeviceLayout; original: DeviceLayout | null }>>({});
  const key = scope + ":" + device;
  const draft = drafts[key];
  const session = useRequestSession(scope);
  const write = useAsyncAction();
  const layout: DeviceLayout = draft?.value ?? resource.data?.[device] ?? { device, sections: {} };
  const orderedFields = useMemo(() => {
    const result = new Map<string, ReturnType<typeof orderLayoutFields>>();
    for (const [key, { layoutFields }] of sectionFields) {
      if (layoutFields.length) result.set(key, orderLayoutFields(layoutFields, layout.sections[key]?.field_order));
    }
    return result;
  }, [sectionFields, layout.sections]);
  const disabled = write.pending || resource.loading || !!resource.error;
  const update = (value: DeviceLayout) => setDrafts(prev => ({
    ...prev, [key]: { value, original: prev[key] ? prev[key].original : resource.data?.[device] ?? null },
  }));
  const updateSection = (key: string, change: DeviceSection) => {
    update({ ...layout, sections: { ...layout.sections, [key]: { ...layout.sections[key], ...change } } });
  };
  const save = () => write.run(async () => {
    const token = session.current();
    const saved = await orderFormFieldsApi.saveDeviceLayout(scope, layout, draft ? draft.original : resource.data?.[device] ?? null);
    if (!session.isCurrent(token)) return;
    setDrafts(prev => ({ ...prev, [key]: { value: saved, original: saved } }));
    appMessage.success((device === "pc" ? "PC" : "H5") + " 布局已保存");
  });
  return <div className="device-layout-editor ui-stack">
    <ErrorBanner error={resource.error} onRetry={resource.retry} retrying={resource.loading} />
    <ErrorBanner error={write.error} />
    <div className="device-layout-editor__row">
      {layout.device === "pc" ? <label>PC 模板与初始宽度
        <Select aria-label="PC 模板与初始宽度" allowClear placeholder="按表单自动选择" options={widths}
          disabled={disabled} value={layout.width} onChange={width => update({ ...layout, width })} />
      </label> : <label>H5 弹窗模板
        <Segmented aria-label="H5 弹窗模板" disabled={disabled} value={layout.mode ?? "auto"}
          options={[{ label: "自动", value: "auto" }, { label: "底部弹出", value: "sheet" }, { label: "全屏", value: "full" }]}
          onChange={mode => update({ ...layout, mode: mode === "auto" ? undefined : mode as "full" | "sheet" })} />
      </label>}
      <label>每行最多列数
        <Segmented aria-label="每行最多列数" disabled={disabled} value={layout.columns ?? 0}
          options={[{ label: "自动", value: 0 }, ...(device === "pc" ? [1, 2, 3, 4] : [1, 2])]}
          onChange={value => update({ ...layout, columns: Number(value) || undefined })} />
      </label>
    </div>
    <Typography.Text type="secondary">只调整当前端。<HelpHint label="分端表单布局" text="布局说明">窄屏自动降列。补充字段按板块排序，填入序号的板块移到末尾，数字小的在前。业务必填规则沿用通用配置。</HelpHint></Typography.Text>
    {sections.map(({ value, label }) => {
      const section = layout.sections[value];
      const items = orderedFields.get(value);
      if (!items) return null;
      const move = (index: number, step: number) => {
        const ids = items.map(item => item.id);
        ids.splice(index + step, 0, ...ids.splice(index, 1));
        updateSection(value, { field_order: ids });
      };
      return <section className="ui-stack" key={value}>
        <strong>{label}</strong>
        <div className="device-layout-editor__row">
          <label>末尾排序<InputNumber aria-label={label + "末尾排序"} min={1} precision={0} placeholder="原位"
            disabled={disabled} value={section?.position} onChange={position => updateSection(value, { position: position ?? undefined })} /></label>
          <Segmented aria-label={label + "默认状态"} value={section?.collapsed == null ? "auto" : section.collapsed ? "closed" : "open"}
            disabled={disabled} options={[{ label: "沿用通用", value: "auto" }, { label: "展开", value: "open" }, { label: "折叠", value: "closed" }]}
            onChange={state => updateSection(value, { collapsed: state === "auto" ? undefined : state === "closed" })} />
        </div>
        {items.map((field, index) => <div className="device-layout-editor__row" key={field.id}>
          <span>{field.label}</span>
          {[-1, 1].map(step => {
            const verb = step < 0 ? "上移" : "下移";
            return <PermissionButton key={step} permission="field-definition.manage" size="small" aria-label={verb + field.label}
              disabled={disabled || !items[index + step]} onClick={() => move(index, step)}>{verb}</PermissionButton>;
          })}
        </div>)}
      </section>;
    })}
    <div className="device-layout-editor__row">
      <PermissionButton permission="field-definition.manage" type="primary" disabled={disabled} loading={write.pending}
        onClick={() => void save()}>保存{device === "pc" ? "PC" : "H5"}布局</PermissionButton>
      <PermissionButton permission="field-definition.manage" disabled={disabled}
        onClick={() => update({ device, sections: {} })}>恢复默认（保存后生效）</PermissionButton>
    </div>
  </div>;
}
