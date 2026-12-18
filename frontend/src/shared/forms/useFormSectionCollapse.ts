import { useEffect, useRef, useState } from "react";

/** 收起时保留字段注册和草稿，校验或服务端回填错误时打开对应分区。 */
export function useFormSectionCollapse(enabled: boolean, defaultCollapsed = false) {
  const root = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState<boolean>();
  const collapsed = enabled && !(expanded ?? !defaultCollapsed);
  useEffect(() => {
    const node = root.current;
    if (!collapsed || !node) return;
    const revealErrors = () => {
      if (node.querySelector(".ant-form-item-has-error, [aria-invalid=true], [role=alert]")) setExpanded(true);
    };
    revealErrors();
    const observer = new MutationObserver(revealErrors);
    observer.observe(node, { subtree: true, attributes: true, attributeFilter: ["class", "aria-invalid"], childList: true });
    return () => observer.disconnect();
  }, [collapsed]);
  return { root, collapsed, toggle: () => setExpanded(collapsed) };
}
