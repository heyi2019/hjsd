import { PermissionButton } from "@/shared/ui";
import { useState } from "react";
import { Alert, Collapse, Space } from "antd";
import { type SkinValue } from "@/shared/api/artwork.api";
import { SkinPriorityEditor } from "@/shared/ui/SkinPriorityEditor";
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
  const [busy, setBusy] = useState(false);
  const [generation, setGeneration] = useState(0);
  function reset() {
    setRow(blank);
    setGeneration(n => n + 1);
  }
  const edit = can("artwork.value.manage");
  return <div className="ui-stack">
    <small>优先级越大越靠前，只调整展示顺序。请按英雄·皮肤完整名称填写。</small>
    {error && <Alert type="error" message={error} />}
    {data?.map(item => <Space wrap key={item.name}>
      <strong>{item.name}</strong>{item.quality} · {item.priority} · {item.source}
      {edit && <PermissionButton permission="artwork.value.manage" disabled={busy} onClick={() => { setRow(item); setGeneration(n => n + 1); }}>调整</PermissionButton>}
    </Space>)}
    {edit && <SkinPriorityEditor key={generation} initial={row} onPending={setBusy} onCancel={reset}
      onSaved={() => { reset(); setRefresh(n => n + 1); }} />}
  </div>;
}
