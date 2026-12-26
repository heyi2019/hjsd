import { groupSectionFields } from "./sectionFields";
import type { InputRef } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { orderFormFieldsApi } from "../../../../shared/api/orders-api/order-form-fields";
import type { OrderFormField, SectionLayout } from "../../../../shared/api/types/forms";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useLatestRequest, useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { DEFAULT_SECTION_ORDER, FIELD_SECTION_OPTIONS } from "./OrderFormFieldsPanel.fragments";

const emptyLabels: Record<string, string> = {};
const emptyLayouts: Record<string, SectionLayout> = {};
const defaultLabels = new Map(FIELD_SECTION_OPTIONS.map(item => [item.value, item.label]));

function isSectionLabels(value: unknown): value is Record<string, string> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value)
    && Object.values(value).every((label) => typeof label === "string"));
}

/** 管理各作用域的板块配置、编辑草稿和异步请求。 */
export function useOrderFormSections({ activeType, activeTypeRef, mountedRef, rows, setRows, setError, load }: {
  activeType: string;
  activeTypeRef: MutableRefObject<string>;
  mountedRef: MutableRefObject<boolean>;
  rows: OrderFormField[];
  setRows: Dispatch<SetStateAction<OrderFormField[]>>;
  setError: Dispatch<SetStateAction<NormalizedError | null>>;
  load: (scope: string) => Promise<void>;
}) {
  const layoutEnabled = ["HS", "TH", "DG"].includes(activeType);
  const [layoutDraft, setLayoutDraft] = useState<SectionLayout>({ columns: 2, collapsed: false });
  const [sectionConfig, setSectionConfig] = useState<{ scope: string; labels: Record<string, string>; layouts: Record<string, SectionLayout> } | null>(null);
  const [sectionLoading, setSectionLoading] = useState(true);
  const [savingScopes, setSavingScopes] = useState<Set<string>>(() => new Set());
  const sectionSaveInFlight = useRef(new Set<string>());
  const sectionSaving = savingScopes.has(activeType);
  const sectionSession = useRequestSession(activeType);
  const [sectionError, setSectionError] = useState<{ message: string; code?: string } | null>(null);
  const sectionLabels = sectionConfig?.scope === activeType ? sectionConfig.labels : emptyLabels;
  const layouts = sectionConfig?.scope === activeType ? sectionConfig.layouts : emptyLayouts;
  const sectionReady = sectionConfig?.scope === activeType && !sectionLoading && !sectionSaving && !sectionError;
  const [editingSectionValue, setEditingSectionValue] = useState<string | null>(null);
  const [addingSection, setAddingSection] = useState(false);
  const [sectionDraft, setSectionDraft] = useState({ value: "", label: "" });
  const sectionKeyInputRef = useRef<InputRef>(null);
  const sectionLabelInputRef = useRef<InputRef>(null);
  const sectionFields = useMemo(() => groupSectionFields(rows), [rows]);
  const labelsByKey = useMemo(() => {
    const extra = new Set([...Object.keys(sectionLabels), ...sectionFields.keys()]);
    for (const key of DEFAULT_SECTION_ORDER) extra.delete(key);
    const labels = new Map<string, string>();
    for (const key of [...DEFAULT_SECTION_ORDER, ...[...extra].sort()]) {
      labels.set(key, sectionLabels[key] ?? defaultLabels.get(key) ?? key);
    }
    return labels;
  }, [sectionLabels, sectionFields]);
  const orderedSectionOptions = useMemo(() =>
    Array.from(labelsByKey, ([value, label]) => ({ value, label })), [labelsByKey]);
  const sectionLabel = useCallback((key?: string) =>
    labelsByKey.get(key ?? "EXTRA") ?? "其他补充信息", [labelsByKey]);
  const sectionManagementRows = useMemo(() => orderedSectionOptions.map((section, index) => ({
    ...section,
    layout: layouts[section.value],
    count: sectionFields.get(section.value)?.count ?? 0,
    index,
  })), [orderedSectionOptions, layouts, sectionFields]);

  const originalSections = useRef<typeof sectionConfig>(null);
  const editSection = (value: string) => {
    const label = labelsByKey.get(value);
    if (label === undefined) return;
    setAddingSection(false);
    originalSections.current = sectionConfig;
    setLayoutDraft(layouts[value] ?? { columns: 2, collapsed: false });
    setEditingSectionValue(value);
    setSectionDraft({ value, label });
  };

  const beginAddSection = () => {
    originalSections.current = sectionConfig;
    setEditingSectionValue(null);
    setLayoutDraft({ columns: 2, collapsed: false });
    setAddingSection(true);
    setSectionDraft({ value: "", label: "" });
  };

  const saveSection = async () => {
    if (!sectionReady || sectionSaveInFlight.current.has(activeType)) return;
    const rawValue = sectionKeyInputRef.current?.input?.value ?? sectionDraft.value;
    const label = sectionLabelInputRef.current?.input?.value ?? sectionDraft.label;
    const value = label.trim();
    if (!value) return;
    const key = (rawValue ?? editingSectionValue ?? "").trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{0,31}$/.test(key)) {
      appMessage.error("板块键需为大写字母、数字或下划线，且以字母开头");
      return;
    }
    if (labelsByKey.has(key) && key !== editingSectionValue) {
      appMessage.error("板块键已存在");
      return;
    }
    const previousKey = editingSectionValue;
    if (!addingSection && !previousKey) return;
    const scope = activeType;
    const token = sectionSession.current();
    sectionSaveInFlight.current.add(scope);
    setSavingScopes(new Set(sectionSaveInFlight.current));
    try {
      const original = previousKey ? layouts[previousKey] : undefined;
      const changed = layoutDraft.columns !== (original?.columns ?? 2)
        || layoutDraft.collapsed !== (original?.collapsed ?? false)
        || (layoutDraft.position ?? null) !== (original?.position ?? null);
      const layout = layoutEnabled && changed ? layoutDraft : undefined;
      const before = originalSections.current;
      const expected = { expected_labels: before?.labels ?? sectionLabels, expected_layouts: before?.layouts ?? layouts };
      const labels = previousKey && key !== previousKey
        ? await orderFormFieldsApi.renameSection({ ...expected, order_type_code: scope, from_key: previousKey, to_key: key, label: value, ...(layout ? { layout } : {}) })
        : await orderFormFieldsApi.saveSectionLabels({ ...expected, order_type_code: scope, labels: { [key]: value }, ...(layout ? { layouts: { [key]: layout } } : {}) });
      if (!sectionSession.isCurrent(token)) {
        if (mountedRef.current && activeTypeRef.current === scope) {
          void load(scope);
          void loadSectionLabels(scope);
        }
        return;
      }
      if (!isSectionLabels(labels)) {
        setSectionConfig(null);
        setSectionError({ message: "板块已保存，但返回数据异常，请重新加载" });
        setEditingSectionValue(null);
        setAddingSection(false);
        setSectionDraft({ value: "", label: "" });
        if (previousKey && key !== previousKey) void load(scope);
        return;
      }
      if (previousKey && key !== previousKey) {
        setRows((current) => current.map((row) => (
          (row.section ?? "EXTRA") === previousKey ? { ...row, section: key } : row
        )));
      }
      const updated = { ...layouts };
      if (previousKey) delete updated[previousKey];
      const savedLayout = layout ?? original;
      if (savedLayout) updated[key] = savedLayout;
      setSectionConfig({ scope, labels, layouts: updated });
      setEditingSectionValue(null);
      setAddingSection(false);
      setSectionDraft({ value: "", label: "" });
      setError(null);
    } catch (err) {
      if (sectionSession.isCurrent(token)) setError(normalizeError(err));
      else if (mountedRef.current) appMessage.error(normalizeError(err).message);
    } finally {
      sectionSaveInFlight.current.delete(scope);
      if (mountedRef.current) setSavingScopes(new Set(sectionSaveInFlight.current));
    }
  };

  // 板块标题（覆盖映射）以业务类型为单位从后端读取，与建单表单共享同一份配置。
  const sectionLabelsSeqRef = useLatestRequest();
  const loadSectionLabels = useCallback(async (code: string) => {
    if (activeTypeRef.current !== code) return;
    const seq = sectionLabelsSeqRef.start();
    setSectionLoading(true);
    setSectionError(null);
    try {
      const [labels, loadedLayouts] = await Promise.all([
        orderFormFieldsApi.listSectionLabels(code),
        ["HS", "TH", "DG"].includes(code) ? orderFormFieldsApi.listSectionLayouts(code) : {},
      ]);
      if (!sectionLabelsSeqRef.isCurrent(seq) || activeTypeRef.current !== code) return;
      if (!isSectionLabels(labels)) {
        throw new Error("板块标题数据不完整，请重新加载");
      }
      setSectionConfig({ scope: code, labels, layouts: loadedLayouts ?? {} });
    } catch (err) {
      if (sectionLabelsSeqRef.isCurrent(seq) && activeTypeRef.current === code) {
        setSectionConfig(null);
        setSectionError(normalizeError(err));
      }
    } finally {
      if (sectionLabelsSeqRef.isCurrent(seq) && activeTypeRef.current === code) setSectionLoading(false);
    }
  }, []);
  useEffect(() => () => { sectionLabelsSeqRef.invalidate(); }, []);
  useEffect(() => { void loadSectionLabels(activeType); }, [activeType, loadSectionLabels]);

  const resetSection = () => {
    sectionSession.invalidate();
    setEditingSectionValue(null);
    setAddingSection(false);
    setSectionDraft({ value: "", label: "" });
  };
  return { layoutEnabled, layoutDraft, setLayoutDraft, sectionError, sectionLoading, sectionSaving, sectionReady,
    editingSectionValue, setEditingSectionValue, addingSection, setAddingSection,
    sectionDraft, setSectionDraft, sectionKeyInputRef, sectionLabelInputRef,
    orderedSectionOptions, sectionLabel, sectionManagementRows, sectionFields, editSection, beginAddSection,
    saveSection, loadSectionLabels, resetSection };
}
