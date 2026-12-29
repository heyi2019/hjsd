import { useLayoutEffect, useState } from "react";
import { Alert, Input, InputNumber, Space } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { saveSkin, type SkinValue } from "../api/artwork.api";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { useRequestSession } from "../hooks/useLatestRequest";
import { PermissionButton } from "./PermissionButton";
import { FormField } from "./AdaptiveFormGrid/FormField";
import "./GameRecordEditor.css";

type Props = {
  initial: SkinValue;
  fixedName?: boolean;
  onDirty?: (changed: boolean) => void;
  onPending: (busy: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
};

export function SkinPriorityEditor({ initial, fixedName, onDirty, onPending, onSaved, onCancel }: Props) {
  const [row, setRow] = useState(initial);
  const dirty = row.name !== initial.name || row.priority !== initial.priority ||
    row.source !== initial.source || row.quality !== initial.quality;
  useLayoutEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);
  const session = useRequestSession(initial.name);
  const action = useAsyncAction();
  const mobile = useH5Viewport();
  const name = <Input aria-label="皮肤全名" placeholder="英雄·皮肤" disabled={fixedName || !!row.revision}
    value={row.name} onChange={e => setRow({ ...row, name: e.target.value })} />;
  const quality = <Input aria-label="品质" placeholder="品质" value={row.quality} onChange={e => setRow({ ...row, quality: e.target.value })} />;
  const priority = <InputNumber aria-label="展示优先级" min={0} max={999} disabled={action.pending} value={row.priority}
    onChange={value => setRow({ ...row, priority: value ?? 0 })} />;
  const source = <Input aria-label="排序依据" placeholder="排序依据" value={row.source} onChange={e => setRow({ ...row, source: e.target.value })} />;
  return <fieldset className={mobile ? "ui-stack" : "game-record-editor"} disabled={action.pending}>
    {mobile ? <>{name}{quality}{priority}{source}</> : <div className="form-cols-2">
      <FormField label="皮肤全名">{name}</FormField>
      <FormField label="品质">{quality}</FormField>
      <FormField label="展示优先级">{priority}</FormField>
      <FormField label="排序依据">{source}</FormField>
    </div>}
    {action.error && <Alert type="error" message={action.error.message} />}
    <Space className={mobile ? undefined : "game-record-editor__buttons"}>
      <PermissionButton permission="artwork.value.manage" type={mobile ? "default" : "primary"} loading={action.pending} onClick={() => void action.run(async () => {
        const token = session.start();
        onPending(true);
        try {
          await saveSkin(row);
          if (session.isCurrent(token)) onSaved();
        } finally {
          if (session.isCurrent(token)) onPending(false);
        }
      })}>保存优先级</PermissionButton>
      <PermissionButton permission="artwork.value.manage" disabled={action.pending} onClick={onCancel}>
        {fixedName ? "取消" : "清空"}
      </PermissionButton>
    </Space>
  </fieldset>;
}
