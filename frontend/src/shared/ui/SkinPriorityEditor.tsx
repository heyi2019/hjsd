import { useState } from "react";
import { Alert, Input, InputNumber, Space } from "antd";
import { saveSkin, type SkinValue } from "../api/artwork.api";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { useRequestSession } from "../hooks/useLatestRequest";
import { PermissionButton } from "./PermissionButton";

type Props = {
  initial: SkinValue;
  fixedName?: boolean;
  onPending: (busy: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
};

export function SkinPriorityEditor({ initial, fixedName, onPending, onSaved, onCancel }: Props) {
  const [row, setRow] = useState(initial);
  const session = useRequestSession(initial.name);
  const action = useAsyncAction();
  return <fieldset className="ui-stack" disabled={action.pending}>
    <Input aria-label="皮肤全名" placeholder="英雄·皮肤" disabled={fixedName || !!row.revision}
      value={row.name} onChange={e => setRow({ ...row, name: e.target.value })} />
    <Input aria-label="品质" placeholder="品质" value={row.quality} onChange={e => setRow({ ...row, quality: e.target.value })} />
    <InputNumber aria-label="展示优先级" min={0} max={999} disabled={action.pending} value={row.priority}
      onChange={value => setRow({ ...row, priority: value ?? 0 })} />
    <Input aria-label="排序依据" placeholder="排序依据" value={row.source} onChange={e => setRow({ ...row, source: e.target.value })} />
    {action.error && <Alert type="error" message={action.error.message} />}
    <Space>
      <PermissionButton permission="artwork.value.manage" loading={action.pending} onClick={() => void action.run(async () => {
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
