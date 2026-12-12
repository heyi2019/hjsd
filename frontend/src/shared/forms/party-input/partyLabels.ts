import type { CustomerOption, CounterpartyOption } from "../../api/customers.api";

export const customerLabel = (row: CustomerOption) => `${row.customer_no} · ${row.display_name}`;
export const counterpartyLabel = (row: CounterpartyOption) => `${row.counterparty_no} · ${row.display_name}`;
