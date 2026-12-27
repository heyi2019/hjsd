import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { optionSet } from "@fixtures/shared/api/api-responses";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { BusinessPeriodSettingsPanel } from "@/settings/config_center/business_rules/business_period/BusinessPeriodSettingsPanel";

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
vi.mock("@/shared/api/stocks.api");

describe("BusinessPeriodSettingsPanel", () => {
  it("当期设置编辑取消后恢复原起始日", async () => {
    vi.clearAllMocks();
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<BusinessPeriodSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    const input = screen.getByRole("spinbutton", { name: /每月起始日/ });
    expect(input).toBeDisabled();
    fireEvent.click(edit);
    fireEvent.change(input, { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(input).toHaveValue("16");
    expect(input).toBeDisabled();
    expect(optionSetsApi.update).not.toHaveBeenCalled();
  });
  it("普通保存失败后保留输入并允许再次保存", async () => {
    vi.clearAllMocks();
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(optionSetsApi.update).mockRejectedValueOnce(new Error("保存失败，请重试")).mockResolvedValueOnce(undefined as never);
    const changed = vi.fn();
    window.addEventListener("business-period-config-changed", changed);
    renderLight(<BusinessPeriodSettingsPanel />, { user: "admin" });
    const input = await screen.findByRole("spinbutton", { name: /每月起始日/ });
    await waitFor(() => expect(input).toHaveValue("16"));
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByText("每月 16 日开始")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "10" } });
    fireEvent.blur(input);
    expect(await screen.findByText("每月 10 日开始")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存当期设置" }));
    expect(await screen.findByText("保存失败，请重试")).toBeInTheDocument();
    expect(input).toHaveValue("10");
    expect(input).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "保存当期设置" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledTimes(2));
    expect(optionSetsApi.update).toHaveBeenLastCalledWith("BUSINESS_PERIOD", { options: [{ value: "start_day", label: "10" }], expected_options: [{ value: "start_day", label: "16" }] });
    expect(changed).toHaveBeenCalled();
    window.removeEventListener("business-period-config-changed", changed);
  });

  it("其他人修改周期后要求先重新加载", async () => {
    vi.clearAllMocks();
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(optionSetsApi.update).mockRejectedValueOnce({ isAxiosError: true, message: "conflict", response: { status: 409, data: { code: "VERSION_CONFLICT", message: "配置已被修改，请刷新" } } });
    renderLight(<BusinessPeriodSettingsPanel />, { user: "admin" });
    const input = await screen.findByRole("spinbutton", { name: /每月起始日/ });
    await waitFor(() => expect(input).toHaveValue("16"));
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.click(screen.getByRole("button", { name: "保存当期设置" }));
    expect(await screen.findByText("配置已被修改，请刷新")).toBeInTheDocument();
    expect(input).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(input).toBeEnabled());
  });
  it("周期配置格式异常时禁止保存并可重新加载", async () => {
    const valid = optionSet({ options: [{ value: "start_day", label: "16" }] });
    let finishReload!: (value: typeof valid) => void;
    const reload = new Promise<typeof valid>(resolve => { finishReload = resolve; });
    vi.mocked(optionSetsApi.get)
      .mockResolvedValueOnce(optionSet({ options: [{ value: "start_day", label: "1e1" }] }))
      .mockReturnValueOnce(reload);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<BusinessPeriodSettingsPanel />, { user: "admin" });
    expect(await screen.findByText("当期起始日配置无效")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "编辑" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /重新加载/ }));
    expect(screen.getByRole("button", { name: "编辑" })).toBeDisabled();
    await act(async () => {
      finishReload(valid);
      await reload;
    });
    expect(screen.queryByText("当期起始日配置无效")).not.toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: /每月起始日/ })).toHaveValue("16");
    expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled();
  });
  it("保存当期设置时显示进度并阻止重复提交", async () => {
    vi.clearAllMocks();
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(optionSetsApi.update).mockReturnValue(new Promise(() => {}));
    renderLight(<BusinessPeriodSettingsPanel />, { user: "admin" });
    const input = await screen.findByRole("spinbutton", { name: /每月起始日/ });
    await waitFor(() => expect(input).toHaveValue("16"));
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const form = input.closest("form")!;
    await act(async () => { fireEvent.submit(form); });
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledTimes(1));
    await act(async () => { fireEvent.submit(form); });
    expect(screen.getByRole("button", { name: /保存当期设置/ })).toHaveClass("ant-btn-loading");
    expect(input).toBeDisabled();
    expect(optionSetsApi.update).toHaveBeenCalledTimes(1);
  });
});
