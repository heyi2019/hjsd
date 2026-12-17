/** T20：选项词典的前端缓存与读取工具。
 *
 * 选项词典（D 类筛选器 / 业务字典）被库存、资金等页面的筛选器广泛使用，
 * 一次性拉全量后在内存缓存，组件按 code 取用，避免每个筛选器各自请求。
 */
import { createReferenceRecovery } from "../reload/connectionRecovery";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { OptionItem } from "../api/types/common";
import { clearOptionSetsCache, getOptionSetsCache, loadOptionSets, subscribeOptionSets } from "./optionSetsStore";

export { clearOptionSetsCache, loadOptionSets } from "./optionSetsStore";

/** 业务表单可区分加载、失败和空词典；展示组件仍可使用原有回退。 */
function useOptionSets(enabled: boolean) {
  const [map, setMap] = useState(getOptionSetsCache);
  const [loading, setLoading] = useState(enabled && !getOptionSetsCache());
  const [error, setError] = useState<{ message: string } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let sequence = 0;
    const recovery = createReferenceRecovery();
    const reload = () => {
      recovery.beginRead();
      const current = ++sequence;
      setMap(getOptionSetsCache());
      setLoading(!getOptionSetsCache());
      setError(null);
      void loadOptionSets()
        .then((m) => {
          if (active && current === sequence) { recovery.reset(); setMap(m); setLoading(false); }
        })
        .catch((cause) => {
          if (!active || current !== sequence) return;
          recovery.wait(cause, reload);
          setMap(null);
          setLoading(false);
          setError({ message: "选项词典加载失败，请重新加载" });
        });
    };
    const unsubscribe = subscribeOptionSets(reload);
    reload();
    return () => {
      recovery.cancel();
      active = false;
      unsubscribe();
    };
  }, [enabled]);
  const retry = useCallback(() => clearOptionSetsCache(), []);
  // 停用的消费者不会收到缓存失效通知，重新启用时不能返回上一代词典。
  const currentMap = enabled && map === getOptionSetsCache() ? map : null;
  const currentError = enabled && map === getOptionSetsCache() ? error : null;
  return {
    map: currentMap,
    loading: enabled && !currentError && (loading || currentMap === null),
    error: currentError,
    retry,
  };
}

export function useOptionSetResource(code: string, enabled = true) {
  const state = useOptionSets(enabled);
  const missing = enabled && state.map !== null && !Object.prototype.hasOwnProperty.call(state.map, code);
  const error = state.error ?? (missing ? { message: "选项词典不存在，请重新加载" } : null);
  return { options: state.map?.[code] ?? null, loading: state.loading, error, retry: state.retry };
}

/** 组件用：按 code 取单个选项列表（加载中为 null）。 */
export function useOptionSet(code: string): OptionItem[] | null {
  return useOptionSetResource(code, Boolean(code)).options;
}

/** 历史单据需要展示已删除选项，编辑时这些选项不可重新选择。 */
export function useOptionSetWithHistory(code: string, enabled = true): OptionItem[] | null {
  const { map } = useOptionSets(enabled);
  return useMemo(() => {
    if (!map) return null;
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
    return options;
  }, [map, code]);
}

export function hasOptionBehavior(options: OptionItem[] | null | undefined, value: unknown, behavior: NonNullable<OptionItem["behavior"]>): boolean {
  return typeof value === "string" && Boolean(options?.some((item) => item.value === value && item.behavior === behavior));
}

export function optionHasBehavior(code: string, value: unknown, behavior: NonNullable<OptionItem["behavior"]>): boolean {
  return hasOptionBehavior(getOptionSetsCache()?.[code], value, behavior);
}

// 仅索引实际展示的词典。重新加载后数组更换，旧索引随旧数组回收。
const labelIndexes = new WeakMap<OptionItem[], Map<string, string>>();

function lookupLabel(options: OptionItem[] | undefined, value: string) {
  if (!options?.length) return undefined;
  let labels = labelIndexes.get(options);
  if (!labels) {
    labels = new Map();
    for (const item of options) {
      // 与原先的 find 一致，重复编码以首条为准。
      if (!labels.has(item.value)) labels.set(item.value, item.label);
    }
    labelIndexes.set(options, labels);
  }
  return labels.get(value);
}

/**
 * 同步查询：从已缓存的词典里取某个值的展示文案。
 * 未加载完成或未命中返回 null，调用方回落原硬编码映射（保证零行为变化）。
 * 用于表格 render 这类非 hook 上下文（`labels.ts` 的展示映射、StatusTag 等）。
 */
function optionLabelSync(code: string, value: string | null | undefined): string | null {
  const cache = getOptionSetsCache();
  if (!value || !cache) return null;
  return lookupLabel(cache[code], value)
    ?? lookupLabel(cache.OPTION_ITEM_ARCHIVE, `${code}:${value}`)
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
