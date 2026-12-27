import { lookupOptionLabel } from "./option-label-index";
/** T20：选项词典的前端缓存与读取工具。
 *
 * 选项词典（D 类筛选器 / 业务字典）被库存、资金等页面的筛选器广泛使用，
 * 一次性拉全量后在内存缓存，组件按 code 取用，避免每个筛选器各自请求。
 */
import { useMemo, useSyncExternalStore } from "react";
import type { OptionItem } from "@/shared/api/types/common";
import { clearOptionSetsCache, getOptionSetsCache, getOptionSetsError, subscribeOptionLabels } from "./optionSetsStore";

export { clearOptionSetsCache, loadOptionSets } from "./optionSetsStore";

const disabled = () => () => {};
const missingCode = { message: "选项词典不存在，请重新加载" };

export function useOptionSetResource(code: string, enabled = true) {
  const subscribe = enabled ? subscribeOptionLabels : disabled;
  const options = useSyncExternalStore(subscribe, () => enabled ? getOptionSetsCache()?.[code] ?? null : null);
  const error = useSyncExternalStore(subscribe, () => {
    if (!enabled) return null;
    const cache = getOptionSetsCache();
    return getOptionSetsError() ?? (cache && !Object.prototype.hasOwnProperty.call(cache, code) ? missingCode : null);
  });
  return { options, loading: enabled && options === null && error === null, error, retry: clearOptionSetsCache };
}

/** 组件用：按 code 取单个选项列表（加载中为 null）。 */
export function useOptionSet(code: string): OptionItem[] | null {
  return useOptionSetResource(code, Boolean(code)).options;
}

const historyOptions = new WeakMap<NonNullable<ReturnType<typeof getOptionSetsCache>>, Map<string, OptionItem[]>>();

/** 历史单据需要展示已删除选项，编辑时这些选项不可重新选择。 */
export function useOptionSetWithHistory(code: string, enabled = true): OptionItem[] | null {
  const map = useSyncExternalStore(enabled ? subscribeOptionLabels : disabled, () => enabled ? getOptionSetsCache() : null);
  return useMemo(() => {
    if (!map) return null;
    let indexed = historyOptions.get(map);
    if (!indexed) {
      indexed = new Map();
      historyOptions.set(map, indexed);
    }
    const cached = indexed.get(code);
    if (cached) return cached;
    const current = map[code] ?? [];
    const prefix = `${code}:`;
    const options = [...current];
    let existing: Set<string> | undefined;
    for (const item of map.OPTION_ITEM_ARCHIVE ?? []) {
      if (!item.value.startsWith(prefix)) continue;
      existing ??= new Set(current.map(option => option.value));
      const value = item.value.slice(prefix.length);
      if (!existing.has(value)) options.push({ ...item, value, disabled: true });
    }
    indexed.set(code, options);
    return options;
  }, [map, code]);
}

export function hasOptionBehavior(options: OptionItem[] | null | undefined, value: unknown, behavior: NonNullable<OptionItem["behavior"]>): boolean {
  return typeof value === "string" && Boolean(options?.some((item) => item.value === value && item.behavior === behavior));
}

export function optionHasBehavior(code: string, value: unknown, behavior: NonNullable<OptionItem["behavior"]>): boolean {
  return hasOptionBehavior(getOptionSetsCache()?.[code], value, behavior);
}

/**
 * 同步查询：从已缓存的词典里取某个值的展示文案。
 * 未加载完成或未命中返回 null，调用方回落原硬编码映射（保证零行为变化）。
 * 用于表格 render 这类非 hook 上下文（`labels.ts` 的展示映射、StatusTag 等）。
 */
function optionLabelSync(code: string, value: string | null | undefined): string | null {
  const cache = getOptionSetsCache();
  if (!value || !cache) return null;
  return lookupOptionLabel(cache[code], value)
    ?? lookupOptionLabel(cache.OPTION_ITEM_ARCHIVE, `${code}:${value}`)
    ?? null;
}

/**
 * 展示映射的统一入口（T25）：优先读选项词典，回落传入的硬编码映射，再回落原值。
 * 让 `labels.ts` 的各 `*_LABEL` 与 StatusTag 全局映射具备配置感知能力。
 */
export function configurableLabel(
  code: string,
  value: string | null | undefined,
  fallbackLabels?: Record<string, string>,
): string {
  if (!value) return "-";
  return optionLabelSync(code, value) ?? fallbackLabels?.[value] ?? value;
}
