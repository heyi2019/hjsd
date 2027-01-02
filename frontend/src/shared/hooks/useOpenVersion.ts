import { useState } from "react";

/** 打开时在子树提交前确定新标识，避免已就绪的人员多选框挂载后又被替换。 */
export function useOpenVersion(open: boolean) {
  const [last, setLast] = useState({ open, version: Number(open) });
  if (last.open === open) return last.version;
  const version = last.version + Number(open);
  setLast({ open, version });
  return version;
}
