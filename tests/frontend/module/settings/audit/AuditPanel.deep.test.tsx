import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { AuditPanel } from "@/settings/audit/AuditPanel";
import { auditApi } from "@/shared/api/reports.api";
import type { AuditLogRow } from "@/shared/api/types/ops";
import { listResponse } from "@fixtures/shared/api/api-responses";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/orders-api/orders");
vi.mock("@/shared/api/orders-api/order-types");
vi.mock("@/shared/api/orders-api/order-form-fields");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/profitAllocation.api");
vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/rebates.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");;

const rows: AuditLogRow[] = [
  { id: 1, occurred_at: "2026-10-01", actor: "admin", actor_display_name: "审计经办人", action: "ORDER_CREATE", entity_type: "order", entity_id: "10", reason: null },
];

let ui: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.clearAllMocks();
  vi.mocked(auditApi.list).mockResolvedValue(listResponse(rows));
  vi.mocked(auditApi.actions).mockResolvedValue(["ORDER_CREATE"]);
  vi.mocked(auditApi.entityTypes).mockResolvedValue([]);
  vi.mocked(auditApi.actors).mockResolvedValue([]);
  vi.mocked(auditApi.entityIds).mockResolvedValue([]);
});

async function pickSelect(selector: string, optionLabel: string) {
  await ui.click(document.querySelector(`${selector} .ant-select-selector`) as HTMLElement);
  await ui.click(await screen.findByText(optionLabel, { selector: ".ant-select-item-option-content" }));
}

function lastListArgs(): Record<string, unknown> {
  const calls = vi.mocked(auditApi.list).mock.calls;
  return calls[calls.length - 1][0] as Record<string, unknown>;
}

describe("AuditPanel.deep：筛选/重试/降级分支", () => {
  it("加载失败：错误横幅可点「重新加载」再次请求 list", async () => {
    vi.mocked(auditApi.list).mockRejectedValue(new Error("audit down"));
    renderLight(<AuditPanel />, { user: "admin" });
    expect((await screen.findAllByText(/audit down/)).length).toBeGreaterThan(0);
    await ui.click(screen.getByRole("button", { name: /重新加载/ }));
    await waitFor(() => expect(vi.mocked(auditApi.list)).toHaveBeenCalledTimes(2));
  });

  it("动作选项加载失败：降级为空、页面不崩、列表仍加载", async () => {
    vi.mocked(auditApi.actions).mockRejectedValue(new Error("no actions"));
    renderLight(<AuditPanel />, { user: "admin" });
    // 列表本身加载成功（rows 可见）
    expect(await screen.findByText("审计经办人")).toBeInTheDocument();
    // 动作下拉已降级为空数组，但 Select 仍可渲染（audit 面板标题存在即不崩）
    expect(screen.getByText("审计记录")).toBeInTheDocument();
    expect(vi.mocked(auditApi.list)).toHaveBeenCalledTimes(1);
  });

  it("空数据：展示 emptyText「暂无审计记录」", async () => {
    vi.mocked(auditApi.list).mockResolvedValue(listResponse([]));
    renderLight(<AuditPanel />, { user: "admin" });
    expect(await screen.findByText("暂无审计记录")).toBeInTheDocument();
  });

  it("选对象类型触发 load 且参数带 entity_type", async () => {
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("审计经办人");
    await pickSelect(".audit-entity-type-select", "订单");
    await waitFor(() => expect(lastListArgs().entity_type).toBe("order"));
  });

  it("选动作触发 load 且参数带 action", async () => {
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("审计经办人");
    await pickSelect(".audit-action-select", "新建订单");
    await waitFor(() => expect(lastListArgs().action).toBe("ORDER_CREATE"));
  });

  it("选择操作人触发 load 且参数带 actor", async () => {
    vi.mocked(auditApi.actors).mockResolvedValue([{ username: "operator01", display_name: "操作员" }]);
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("审计经办人");
    await pickSelect(".audit-actor-select", "操作员 · operator01");
    await waitFor(() => expect(lastListArgs().actor).toBe("operator01"));
  });

  it("填开始/结束日期触发 load 且参数带 from/to", async () => {
    renderLight(<AuditPanel />, { user: "admin" });
    await screen.findByText("审计经办人");
    const fromDate = screen.getByPlaceholderText("开始日期");
    const toDate = screen.getByPlaceholderText("结束日期");
    await ui.clear(fromDate);
    await ui.type(fromDate, "2026-01-01");
    await userEvent.keyboard("{Enter}");
    await ui.clear(toDate);
    await ui.type(toDate, "2026-12-31");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => {
      const args = lastListArgs();
      expect(args.from).toBe("2026-01-01");
      expect(args.to).toBe("2026-12-31");
    });
  });
});
