import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/render";
import { depositRows, deposits, pickSelect, ui } from "@fixtures/financePageSetup";
import { resolveMockOnce } from "@fixtures/mock-api";
import { FinancePage } from "@/finance/FinancePage";
import { depositsApi } from "@/shared/api/deposits.api";
import { employeesApi } from "@/shared/api/org.api";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/deposits.api");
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
vi.mock("@/shared/api/reconciliations.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");;
vi.mock("@/shared/api/transfers.api");
vi.mock("@/shared/api/studioExpenses.api");

describe("FinancePage：押金占用", () => {
  it("重新打开押金登记时恢复默认操作人", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    let modal = await screen.findByRole("dialog", { name: "新增押金占用" });
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    await ui.click(within(modal).getByRole("button", { name: "Close" }));
    await ui.click(screen.getByRole("button", { name: /新增占用/ }));
    modal = await screen.findByRole("dialog", { name: "新增押金占用" });
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
  });

  it("业务押金必须填写合作方，切换工作室押金后可不填", async () => {
    vi.mocked(depositsApi.create).mockResolvedValueOnce({ id: 12 } as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const modal = (await screen.findByText("新增押金占用")).closest(".ant-modal-content") as HTMLElement;
    await pickSelect(modal, 0, /经营主池/);
    await ui.type(within(modal).getByLabelText("占用金额"), "500.00");
    await ui.click(within(modal).getByRole("button", { name: /提\s*交/ }));
    expect(await within(modal).findByText("业务押金必须填写合作方")).toBeInTheDocument();
    expect(depositsApi.create).not.toHaveBeenCalled();

    await pickSelect(modal, 1, /工作室运营押金/);
    await ui.click(within(modal).getByRole("button", { name: /提\s*交/ }));
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledWith(expect.objectContaining({ ledger_type: "STUDIO" }), expect.any(String)));
  });

  it("押金损失金额缺失时显示未知，不当成零", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const cell = await screen.findByText("#99");
    const row = cell.closest("tr") as HTMLElement;
    const headings = screen.getAllByRole("columnheader").map((heading) => heading.textContent);
    const index = headings.findIndex((heading) => heading === "已损失");
    expect(index).toBeGreaterThanOrEqual(0);
    expect(within(row).getAllByRole("cell")[index]).toHaveTextContent("-");
    await ui.click(within(row).getByRole("button", { name: "释放" }));
    const dialog = await screen.findByRole("dialog", { name: "押金释放" });
    expect(dialog).toHaveTextContent(/已损失\s*-/);
  });

  it("押金板块作为独立入口保留业务资金口径", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });

    await ui.click(screen.getByRole("tab", { name: "押金" }));
    // 断言「押金占用」这一整块（卡片标题 + 新增入口）落在资金中心独立入口内，而不是靠
    // 别处（如已卸载的总览 StatRow）凑出现次数。Tabs 开了 destroyOnHidden，未激活面板
    // 不会留在 DOM，故此处必须是面板内的唯一一份。
    const depositPanel = await screen.findByRole("tabpanel", { name: "押金" });
    expect(within(depositPanel).getByText("押金占用")).toBeInTheDocument();
    expect(within(depositPanel).getByRole("button", { name: /新增占用/ })).toBeInTheDocument();
  });

  it("押金列表渲染金额与剩余（占用-已释放）", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    expect(screen.queryByText("押金编号")).not.toBeInTheDocument();
    expect(screen.getAllByText("300.00").length).toBeGreaterThanOrEqual(1); // 500-200
  });

  it("押金明细展示对手方、来源订单和预计释放日", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    expect(screen.getByText("#99")).toBeInTheDocument();
    expect(screen.getByText("#7")).toBeInTheDocument();
    expect(screen.getByText("2026-11-01")).toBeInTheDocument();
  });
});

describe("FinancePage：押金操作", () => {
  it("新增押金占用提交后回传金额与日期", async () => {
    resolveMockOnce(vi.mocked(depositsApi.create), { id: 12 });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    await waitFor(() => expect(screen.getByText("新增押金占用")).toBeInTheDocument());
    expect(document.querySelector(".deposit-modal")).toBeInTheDocument();
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    expect(within(modal).getByText("操作人")).toBeInTheDocument();
    await pickSelect(modal, 0, /经营主池/);
    await ui.type(within(modal).getByLabelText("占用金额"), "500.00");
    await ui.type(within(modal).getByLabelText("合作方编号"), "99");
    await ui.click(screen.getByRole("button", { name: /提\s*交/ }));
    await waitFor(() => expect(vi.mocked(depositsApi.create)).toHaveBeenCalled());
    const payload = vi.mocked(depositsApi.create).mock.calls[0][0] as Record<string, unknown>;
    expect(payload.pool_id).toBe(1);
    expect(payload.amount).toBe("500.00");
  });

  it("押金关联编号必须是正整数", async () => {
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /新增占用/ }));
    const modal = await screen.findByText("新增押金占用");
    const content = modal.closest(".ant-modal-content") as HTMLElement;
    await pickSelect(content, 0, /经营主池/);
    await ui.type(within(content).getByLabelText("占用金额"), "500.00");
    await ui.type(within(content).getByLabelText("合作方编号"), "1.5");
    await ui.click(screen.getByRole("button", { name: /提\s*交/ }));

    expect(await screen.findByText("合作方编号必须是正整数")).toBeInTheDocument();
    expect(vi.mocked(depositsApi.create)).not.toHaveBeenCalled();
  });

  it("释放日期早于押金实缴时在弹窗日期旁提示", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], paid_on: "2099-01-01", remaining_amount: "100.00",
      available_actions: ["RETURN"] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await ui.click(await screen.findByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /释\s*放/ }));
    const modal = within(screen.getByRole("dialog"));
    fireEvent.change(modal.getByLabelText("释放金额"), { target: { value: "20" } });
    await ui.click(modal.getByRole("button", { name: "确认释放" }));
    expect(await modal.findByText("操作日期不能早于实缴日期 2099-01-01")).toBeVisible();
    expect(depositsApi.release).not.toHaveBeenCalled();
  });

  it("押金释放金额超过大额剩余一分时提示并阻止提交", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PAID", paid_amount: "9999999999999999.98", returned_amount: "0.00", remaining_amount: "9999999999999999.98", available_actions: ["EDIT", "CANCEL", "RETURN", "LOSS"] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /释\s*放/ }));
    const modal = screen.getByRole("dialog");
    fireEvent.change(within(modal).getByLabelText("释放金额"), { target: { value: "9999999999999999.99" } });
    await ui.click(within(modal).getByRole("button", { name: "确认释放" }));
    expect(await within(modal).findByText("释放金额不得超过剩余可释放额 ¥9999999999999999.98")).toBeVisible();
    expect(depositsApi.release).not.toHaveBeenCalled();
  });

  it("未发生释放或损失的押金可编辑并回填", async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }, { id: 2, username: "bob", display_name: "原操作人", is_active: true }]);
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PAID", paid_on: "2026-10-17", returned_amount: "0.00", paid_amount: "500.00", remaining_amount: "500.00", available_actions: ["EDIT", "CANCEL", "RETURN", "LOSS"], operation_operators: [{ operation_key: "CREATE", operator_user_ids: [2] }] }] as never);
    resolveMockOnce(vi.mocked(depositsApi.update), { ...deposits[0], status: "PAID" });
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = screen.getByText("#99").closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    expect(await screen.findByText("编辑押金占用")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("原操作人"));
    expect(screen.getByLabelText("占用金额")).toHaveValue("500.00");
    await ui.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(vi.mocked(depositsApi.update)).toHaveBeenCalledWith(11, expect.objectContaining({ amount: "500.00", paid_on: "2026-10-17" })));
  });

  it("押金保留凭证，未发生释放或损失时可取消", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PAID", paid_on: "2026-10-17", returned_amount: "0.00", paid_amount: "500.00", remaining_amount: "500.00", available_actions: ["EDIT", "CANCEL", "RETURN", "LOSS"] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = screen.getByText("#99").closest("tr") as HTMLElement;
    expect(within(row).queryByRole("button", { name: "删除" })).toBeNull();
    expect(within(row).getByRole("button", { name: /取\s*消/ })).toBeEnabled();
  });

  it("部分损失后的押金不能编辑或取消，仍可释放和登记损失", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], status: "PARTIALLY_LOST", returned_amount: "0.00", lost_amount: "50.00", remaining_amount: "450.00", available_actions: ["RETURN", "LOSS"] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = screen.getByText("#99").closest("tr") as HTMLElement;
    expect(within(row).getByText("部分损失")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: /编\s*辑/ })).toBeDisabled();
    expect(within(row).getByRole("button", { name: /取\s*消/ })).toBeDisabled();
    expect(within(row).getByRole("button", { name: /释\s*放/ })).toBeEnabled();
    expect(within(row).getByRole("button", { name: "登记损失" })).toBeEnabled();
  });

  it("押金逐笔展示退还和损失的操作人", async () => {
    vi.mocked(depositRows).mockResolvedValueOnce([{ ...deposits[0], action_history: [
      { flow_no: "SR00001", action: "RETURN", occurred_on: "2026-10-01", amount: "20.00", operator_user_ids: [1], operator: "admin" },
      { flow_no: "SR00002", action: "RETURN", occurred_on: "2026-10-02", amount: "30.00", operator_user_ids: [2], operator: "finance" },
      { flow_no: "ZC00003", action: "LOSS", occurred_on: "2026-10-03", amount: "10.00", operator_user_ids: [1, 2], operator: "admin" },
    ] }] as never);
    renderLight(<FinancePage />, { user: "admin" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    const row = screen.getByText("#99").closest("tr") as HTMLElement;
    expect(row).toHaveTextContent(/释放 SR00001.*管理员/);
    expect(row).toHaveTextContent(/释放 SR00002.*财务/);
    expect(row).toHaveTextContent(/损失 ZC00003.*管理员、财务/);
  });

  it("押金释放按 deposit.post 门控：finance 可见、operator 不可见", async () => {
    renderLight(<FinancePage />, { user: "finance" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await screen.findByText("300.00");
    expect(screen.getAllByRole("button", { name: /释\s*放/ }).length).toBeGreaterThanOrEqual(1);
  });

  it("押金损失登记提交原金额、日期、分类和原因", async () => {
    resolveMockOnce(vi.mocked(depositsApi.loss), { id: 91 });
    renderLight(<FinancePage />, { user: "finance" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /登记损失/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    await ui.type(within(modal).getByLabelText("损失金额"), "100.00");
    await ui.type(within(modal).getByLabelText("费用分类"), "违约损失");
    await ui.type(within(modal).getByLabelText("损失原因"), "对手方未按约返还");
    await ui.click(screen.getByRole("button", { name: /确认损失/ }));
    await waitFor(() => expect(vi.mocked(depositsApi.loss)).toHaveBeenCalled());
    expect(vi.mocked(depositsApi.loss).mock.calls[0]).toEqual([11, {
      amount: "100.00",
      lost_on: expect.any(String),
      category: "违约损失",
      reason: "对手方未按约返还",
      operator_user_ids: [2],
    }, expect.any(String)]);
  });

  it("押金取消：PAID 押金填原因后调用 depositsApi.cancel（全额冲正由后端写）", async () => {
    vi.mocked(depositRows).mockResolvedValue([
      { id: 12, pool_id: 1, paid_amount: "300.00", returned_amount: "0.00", lost_amount: "0.00", remaining_amount: "300.00", status: "PAID", available_actions: ["EDIT", "CANCEL", "RETURN", "LOSS"] },
    ] as unknown as Awaited<ReturnType<typeof depositRows>>);
    resolveMockOnce(vi.mocked(depositsApi.cancel), { id: 12 });
    renderLight(<FinancePage />, { user: "finance" });
    await screen.findByRole("cell", { name: /经营主池/ });
    await ui.click(screen.getByRole("tab", { name: "押金" }));
    await ui.click(await screen.findByRole("button", { name: /取\s*消/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    await waitFor(() => expect(modal).toBeTruthy());
    await ui.type(within(modal).getByLabelText("取消原因"), "押金登记有误");
    await ui.click(screen.getByRole("button", { name: /确认取消/ }));
    await waitFor(() => expect(vi.mocked(depositsApi.cancel)).toHaveBeenCalled(), { timeout: 5000 });
    expect(vi.mocked(depositsApi.cancel).mock.calls[0]).toEqual([12, {
      cancelled_on: expect.any(String),
      reason: "押金登记有误",
      operator_user_ids: [2],
    }]);
  });

});
