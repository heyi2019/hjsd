import type { OverviewDetail } from "../cashflow/useCashflowResources";

function validDay(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(value);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

export function readCashflowDetail(query: URLSearchParams): OverviewDetail | undefined {
  const asOf = query.get("as_of");
  if (!validDay(asOf)) return;
  const tab = query.get("tab");
  const pool = Number(query.get("pool_id"));
  if (tab === "deposits" && query.get("detail") === "deposits") {
    return { kind: "deposits", pool: Number.isSafeInteger(pool) && pool > 0 ? pool : undefined, asOf };
  }
  if (tab === "reconciliations" && query.get("detail") === "pending") return { kind: "pending", asOf };
  if (tab !== "cashflows") return;
  if (query.get("detail") === "account") {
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
  if (!detail) return;
  query.set("detail", detail.kind);
  query.set("as_of", detail.asOf);
  if ("pool" in detail && detail.pool) query.set("pool_id", String(detail.pool));
  if ("start" in detail) query.set("from", detail.start);
}
