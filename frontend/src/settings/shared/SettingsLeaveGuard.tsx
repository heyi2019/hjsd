import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";

const exits = [
  ".game-knowledge-tabs > .ant-tabs-nav [role=tab]:not([aria-selected=true])",
  ".ai-settings-tabs > .ant-tabs-nav [role=tab]:not([aria-selected=true])",
  ".ai-training-sections > .ant-tabs-nav [role=tab]:not([aria-selected=true])",
  ".settings-tabs > .ant-tabs-nav [role=tab]:not([aria-selected=true])",
  ".organization-settings .ant-tabs-nav [role=tab]:not([aria-selected=true])",
  ".ant-tabs-dropdown-menu-item:not(.ant-tabs-dropdown-menu-item-selected)",
  "[data-nav-key]:not(.nav-item--active)",
  ".h5-drilldown-page__back",
  ".topbar-action--logout",
  "a[href^='#/']:not([target=_blank])",
].join(",");

export function SettingsLeaveGuard({ dirty, discard, description }: { description: string; dirty: boolean; discard: () => void }) {
  const [leave, setLeave] = useState<() => void>();
  useEffect(() => {
    if (!dirty) {
      setLeave(undefined);
      return;
    }
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    // Tabs 的 Enter 和空格会直接切换页签，不经过原生 click。
    const activate = (event: MouseEvent | KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const target = event.target instanceof Element && event.target.closest<HTMLElement>(exits);
      if (!target) return;
      if (event instanceof KeyboardEvent) {
        if (!target.matches('[role="tab"]:not([aria-disabled="true"])') ||
          (event.code !== "Enter" && event.code !== "Space")) return;
      } else if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      setLeave(() => () => target.click());
    };
    // HashRouter 的同文档返回不触发 beforeunload。先回到编辑项，确认后再执行原来的历史跳转。
    const current = history.state?.idx;
    const url = location.href;
    const pop = (event: PopStateEvent) => {
      if (location.href === url) return;
      const delta = event.state?.idx - current;
      if (!Number.isInteger(delta) || !delta) return;
      event.stopImmediatePropagation();
      history.go(-delta);
      setLeave(() => () => history.go(delta));
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("popstate", pop, true);
    document.addEventListener("click", activate, true);
    document.addEventListener("keydown", activate, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("popstate", pop, true);
      document.removeEventListener("click", activate, true);
      document.removeEventListener("keydown", activate, true);
    };
  }, [dirty]);

  return <ConfirmDialog open={dirty && !!leave} title="放弃未保存的修改？"
    description={description}
    danger okText="放弃并离开" cancelText="继续编辑" onCancel={() => setLeave(undefined)}
    onConfirm={async () => {
      discard();
      setLeave(undefined);
      // 等草稿清空、监听器解除后，再交还原导航控件。
      requestAnimationFrame(() => leave?.());
    }} />;
}
