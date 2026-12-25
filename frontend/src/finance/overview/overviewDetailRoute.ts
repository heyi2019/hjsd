import type { OverviewDetail } from "../cashflow/useCashflowResources";

function validDay(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(value);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

export function readCashflowDetail(query: URLSearchParams): OverviewDetail | undefined {
  const asOf = query.get("as_of");
  if (query.get("tab") !== "cashflows" || !validDay(asOf)) return;
  if (query.get("detail") === "account") {
    const pool = Number(query.get("pool_id"));
    if (Number.isSafeInteger(pool) && pool > 0) return { kind: "account", pool, asOf };
  }
  const kind = query.get("detail");
  if (kind === "inflow" || kind === "outflow") {
    const start = query.get("from");
    if (validDay(start) && start <= asOf) return { kind, start, asOf };
  }
}

export function writeCashflowDetail(query: URLSearchParams, detail?: OverviewDetail) {
  for (const key of ["detail", "as_of", "from", "pool_id"]) query.delete(key);
  if (!detail || detail.kind === "pending" || detail.kind === "deposits") return;
  query.set("detail", detail.kind);
  query.set("as_of", detail.asOf);
  if (detail.kind === "account") query.set("pool_id", String(detail.pool));
  else query.set("from", detail.start);
}
