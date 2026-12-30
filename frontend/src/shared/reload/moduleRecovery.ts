import { waitForConnection } from "./connectionRecovery";
import { createElement, lazy, useState, type ComponentProps, type ComponentType } from "react";
import { isSafariScriptMimeError } from "../lib/safariCompatibility";
import { moduleRetryDelay } from "./recoveryPolicy";

/**
 * 模块加载类失败：动态 import 的 chunk 请求失败 / 被中断。
 * `React.lazy` 会把首次失败缓存为终态（status=rejected），进程内不会自行重试，
 * 所以这类错误**无法靠重置 state 恢复**；生产环境发版后旧标签页请求已下线的
 * chunk 也会落到同一分支。Safari 对脚本收到 HTML 的报错使用 JavaScript MIME 文案。
 * 判定只认模块相关字样，避免把普通 `Failed to fetch`
 *（接口 500/断网）误当成模块失败而整页重载。
 */
const MODULE_LOAD_ERROR =
  /dynamically imported module|loading dynamically imported module|Importing a module script failed|Loading chunk|ChunkLoadError/i;

export function isModuleLoadError(error: Error | null | undefined): boolean {
  if (!error) return false;
  const description = `${error.name}: ${error.message}`;
  return MODULE_LOAD_ERROR.test(description) || isSafariScriptMimeError(description);
}

// 在 React.lazy 缓存最终失败前重试一次。渲染异常、接口错误不重跑。
export async function loadPageModule<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (!(error instanceof Error) || !isModuleLoadError(error)) throw error;
    await waitForConnection(moduleRetryDelay);
    return load();
  }
}

export const lazyPage: typeof lazy = (load) => lazy(() => loadPageModule(load));

// 预取与 React.lazy 共用同一份模块 Promise。失败时清空，允许恢复逻辑重试。
export function sharedLoader<T>(load: () => Promise<T>) {
  let task: Promise<T> | undefined;
  let resolved: T | undefined;
  const get = () => task ??= load().then(value => {
    resolved = value;
    return value;
  }, error => {
    task = undefined;
    throw error;
  });
  return Object.assign(get, { peek: () => resolved });
}

// 首次挂载直接使用已经预热的模块，避免 React.lazy 再清空一帧。
// 冷启动沿用原重试逻辑，挂载后保持组件类型，防止切换时重建表单。
export function preparedPage<T extends ComponentType<any>>(load: ReturnType<typeof sharedLoader<{ default: T }>>) {
  const Lazy = lazyPage(load);
  return function PreparedPage(props: ComponentProps<T>) {
    const [Page] = useState<ComponentType<any>>(() => load.peek?.()?.default ?? Lazy);
    return createElement(Page, props);
  };
}

/** 页签预热失败时留给正常渲染重试，不在悬停时触发页面恢复。 */
export function preloadablePage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  const shared = sharedLoader(load);
  return Object.assign(preparedPage(shared), {
    preload: () => shared().then(() => undefined, () => undefined),
  });
}
