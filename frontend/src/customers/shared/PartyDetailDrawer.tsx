import { Drawer, Spin, type DrawerProps } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { NormalizedError } from "@/shared/api/client";
import { useOverlayFocusReturn } from "@/shared/hooks/useOverlayFocusReturn";
import { ErrorBanner } from "@/shared/ui";

type Props = Pick<DrawerProps, "title" | "open" | "onClose" | "width" | "extra" | "children"> & {
  loadingLabel: string;
  loading: boolean;
  error: NormalizedError | null;
  onRetry: () => void;
};

export function PartyDetailDrawer({ loadingLabel, loading, error, onRetry, children, ...props }: Props) {
  const mobile = useH5Viewport();
  useOverlayFocusReturn(Boolean(props.open && !mobile));
  return <Drawer {...props} rootClassName={mobile ? undefined : "customer-detail-drawer"} destroyOnHidden>
    {error ? <ErrorBanner error={error} onRetry={onRetry} retrying={loading} />
      : loading ? <div role="status" aria-label={loadingLabel}><Spin /></div> : children}
  </Drawer>;
}
