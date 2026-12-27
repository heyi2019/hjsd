import { ErrorBanner } from "../../../shared/ui";
import { InventoryLedger } from "./list/InventoryLedger";
import { InventoryModals } from "./modals/InventoryModals";
import type { InventoryController } from "./useInventoryController";
import type { ReactNode } from "react";

export function InventoryView({ list, detail, actions, feedback, createAction }: InventoryController & { createAction?: ReactNode }) {
  return (
    <section className="ui-stack">
      {!list.mobile && <ErrorBanner error={list.error} onRetry={() => void list.load()} />}
      <InventoryLedger list={list} detail={detail} actions={actions} createAction={createAction} />
      {feedback}
      <InventoryModals list={list} detail={detail} actions={actions} />
    </section>
  );
}
