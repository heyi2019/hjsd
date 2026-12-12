import { lazy, Suspense, useState, type ComponentType } from "react";
import { isModuleLoadError, loadPageModule } from "../reload/moduleRecovery";

// 在表单内部隔离下载失败。每次重试重新创建 lazy 实例，避免复用失败的 Promise。
export function lazyForm<P extends { onClose: () => void }>(
  load: () => Promise<ComponentType<P>>,
) {
  return function LazyForm(props: P) {
    const createForm = () => lazy(async () => {
      try {
        const Loaded = await loadPageModule(load);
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
      <Suspense fallback={<div role="status">正在打开表单…<button type="button" onClick={props.onClose}>取消</button></div>}>
        <Form values={props} />
      </Suspense>
    );
  };
}
