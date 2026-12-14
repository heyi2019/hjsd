import { useCallback } from "react";
import { Alert } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { artworkRead, type SkinValue } from "@/shared/api/artwork.api";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { ErrorBanner, PermissionButton } from "@/shared/ui";
import { SkinPriorityEditor } from "@/shared/ui/SkinPriorityEditor";

const normalized = (name: string) => name.normalize("NFKC").replace(/[\s·•-]/g, "").toLowerCase();

export function CatalogSkinPriority({ name, gameId, onPending, back, saved }: {
  name: string; gameId: number; onPending: (busy: boolean) => void; back: () => void; saved: () => void;
}) {
  const load = useCallback(() => artworkRead<SkinValue[]>(`/skin-values?game_id=${gameId}`), [gameId]);
  const { data, loading, error, reload } = useSettingsResource(load);
  const matches = data?.filter(item => normalized(item.name) === normalized(name)) ?? [];
  const current = matches.find(item => item.name === name) ?? matches[0];
  const mobile = useH5Viewport();
  const heading = `${name} · 品质与展示优先级`;
  return <div className="ui-stack">
    {mobile ? <strong>{heading}</strong> : <h2 className="ui-card-heading">{heading}</h2>}
    <small>数值越大越靠前。与本游戏的皮肤价值库共用记录。</small>
    <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
    {matches.length > 1 && <Alert type="warning" message="存在多条同名优先级记录，请先在皮肤价值库核对。" />}
    {data && !error && !loading && matches.length <= 1
      ? <SkinPriorityEditor fixedName initial={{ ...(current ?? { name, quality: "", priority: 0, source: "", revision: 0 }), game_id: gameId }}
          onPending={onPending} onCancel={back} onSaved={saved} />
      : <PermissionButton permission="artwork.value.manage" onClick={back}>返回皮肤列表</PermissionButton>}
  </div>;
}
