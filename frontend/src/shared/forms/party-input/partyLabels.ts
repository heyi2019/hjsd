import type { CustomerOption } from "../../api/customers.api";
import type { CounterpartyOption } from "../../api/counterparties.api";

export const customerLabel = (row: CustomerOption) => `${row.customer_no} · ${row.display_name}`;
export const counterpartyLabel = (row: CounterpartyOption) => `${row.counterparty_no} · ${row.display_name}`;
