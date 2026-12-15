import { useState } from "react";
import { useH5EditorFocus } from "@h5/settings/config_center/useH5EditorFocus";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { PermissionButton } from "@/shared/ui";

export function useOrganizationCreateEditor(label: string, { loading, creating, unavailable }: {
  loading: boolean; creating: boolean; unavailable: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { mobile, editorRef, focusEditor } = useH5EditorFocus<HTMLDivElement>();
  const { firstField, triggerId } = useInlineEditorFocus(mobile, open ? "create" : null, loading || creating);

  return {
    mobile,
    firstField,
    closeEditor: () => setOpen(false),
    createButton: !open && <PermissionButton permission="user.manage" type="primary" disabled={loading || unavailable}
      id={triggerId("create")} onClick={() => { setOpen(true); focusEditor(); }}>新增</PermissionButton>,
    editorProps: {
      hidden: !open,
      ref: editorRef,
      className: "organization-create-editor",
      ...(mobile && { tabIndex: -1, role: "region", "aria-label": label }),
    },
  };
}
