import { FeatureModal } from "./modals/FeatureModal";
import { ModalLoading } from "./modals/ModalLoading";
import { LocalActionButton } from "./LocalActionButton";
import { lazy, useState, type ComponentType } from "react";
import { isModuleLoadError, loadPageModule, sharedLoader } from "../reload/moduleRecovery";

// 在表单内部隔离下载失败。每次重试重新创建 lazy 实例，避免复用失败的 Promise。
export function lazyForm<P extends { onClose: () => void }>(
  load: () => Promise<ComponentType<P>>,
  title = "表单",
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
        <FeatureModal presentation="notice" open title={title + "加载失败"} onCancel={onClose} footer={<>
          <LocalActionButton onDismiss={onClose}>取消</LocalActionButton>
          <LocalActionButton type="primary" onRetry={() => setForm(createForm)}>重试加载</LocalActionButton>
        </>}>
          <div role="alert">请重试。若版本已更新，请保存其他页面的内容后刷新。</div>
        </FeatureModal>
      );
    }
    return (
      <ModalLoading title={title} onCancel={props.onClose}>
        <Form values={props} />
      </ModalLoading>
    );
  }
  return Object.assign(LazyForm, { preload: () => shared().then(() => undefined, () => undefined) });
}
