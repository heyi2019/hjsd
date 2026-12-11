export function partyDetailPath(type: "customer" | "counterparty", id: number, mobile: boolean): string {
  if (mobile) return `/customers/${type === "customer" ? "profiles" : "counterparties"}/${id}`;
  return `/customers?${type}_id=${id}`;
}
