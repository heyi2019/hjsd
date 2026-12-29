import { DetailLoading } from "@/shared/ui/PageLoading";
import { H5PartyOption } from "@h5/shared/ui/H5PartyOption";
import { counterpartyLabel } from "./partyLabels";
import { Form, Input } from "antd";
import { useCallback, useContext, useEffect, useRef } from "react";
import { counterpartiesApi } from "../../api/counterparties.api";
import { FieldConfigStatus, useFieldConfig, useOrderFormConfig } from "../configurable-field/context";
import { isFieldActive, resolveRules, useConditionValues } from "../configurable-field/rules";
import { CustomFormField } from "../configurable-field/custom-fields";
import { CfgItem } from "../configurable-field/items";
import { useOptionSetResource } from "@/shared/lib/options/optionSets";
import { ErrorBanner, PermissionButton, Select } from "../../ui";
import { usePartyPicker } from "./usePartyPicker";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5FormCardsContext } from "../../ui/modals/BusinessRegistrationForm";

export function CounterpartyField({ placeholder, required, selectedId, selectedLabel, permission, requiredMessage, fixedType, onInteraction, sourceFieldKey = "__supplier_source" }: { placeholder?: string; required: boolean; selectedId?: number | null; selectedLabel?: string; permission: React.ComponentProps<typeof PermissionButton>["permission"]; requiredMessage?: string; fixedType?: string; onInteraction?: () => void; sourceFieldKey?: string }) {
  const mobile = useH5Viewport();
  const cards = useContext(H5FormCardsContext);
  const findCounterparties = useCallback((keyword: string) => cards
    ? counterpartiesApi.options(undefined, keyword, false, true) : counterpartiesApi.options(undefined, keyword), [cards]);
  const { form, creating, options, searchText, open, setOpen, selected, picker, search, select, editName, create } =
    usePartyPicker("counterparty", findCounterparties, counterpartyLabel, false);
  const types = useOptionSetResource("COUNTERPARTY_TYPE", creating);
  const sources = useOptionSetResource("SUPPLIER_SOURCE", creating);
  const config = useFieldConfig();
  const conditionValues = useConditionValues(config, sourceFieldKey);
  const sourceActive = isFieldActive(config, sourceFieldKey);
  const fields = useOrderFormConfig(creating ? "COUNTERPARTY" : undefined);
  const initialized = useRef(false);
  useEffect(() => {
    if (!creating) { initialized.current = false; return; }
    if (initialized.current || !types.options) return;
    initialized.current = true;
    const allowed = types.options.filter((item) => !item.disabled);
    const defaultType = allowed.find((item) => item.is_default) ?? allowed[0];
    if (defaultType && !form.isFieldTouched(["counterparty_input", "type"]) && !form.getFieldValue(["counterparty_input", "type"])) {
      form.setFieldValue(["counterparty_input", "type"], defaultType.value);
    }
  }, [creating, types.options, form, fixedType]);
  useEffect(() => {
    if (!creating || !sourceActive || !sources.options || form.isFieldTouched(["counterparty_input", "source"]) || form.getFieldValue(["counterparty_input", "source"])) return;
    const selected = sources.options.find((item) => (fixedType ? item.value === fixedType : item.is_default) && !item.disabled);
    if (selected) form.setFieldValue(["counterparty_input", "source"], selected.value);
  }, [creating, sourceActive, sources.options, form, fixedType]);

  return <>
    <Form.Item name="counterparty_selected_name" hidden><Input /></Form.Item>
    <Form.Item name="counterparty_search" hidden><Input /></Form.Item>
    <Form.Item name="counterparty_mode" initialValue="existing" hidden><Input /></Form.Item>
    {creating ? <>
      <FieldConfigStatus scope="COUNTERPARTY" ready={fields.ready} error={fields.error} retry={fields.retry} />
      <Form.Item name={["counterparty_input", "display_name"]} label="合作方名称" preserve={false}
        rules={[{ required: true, whitespace: true, message: "请填写合作方名称" }]}>
        <Input maxLength={128} autoFocus allowClear onChange={(event) => editName(event.target.value)} />
      </Form.Item>
      <Form.Item name={["counterparty_input", "type"]} label="合作方分类" preserve={false}
        rules={[{ required: true, message: "请选择合作方分类" }, { validator: (_rule, value) => {
          if (!types.options) return Promise.reject(new Error("合作方分类字典不可用，请重新加载"));
          return !value || types.options.some((item) => item.value === value && !item.disabled)
            ? Promise.resolve() : Promise.reject(new Error("请选择可用的合作方分类"));
        } }]}
        extra={types.error && <ErrorBanner error={types.error} onRetry={types.retry} />}>
        <Select placeholder="请选择类型" loading={types.loading} disabled={types.options === null} options={types.options ?? []} />
      </Form.Item>
      {sourceActive && <Form.Item name={["counterparty_input", "source"]} label="合作方来源" preserve={false}
        rules={resolveRules(config, sourceFieldKey, [{ required: true, message: "请选择合作方来源" }, { validator: (_rule, value) => {
          if (value && !sources.options) return Promise.reject(new Error("合作方来源字典不可用，请重新加载"));
          return !value || sources.options?.some((item) => item.value === value && !item.disabled)
            ? Promise.resolve() : Promise.reject(new Error("请选择可用的合作方来源"));
        } }], conditionValues)}
        extra={sources.error && <ErrorBanner error={sources.error} onRetry={sources.retry} />}>
        <Select placeholder="请选择合作方来源" loading={sources.loading} disabled={sources.options === null} options={sources.options ?? []} />
      </Form.Item>}
      {Object.values(fields.config).filter((field) => field.is_active && field.is_custom)
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((field) => <CustomFormField key={field.id} def={field} nested={{ field: "counterparty_input", extras: "extra_values" }} />)}
    </> : <CfgItem name="counterparty_id" fixedLabel="合作方"
      rules={required ? [{ required: true, message: requiredMessage ?? "请选择合作方" }] : []}
      extra={!open && options.error && <ErrorBanner error={options.error} onRetry={options.retry} />}>
      <Select ref={picker} showSearch allowClear filterOption={false}
        placeholder={cards ? "请选择或搜索合作方" : placeholder}
        placement={mobile ? "topLeft" : undefined} listHeight={mobile ? 160 : undefined}
        loading={options.loading}
        searchValue={searchText} open={open} onOpenChange={setOpen}
        onSearch={(value) => { form.setFieldValue("counterparty_search", value); onInteraction?.(); search(value); }}
        onChange={(value) => { form.setFieldValue("counterparty_search", undefined); onInteraction?.(); select(value); }}
        popupRender={(menu) => <>
          {menu}
          {searchText.trim() && <div onMouseDown={(event) => event.preventDefault()}>
            <PermissionButton permission={permission} type="link" onClick={() => { form.setFieldValue("counterparty_search", undefined); onInteraction?.(); create(); }}>{`新建合作方：${searchText.trim()}`}</PermissionButton>
          </div>}
        </>}
        notFoundContent={options.loading ? <DetailLoading compact message="正在搜索…" /> : options.error
          ? <div onMouseDown={(event) => event.preventDefault()}><ErrorBanner error={options.error} onRetry={options.retry} /></div>
          : "未找到匹配的合作方"}
        options={options.rows.map((row) => ({ value: row.id, label: counterpartyLabel(row), row }))}
      optionRender={cards ? (option) => <H5PartyOption name={option.data.row.display_name}
        number={option.data.row.counterparty_no} contactHint={option.data.row.contact_hint} /> : undefined}
        labelRender={({ value, label }) => label ?? (selected?.id === value ? selected.label : null) ?? (value === selectedId ? selectedLabel : null) ?? `#${value}`}
      />
    </CfgItem>}
  </>;
}
