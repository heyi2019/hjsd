import { PermissionButton } from "@/shared/ui";
import { useState } from "react";
import { Alert, Collapse, Input, InputNumber, Space } from "antd";
import { saveSkin, type SkinValue } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useSession } from "@/shared/state/session";
import { useArtworkData } from "./useArtworkData";

export function SkinValues() {
  return <Collapse items={[{ key: "values", label: "皮肤价值库", children: <Values /> }]} />;
}

const blank = { name: "", quality: "", priority: 0, source: "", revision: 0 };

function Values() {
  const { can } = useSession();
  const [refresh, setRefresh] = useState(0);
  const { data, error } = useArtworkData<SkinValue[]>("/skin-values", refresh);
  const [row, setRow] = useState(blank);
  const session = useRequestSession(row.name);
  const action = useAsyncAction();
  const edit = can("artwork.value.manage");
  return <div className="ui-stack">
    <small>优先级越大越靠前，只调整展示顺序。请按英雄·皮肤完整名称填写。</small>
    {error && <Alert type="error" message={error} />}
    {data?.map(item => <Space wrap key={item.name}>
      <strong>{item.name}</strong>{item.quality} · {item.priority} · {item.source}
      {edit && <PermissionButton permission="artwork.value.manage" disabled={action.pending} onClick={() => setRow(item)}>调整</PermissionButton>}
    </Space>)}
    {edit && <fieldset className="ui-stack" disabled={action.pending}>
      <Input placeholder="英雄·皮肤" disabled={!!row.revision} value={row.name} onChange={e => setRow({ ...row, name: e.target.value })} />
      <Input placeholder="品质" value={row.quality} onChange={e => setRow({ ...row, quality: e.target.value })} />
      <InputNumber aria-label="展示优先级" min={0} max={999} value={row.priority} onChange={value => setRow({ ...row, priority: value ?? 0 })} />
      <Input placeholder="排序依据" value={row.source} onChange={e => setRow({ ...row, source: e.target.value })} />
      {action.error && <Alert type="error" message={action.error.message} />}
      <Space><PermissionButton permission="artwork.value.manage" loading={action.pending} onClick={() => void action.run(async () => {
        const token = session.start();
        await saveSkin(row);
        if (!session.isCurrent(token)) return;
        setRow(blank);
        setRefresh(n => n + 1);
      })}>保存优先级</PermissionButton><PermissionButton permission="artwork.value.manage" onClick={() => setRow(blank)}>清空</PermissionButton></Space>
    </fieldset>}
  </div>;
}
