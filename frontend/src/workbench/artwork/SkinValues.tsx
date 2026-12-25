import { HelpHint } from "@/shared/ui/HelpHint";
import { H5Actions } from "@h5/shared/ui/H5Actions";
import { H5DisclosureGroup } from "@h5/shared/ui/H5Disclosure";
import { ErrorBanner, DataTable, PermissionButton } from "@/shared/ui";
import { useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { Space } from "antd";
import { type SkinValue } from "@/shared/api/artwork.api";
import { SkinPriorityEditor } from "@/shared/ui/SkinPriorityEditor";
import { useSession } from "@/shared/state/session";
import { useArtworkData } from "./useArtworkData";

export function SkinValues() {
  const mobile = useH5Viewport();
  return <H5DisclosureGroup mobile={mobile} className={mobile ? undefined : "desktop-center"}
    items={[{ key: "values", label: mobile ? "皮肤价值库" : <span className="ui-card-heading">皮肤价值库</span>, children: <Values /> }]} />;
}

const blank = { name: "", quality: "", priority: 0, source: "", revision: 0 };

function Values() {
  const { can } = useSession();
  const [refresh, setRefresh] = useState(0);
  const { data, error, refreshing } = useArtworkData<SkinValue[]>("/skin-values", refresh);
  const [row, setRow] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [generation, setGeneration] = useState(0);
  const mobile = useH5Viewport();
  const editor = useRef<HTMLDivElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile, row.name ? encodeURIComponent(row.name) : null, busy || refreshing, editor);
  function reset() {
    setRow(blank);
    setGeneration(n => n + 1);
  }
  const edit = can("artwork.value.manage");
  const adjust = (item: SkinValue) => <PermissionButton permission="artwork.value.manage" id={triggerId(encodeURIComponent(item.name))}
    size={mobile ? undefined : "small"} disabled={busy || (!mobile && refreshing)}
    onClick={() => { setRow(item); setGeneration(n => n + 1); }}>调整</PermissionButton>;
  const form = edit && <SkinPriorityEditor key={generation} initial={row} onPending={setBusy} onCancel={reset}
    onSaved={() => { reset(); setRefresh(n => n + 1); }} />;
  return <div className="ui-stack">
    {mobile && <HelpHint label="展示优先级" text="展示优先级">优先级越大越靠前，只调整展示顺序。</HelpHint>}
    <small>请按英雄·皮肤完整名称填写。</small>
    {error && <ErrorBanner error={{ message: error }} retryPermission="artwork.use" retryDisabled={busy} showIcon={false} onRetry={!mobile ? () => setRefresh(n => n + 1) : undefined} />}
    {mobile ? data?.map(item => <Space wrap key={item.name}>
      <strong>{item.name}</strong>{item.quality} · {item.priority} · {item.source}
      {edit && <H5Actions as="span">{adjust(item)}</H5Actions>}
    </Space>) : !error && <DataTable<SkinValue> rowKey="name" rows={data ?? []} loading={!data || refreshing}
        pagination={false}
      emptyText="暂无皮肤价值记录" columns={[
        { title: "皮肤全名", dataIndex: "name" },
        { title: "品质", dataIndex: "quality" },
        { title: <><HelpHint label="展示优先级" text="展示优先级">优先级越大越靠前，只调整展示顺序。</HelpHint></>, dataIndex: "priority", align: "right" },
        { title: "排序依据", dataIndex: "source" },
        ...(edit ? [{ title: "操作", key: "actions", render: (_: unknown, item: SkinValue) => adjust(item) }] : []),
      ]} />}
    {mobile ? form : edit && <div ref={editor}>{form}</div>}
  </div>;
}
