import { ErrorBanner } from "../../../shared/ui";
import { InventoryLedger } from "./InventoryLedger";
import { InventoryModals } from "./InventoryModals";
import type { InventoryController } from "./useInventoryController";
import type { ComponentProps, ReactNode } from "react";

type InventoryViewController =
  & ComponentProps<typeof InventoryLedger>["controller"]
  & ComponentProps<typeof InventoryModals>["controller"]
  & Pick<InventoryController, "error" | "load">;

export function InventoryView({ controller, createAction }: { controller: InventoryViewController; createAction?: ReactNode }) {
  return (
    <section className="ui-stack">
      <ErrorBanner error={controller.error} onRetry={() => void controller.load()} />
      <InventoryLedger controller={controller} createAction={createAction} />
      <InventoryModals controller={controller} />
    </section>
  );
}
