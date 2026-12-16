import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { PoolsPanel } from "@/settings/config_center/business_categories/fund_accounts/PoolsPanel";
import { poolsApi } from "@/shared/api/pools.api";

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

const pools = [
  { id: 1, code: "HJ_CUSTODY", name: "托管池", pool_type: "INVEST", status: "ACTIVE", note: "x" },
  { id: 2, code: "HJ_PROFIT", name: "利润池", pool_type: "PROFIT", status: "DISABLED", note: null },
];

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.clearAllMocks();
  seedOrderFormFields();
  vi.mocked(poolsApi).list.mockResolvedValue(pools);
  vi.spyOn(message, "success").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "error").mockImplementation((() => undefined) as never);
});

describe("PoolsPanel.deep", () => {
  it("手机只读员工展开和收起资金账户详情", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    renderLight(<PoolsPanel />, { user: "viewer" });
    const row = (await screen.findByText("托管池")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "更多字段" }));
    expect(within(row).queryByText("操作")).not.toBeInTheDocument();
    const collapse = within(row).getByRole("button", { name: "收起字段" });
    expect(collapse).toHaveAttribute("aria-expanded", "true");
    await ui.click(collapse);
    expect(within(row).getByRole("button", { name: "更多字段" })).toHaveAttribute("aria-expanded", "false");
  });

  it("渲染：类型标签 / 状态", async () => {
    renderLight(<PoolsPanel />, { user: "admin" });
    expect(await screen.findByText("托管池")).toBeInTheDocument();
    // POOL_TYPE_LABEL
    expect(screen.getByText("投资款")).toBeInTheDocument();
    expect(screen.getByText("利润")).toBeInTheDocument();
  });

  it("新建资金账户成功：提交 create + 重新加载", async () => {
    renderLight(<PoolsPanel />, { user: "admin" });
    await screen.findByText("托管池");
    expect(screen.queryByPlaceholderText("请输入资金账户编码")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: /新增资金账户/ }));
    await ui.type(await screen.findByPlaceholderText("显示名"), "新池");
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(vi.mocked(poolsApi.create)).toHaveBeenCalledWith({
        name: "新池",
        pool_type: "OTHER",
        is_default: false,
      }),
    );
    expect(message.success).toHaveBeenCalledWith("资金账户已创建");
    await waitFor(() => expect(vi.mocked(poolsApi.list)).toHaveBeenCalledTimes(2));
  });

  it("新建资金账户失败：错误横幅", async () => {
    vi.mocked(poolsApi).create.mockRejectedValue(new Error("create fail"));
    renderLight(<PoolsPanel />, { user: "admin" });
    await screen.findByText("托管池");
    await ui.click(screen.getByRole("button", { name: /新增资金账户/ }));
    await ui.type(await screen.findByPlaceholderText("显示名"), "坏池");
    await ui.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText(/create fail/)).toBeInTheDocument();
  });

  it("新建失败后在表单显示错误并允许修改重试", async () => {
    vi.mocked(poolsApi.create).mockRejectedValueOnce(new Error("账户名称重复")).mockResolvedValueOnce(pools[0]);
    renderLight(<PoolsPanel />, { user: "admin" });
    await screen.findByText("托管池");
    await ui.click(screen.getByRole("button", { name: /新增资金账户/ }));
    const input = await screen.findByPlaceholderText("显示名");
    const form = input.closest("form")!;
    await ui.type(input, "旧名称");
    await ui.click(within(form).getByRole("button", { name: "保存" }));
    expect(await within(form).findByText("账户名称重复")).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "保存" })).toBeEnabled();
    await ui.clear(input);
    await ui.type(input, "新名称");
    await ui.click(within(form).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(poolsApi.create).toHaveBeenCalledTimes(2));
    expect(poolsApi.create).toHaveBeenLastCalledWith(expect.objectContaining({ name: "新名称" }));
    await waitFor(() => expect(screen.queryByPlaceholderText("显示名")).not.toBeInTheDocument());
  });

  it("停用账户可以编辑名称，但不能设为默认账户", async () => {
    renderLight(<PoolsPanel />, { user: "admin" });
    const row = (await screen.findByText("利润池")).closest("tr") as HTMLElement;
    expect(within(row).getByRole("checkbox")).toBeDisabled();
    await ui.click(within(row).getByRole("button", { name: /编辑/ }));
    const modal = (await screen.findByText(/编辑资金账户 · 利润池/)).closest(".ant-modal-content") as HTMLElement;
    expect(within(modal).getByDisplayValue("利润池")).toBeEnabled();
    expect(within(modal).getByRole("checkbox")).toBeDisabled();
  });

  it("编辑保存成功：调用 update", async () => {
    renderLight(<PoolsPanel />, { user: "admin" });
    const row = (await screen.findByText("托管池")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: /编辑/ }));
    const modal = (await screen.findByText(/编辑资金账户 · 托管池/)).closest(".ant-modal-content") as HTMLElement;
    const nameInput = within(modal).getByDisplayValue("托管池") as HTMLInputElement;
    await ui.clear(nameInput);
    await ui.type(nameInput, "托管池改");
    await ui.click(within(modal).getByRole("button", { name: /保存/ }));
    await waitFor(() =>
      expect(vi.mocked(poolsApi.update)).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ name: "托管池改", pool_type: "INVEST" }),
      ),
    );
    expect(message.success).toHaveBeenCalledWith("资金账户已更新");
  });

  it("编辑保存失败：错误横幅", async () => {
    vi.mocked(poolsApi).update.mockRejectedValue(new Error("update fail"));
    renderLight(<PoolsPanel />, { user: "admin" });
    const row = (await screen.findByText("托管池")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: /编辑/ }));
    const modal = (await screen.findByText(/编辑资金账户 · 托管池/)).closest(".ant-modal-content") as HTMLElement;
    await ui.click(within(modal).getByRole("button", { name: /保存/ }));
    expect(await within(modal).findByText(/update fail/)).toBeInTheDocument();
  });

  it("停用（ConfirmButton）：setStatus(id, DISABLED)", async () => {
    renderLight(<PoolsPanel />, { user: "admin" });
    const row = (await screen.findByText("托管池")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: /停用/ }));
    await ui.click(await screen.findByRole("button", { name: /确认/ }));
    await waitFor(() => expect(vi.mocked(poolsApi.setStatus)).toHaveBeenCalledWith(1, "DISABLED"));
    expect(message.success).toHaveBeenCalledWith("资金账户已停用");
  });

  it("启用（ConfirmButton）：setStatus(id, ACTIVE)", async () => {
    renderLight(<PoolsPanel />, { user: "admin" });
    const row = (await screen.findByText("利润池")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: /启用/ }));
    await ui.click(await screen.findByRole("button", { name: /确认/ }));
    await waitFor(() => expect(vi.mocked(poolsApi.setStatus)).toHaveBeenCalledWith(2, "ACTIVE"));
    expect(message.success).toHaveBeenCalledWith("资金账户已启用");
  });

  it("无 pool.manage 权限时隐藏操作并展示 fallback", async () => {
    renderLight(<PoolsPanel />, { user: "operator" });
    expect(await screen.findByText("当前角色无主数据维护权限。")).toBeInTheDocument();
    const row = (await screen.findByText("托管池")).closest("tr") as HTMLElement;
    expect(within(row).queryByRole("button", { name: /编辑/ })).toBeNull();
    expect(within(row).queryByRole("button", { name: /停用/ })).toBeNull();
  });

  it("加载失败：错误横幅 + 重新加载重试", async () => {
    vi.mocked(poolsApi).list
      .mockRejectedValueOnce(new Error("pools down"))
      .mockResolvedValue(pools);
    renderLight(<PoolsPanel />, { user: "admin" });
    expect(await screen.findByText(/pools down/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /新增资金账户/ })).toBeDisabled();
    expect(screen.queryByText("资金账户数据不可用，请点击重新加载")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: /重新加载/ }));
    await waitFor(() => expect(vi.mocked(poolsApi.list)).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("托管池")).toBeInTheDocument();
  });
});
