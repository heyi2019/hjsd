import { useId, useLayoutEffect, useRef, useState } from "react";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { useH5EditorFocus } from "@h5/shared/hooks/useH5EditorFocus";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";

/** 手机新增区会替换入口，关闭后让重新挂载的按钮避开固定顶栏。 */
export function useOrganizationCreateTrigger(mobile: boolean, open: boolean, desktopId?: string) {
  const id = useId();
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = mobile && open;
    if (!mobile || !closed) return;
    const button = document.getElementById(id);
    if (!button || button.matches(":disabled") || !button.getClientRects().length) return;
    // 用户和团队表单会隐藏，角色表单会卸载。焦点已移到其他可见控件时不抢回。
    const active = document.activeElement;
    if (active && !active.contains(button) && !active.closest("[hidden]")) return;
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: "center", inline: "nearest" });
  }, [id, mobile, open]);
  return mobile ? id : desktopId;
}

export function useOrganizationCreateEditor(label: string, { loading, creating, unavailable, permission = "user.manage" }: {
  permission?: "team.create" | "user.manage";
  loading: boolean; creating: boolean; unavailable: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { mobile, editorRef, focusEditor } = useH5EditorFocus<HTMLDivElement>();
  const { firstField, triggerId } = useInlineEditorFocus(mobile, open ? "create" : null, loading || creating);
  const createId = useOrganizationCreateTrigger(mobile, open, triggerId("create"));

  return {
    mobile,
    firstField,
    closeEditor: () => setOpen(false),
    createButton: !open && <ListActionButton permission={permission} disabled={loading || unavailable}
      id={createId} onClick={() => { setOpen(true); focusEditor(); }}>新增</ListActionButton>,
    editorProps: {
      hidden: !open,
      ref: editorRef,
      className: "organization-create-editor",
      ...(mobile && { tabIndex: -1, role: "region", "aria-label": label }),
    },
  };
}
