import { lazy, Suspense, useState, type ReactNode, type ComponentType } from "react";
import { isModuleLoadError, loadPageModule, sharedLoader } from "../reload/moduleRecovery";

// 在表单内部隔离下载失败。每次重试重新创建 lazy 实例，避免复用失败的 Promise。
export function lazyForm<P extends { onClose: () => void }>(
  load: () => Promise<ComponentType<P>>,
  opening?: (props: P) => ReactNode,
) {
  // 只缓存组件定义；每次打开仍创建独立的表单、草稿和请求会话。
  let loaded: ComponentType<P> | undefined;
  const shared = sharedLoader(async () => (loaded = await load()));
  function LazyForm(props: P) {
    const [Immediate] = useState(() => loaded);
    if (Immediate) return <Immediate {...props} />;
    return <Pending {...props} />;
  }
  function Pending(props: P) {
    const createForm = () => lazy(async () => {
      try {
        const Loaded = await loadPageModule(shared);
        return { default: ({ values }: { values: P }) => <Loaded {...values} /> };
      } catch (error) {
        if (!(error instanceof Error) || !isModuleLoadError(error)) throw error;
        return { default: LoadFailure };
      }
    });
    const [Form, setForm] = useState(createForm);
    function LoadFailure({ values: { onClose } }: { values: P }) {
      return (
        <div role="alert">
          表单加载失败，请重试。若版本已更新，请保存其他页面的内容后刷新。
          <button type="button" onClick={() => setForm(createForm)}>重试加载</button>
          <button type="button" onClick={onClose}>取消</button>
        </div>
      );
    }
    return (
      <Suspense fallback={opening?.(props) ?? <div role="status">正在打开表单…<button type="button" onClick={props.onClose}>取消</button></div>}>
        <Form values={props} />
      </Suspense>
    );
  }
  return Object.assign(LazyForm, { preload: () => shared().then(() => undefined, () => undefined) });
}
