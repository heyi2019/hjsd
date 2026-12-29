import { useState } from "react";
import { SearchField } from "@/shared/ui/filters/SearchInput";
import { HelpHint } from "@/shared/ui/HelpHint";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { Input, Typography } from "antd";
import { NamedTemplatePicker } from "../../shared/forms/NamedTemplatePicker";
import type { OrderImportPreset } from "./useOrderImport";

const labels = ["业务类型", "游戏类型", "游戏账号/产品", "回收价", "提号价", "入库时间", "入库操作人", "售出金额", "代挂利润", "售卖时间", "售卖操作人", "收入", "收入时间", "收入操作人", "支出", "支出时间", "支出操作人", "买号返点", "买号返点时间", "买号返点操作人", "卖号返点", "卖号返点时间", "卖号返点操作人"];

const defaultFields = ["业务类型", "游戏类型"];

function validate(preset: OrderImportPreset) {
  if (!["ledger", "details"].includes(preset.mode) || !["skip", "update", "inventory"].includes(preset.existing)
    || !Array.isArray(preset.sections) || preset.sections.some(key => !["details", "events", "cashflows", "rebates"].includes(key)))
    return "模板范围无效";
  const { aliases, defaults } = preset.mapping;
  if (Object.keys(aliases).some(key => !labels.includes(key)) ||
      Object.keys(defaults).some(key => !defaultFields.includes(key))) return "导入模板含不支持的字段";
  const sources = Object.values(aliases);
  if (new Set(sources).size !== sources.length || sources.some(name => labels.includes(name) || ["业务模式", "订单号", "库存编号", "行类型", "参考示例（只读）"].includes(name)))
    return "映射列名重复或与标准列冲突";
  if ([...sources, ...Object.values(defaults)].some(value => typeof value !== "string" || !value
    || value.trim() !== value || Array.from(value).length > 64 || /^(?:[=+@-]|__)|[\p{C}\p{Zl}\p{Zp}]|[^\S ]/u.test(value)))
    return "列名或默认值无效";
}

export function OrderImportTemplate({ preset, apply, disabled, expanded }: {
  expanded?: boolean;
  preset: OrderImportPreset; apply: (next: OrderImportPreset | null) => void; disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const [editingAlias, setEditingAlias] = useState<string>();
  const term = query.trim().toLowerCase();
  const matches = expanded && term ? labels.filter(label =>
    label === editingAlias || [label, preset.mapping.aliases[label]].some(value => value?.toLowerCase().includes(term))) : labels;
  const field = (key: string, group: "aliases" | "defaults") => (
    <Input disabled={disabled} aria-label={key + (group === "aliases" ? "来源列" : "默认值")}
      placeholder={group === "aliases" ? key : "留空不填充"} maxLength={64} value={preset.mapping[group][key] ?? ""}
      onChange={event => {
        if (group === "aliases" && term) setEditingAlias(key);
        const next = { ...preset.mapping[group] };
        if (event.target.value) next[key] = event.target.value;
        else delete next[key];
        apply({ ...preset, mapping: { ...preset.mapping, [group]: next } });
      }} />
  );
  return <H5Disclosure desktopOpen={expanded} summary="导入模板设置">
    <div className="ui-stack">
      <Typography.Text type="secondary"><HelpHint label="业务模式" text="业务模式">业务模式自动匹配，回收为自营，提号和代挂为分销。</HelpHint>。仅新订单支持映射，默认值只填空白，修改后须重新预检。</Typography.Text>
      <NamedTemplatePicker kind="导入" value={preset} apply={apply} disabled={disabled} validate={validate} />
      {expanded && preset.existing !== "inventory" && <>
        <SearchField aria-label="搜索导入字段" placeholder="搜索系统字段或来源列名" value={query}
          onChange={event => { setEditingAlias(undefined); setQuery(event.target.value); }} />
        <Typography.Text type="secondary" role="status">
          {matches.length ? "显示 " + matches.length + " / " + labels.length + " 项" : "没有匹配字段"} · 已映射 {Object.keys(preset.mapping.aliases).length} 项
        </Typography.Text>
      </>}
      {preset.existing !== "inventory" && matches.length > 0 && <div className="order-import-mapping">
        <strong>系统字段</strong><strong>来源列名</strong><strong>默认值</strong>
        {matches.map(label => <div className="order-import-mapping-row" key={label}>
          <span>{label}</span>{field(label, "aliases")}{defaultFields.includes(label) ? field(label, "defaults") : <span>—</span>}
        </div>)}
      </div>}
    </div>
  </H5Disclosure>;
}
