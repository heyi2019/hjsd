import { HelpHint } from "@/shared/ui/HelpHint";
import { useCallback } from "react";
import { Alert } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { artworkRead, type SkinValue } from "@/shared/api/artwork.api";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { ErrorBanner, PermissionButton } from "@/shared/ui";
import { SkinPriorityEditor } from "@/shared/ui/SkinPriorityEditor";

const normalized = (name: string) => name.normalize("NFKC").replace(/[\s·•-]/g, "").toLowerCase();

export function CatalogSkinPriority({ name, gameId, onPending, back, saved, onDirty }: {
  onDirty: (dirty: boolean) => void; name: string; gameId: number; onPending: (busy: boolean) => void; back: () => void; saved: () => void;
}) {
  const load = useCallback(() => artworkRead<SkinValue[]>(`/skin-values?game_id=${gameId}`), [gameId]);
  const { data, loading, error, reload } = useSettingsResource(load);
  const matches = data?.filter(item => normalized(item.name) === normalized(name)) ?? [];
  const current = matches.find(item => item.name === name) ?? matches[0];
  const mobile = useH5Viewport();
  const heading = `${name} · 品质与展示优先级`;
  const help = <HelpHint label="展示优先级" text={heading}>数值越大越靠前，只调整展示顺序。与本游戏的皮肤价值库共用记录。</HelpHint>;
  return <div className="ui-stack">
    {mobile ? <strong>{help}</strong> : <h2 className="ui-card-heading">{help}</h2>}
    <small>资料价值等级用于分类，展示优先级只影响排序。{current ? "当前优先级 " + current.priority : ""}</small>
    <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
    {matches.length > 1 && <Alert type="warning" message="存在多条同名优先级记录，请先在皮肤价值库核对。" />}
    {data && !error && !loading && matches.length <= 1
      ? <SkinPriorityEditor onDirty={onDirty} fixedName initial={{ ...(current ?? { name, quality: "", priority: 0, source: "", revision: 0 }), game_id: gameId }}
          onPending={onPending} onCancel={back} onSaved={saved} />
      : <PermissionButton permission="artwork.value.manage" onClick={back}>返回皮肤列表</PermissionButton>}
  </div>;
}
