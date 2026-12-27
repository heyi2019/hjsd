import { createReferenceRecovery } from "@/shared/reload/connectionRecovery";
import { createChangeListeners } from "@/shared/state/changeListeners";
import { optionSetsApi } from "@/shared/api/options.api";
import type { OptionItem, OptionSetList } from "@/shared/api/types/common";
import { subscribeReferenceDataChanged } from "@/shared/state/referenceDataEvents";

export type OptionSetMap = Record<string, OptionItem[]>;

let cache: OptionSetMap | null = null;
let inflight: Promise<OptionSetMap> | null = null;
let generation = 0;
const loadError = { message: "选项词典加载失败，请重新加载" };
let error: typeof loadError | null = null;
const { subscribe, notify } = createChangeListeners();
const labelChanges = createChangeListeners();
let labelSubscribers = 0;
let stopLabels: (() => void) | undefined;


function parseOptionSets(res: OptionSetList): OptionSetMap {
  if (!res || !Array.isArray(res.items)) throw new Error("选项词典数据不完整，请重新加载");
  const map: OptionSetMap = {};
  for (const set of res.items) {
    if (!set || typeof set.code !== "string" || (set.options != null && !Array.isArray(set.options))) {
      throw new Error("选项词典数据不完整，请重新加载");
    }
    const options = set.options ?? [];
    if (options.some((item) => !item || typeof item.value !== "string" || typeof item.label !== "string")) {
      throw new Error("选项词典数据不完整，请重新加载");
    }
    map[set.code] = options;
  }
  return map;
}

/** 加载全部选项词典并缓存；并发请求复用同一 Promise。 */
export function loadOptionSets(): Promise<OptionSetMap> {
  if (cache) return Promise.resolve(cache);
  if (inflight) return inflight;
  const requestGeneration = generation;
  error = null;
  const request = Promise.resolve().then(() => optionSetsApi.list())
    .then((res) => {
      if (requestGeneration !== generation) return loadOptionSets();
      const map = parseOptionSets(res);
      cache = map;
      labelChanges.notify();
      return map;
    })
    .catch((err) => {
      if (requestGeneration !== generation) return loadOptionSets();
      error = loadError;
      labelChanges.notify();
      throw err;
    })
    .finally(() => {
      if (inflight === request) inflight = null;
    });
  inflight = request;
  labelChanges.notify();
  return request;
}

/** 写入后清缓存，并更新已挂载页面的字典。 */
export function clearOptionSetsCache(): void {
  generation += 1;
  cache = null;
  error = null;
  inflight = null;
  labelChanges.notify();
  notify();
}

subscribeReferenceDataChanged("optionSets", clearOptionSetsCache);

export function getOptionSetsCache(): OptionSetMap | null { return cache; }

export function getOptionSetsError() { return error; }

/** 标签和表单共享加载与恢复，各自订阅所需的字典结果。 */
export function subscribeOptionLabels(listener: () => void) {
  const release = labelChanges.subscribe(listener);
  if (++labelSubscribers === 1) {
    const recovery = createReferenceRecovery();
    let active = true;
    let sequence = 0;
    const reload = () => {
      recovery.beginRead();
      const version = ++sequence;
      void loadOptionSets().then(() => {
        if (active && version === sequence) recovery.reset();
      }).catch(error => {
        if (active && version === sequence) recovery.wait(error, reload);
      });
    };
    const unsubscribe = subscribe(reload);
    stopLabels = () => {
      active = false;
      recovery.cancel();
      unsubscribe();
    };
    if (!cache) reload();
  }
  return () => {
    release();
    if (--labelSubscribers === 0) {
      stopLabels?.();
      stopLabels = undefined;
    }
  };
}
