import { useLayoutEffect, useRef, useState } from "react";

const editorSelector = "[data-inline-editing], .order-detail--editing, .list-view-editor, .business-registration-form";
const fieldSelector = "input:not([type=hidden]):not([readonly]), textarea:not([readonly]), select, [contenteditable=true], .ant-select:not(.ant-select-disabled), [role=switch]";
const filterSelector = ".ui-desktop-toolbar, .ui-filter-search, [role=search], .ant-pagination, .ant-table-filter-dropdown, .ant-input-search, [type=search]:not([role=combobox])";

function visible(node: Element) {
  if (node.closest("[hidden], [inert], [aria-hidden=true], .ant-tabs-tabpane-hidden, .ant-drawer-content-wrapper-hidden")) return false;
  if (node.checkVisibility) return node.checkVisibility({ visibilityProperty: true });
  for (let parent: Element | null = node; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

function hasEditingForm() {
  if (Array.from(document.querySelectorAll(editorSelector)).some(visible)) return true;
  for (const root of document.querySelectorAll(".ant-modal-body, .ant-drawer-body, [role=dialog] form")) {
    if (root.closest(".release-prompt") || !visible(root)) continue;
    if (Array.from(root.querySelectorAll(fieldSelector)).some(node =>
      !node.matches(":disabled") && !node.closest(filterSelector) && visible(node))) return true;
  }
  return false;
}

type FormField = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function isPageField(target: EventTarget | null): target is FormField {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) {
    return false;
  }
  return !!target.form && !target.closest(filterSelector) && !target.closest(editorSelector)
    && !target.closest(".ant-modal-body, .ant-drawer-body") && !target.matches("[role=combobox]");
}

/** 常驻表单按实际输入保护，弱引用避免保留已卸载的字段。仅在等待提醒时观察编辑区。 */
export function useReleaseFormGuard(waiting: boolean) {
  const [editing, setEditing] = useState<boolean | null>(null);
  const touched = useRef(new WeakSet<FormField>()).current;
  useLayoutEffect(() => {
    const sync = () => {
      if (!waiting) return;
      const hasDraft = Array.from(document.querySelectorAll<FormField>("form input, form textarea, form select"))
        .some(input => touched.has(input) && visible(input));
      setEditing(hasDraft || hasEditingForm());
    };
    const change = ({ target }: Event) => {
      if (!isPageField(target)) return;
      if (target.value) touched.add(target);
      else touched.delete(target);
      sync();
    };
    const reset = (event: Event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      queueMicrotask(() => {
        if (event.defaultPrevented) return;
        form.querySelectorAll<FormField>("input, textarea, select").forEach(input => touched.delete(input));
        sync();
      });
    };

    const observer = waiting ? new MutationObserver(sync) : null;
    if (observer) {
      sync();
      observer.observe(document.body, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ["hidden", "class", "style", "aria-hidden", "data-inline-editing", "disabled"],
      });
    } else setEditing(null);

    document.addEventListener("input", change, true);
    document.addEventListener("change", change, true);
    document.addEventListener("reset", reset, true);
    return () => {
      observer?.disconnect();
      document.removeEventListener("input", change, true);
      document.removeEventListener("change", change, true);
      document.removeEventListener("reset", reset, true);
    };
  }, [touched, waiting]);
  return editing;
}
