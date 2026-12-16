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
    const existing = new Set(current.map((item) => item.value));
    const prefix = `${code}:`;
    const old = (map.OPTION_ITEM_ARCHIVE ?? [])
      .filter((item) => item.value.startsWith(prefix) && !existing.has(item.value.slice(prefix.length)))
      .map((item) => ({ ...item, value: item.value.slice(prefix.length), disabled: true }));
    return [...current, ...old];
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
  const found = (cache[code] ?? []).find((item) => item.value === value)
    ?? (cache.OPTION_ITEM_ARCHIVE ?? []).find((item) => item.value === `${code}:${value}`);
  return found?.label ?? null;
}

/**
 * 组件用：按 code + value 取展示文案，未命中回落 fallback，再回落原值。
 * 词典加载完成后会触发重渲染，因此设置页改 label 后表格展示同步变化。
 */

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
