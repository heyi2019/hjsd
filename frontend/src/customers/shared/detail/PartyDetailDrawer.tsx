import { DetailLoading } from "@/shared/ui/PageLoading";
import { BarChartOutlined, ContactsOutlined, EditOutlined } from "@ant-design/icons";
import { Drawer, type DrawerProps } from "antd";
import type { ComponentProps, ReactNode } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { NormalizedError } from "@/shared/api/client";
import type { Counterparty, Customer } from "@/shared/api/types/customers";
import { useOverlayFocusReturn } from "@/shared/hooks/useOverlayFocusReturn";
import { money } from "@/shared/lib/format";
import { ErrorBanner, PermissionButton, StatRow, StatusTag } from "@/shared/ui";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import "./PartyDetailDrawer.css";

type Party = Customer | Counterparty;

function PartyIdentity({ party }: { party: Party }) {
  const customer = "customer_no" in party;
  const label = customer ? "客户" : "合作方";
  const number = customer ? party.customer_no : party.counterparty_no;
  const initial = Array.from(party.display_name || label)[0];
  return <OverlayTitle icon={<span className="customer-detail__avatar">{initial}</span>}>
    <div className="customer-detail__identity">
      <div className="customer-detail__name">
        <strong role="heading" aria-level={2} title={party.display_name}>{party.display_name}</strong>
        <StatusTag status={party.status} optionSet={customer ? "CUSTOMER_STATUS" : "COUNTERPARTY_STATUS"} />
      </div>
      <div className="customer-detail__identifier">
        <span>{label}档案 · {number}</span>
        <CopyableValue inline buttonOnly label={`${label}编号`} value={number} />
      </div>
    </div>
  </OverlayTitle>;
}

export function DesktopPartyDetails({ metrics, basic, secondary }: {
  metrics?: ComponentProps<typeof StatRow>["items"];
  basic: ReactNode;
  secondary: ReactNode;
}) {
  const longAmount = metrics?.some(item => item.kind === "money" && money(item.amount).length > 12);
  return <>
    {metrics && <>
      <h3 className="customer-detail__section-title"><BarChartOutlined aria-hidden />经营概览</h3>
      <StatRow className={longAmount ? "customer-detail__wide-amounts" : undefined} items={metrics} />
    </>}
    <div className="customer-detail__facts">
      <section>
        <h3 className="customer-detail__section-title"><ContactsOutlined aria-hidden />基本信息</h3>
        {basic}
      </section>
      <section>{secondary}</section>
    </div>
  </>;
}

type Props<T extends Party> = Pick<DrawerProps, "title" | "open" | "onClose" | "extra" | "children"> & {
  mobileWidth: string;
  readOnly?: boolean;
  party: T | null | undefined;
  onEdit: (target: T) => void;
  loadingLabel: string;
  loading: boolean;
  error: NormalizedError | null;
  onRetry: () => void;
};

export function PartyDetailDrawer<T extends Party>({ party, title, mobileWidth, readOnly = false, extra, onEdit, loadingLabel, loading, error, onRetry, children, ...props }: Props<T>) {
  const mobile = useH5Viewport();
  const restoreFocus = useOverlayFocusReturn(Boolean(props.open && !mobile));
  return <Drawer {...props} afterOpenChange={(open) => { if (!open && !mobile) restoreFocus(); }}
    title={!mobile && party ? <PartyIdentity party={party} /> : title}
    width={mobile ? mobileWidth : "min(860px, 100%)"}
    closable={mobile ? true : { placement: "end" }}
    rootClassName={mobile ? undefined : "customer-detail-drawer customer-detail-design"}
    destroyOnHidden
    extra={<>
      {!mobile && extra}
      {!readOnly && party?.status === "ACTIVE" && (
        <PermissionButton
          permission={"customer_no" in party ? "customer.update" : "counterparty.update"}
          type={mobile ? "default" : "primary"}
          size={mobile ? "small" : "middle"}
          icon={!mobile && <EditOutlined aria-hidden />}
          onClick={() => onEdit(party)}
        >
          编辑
        </PermissionButton>
      )}
    </>}
  >
    {error ? <ErrorBanner error={error} onRetry={onRetry} retrying={loading} />
      : loading ? <DetailLoading message={loadingLabel} /> : children}
  </Drawer>;
}
