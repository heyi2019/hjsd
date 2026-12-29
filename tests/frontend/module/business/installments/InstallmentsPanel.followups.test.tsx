import { installments, withBackendActions } from "@fixtures/business/installments/installmentsPanelSetup";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { ContractFollowups } from "@/business/installments/components/ContractFollowups";
import type { CollectionFollowup } from "@/shared/api/types/installments";
import { installmentsApi } from "@/shared/api/installments.api";

describe("分期合约催收跟进", () => {
  const [contract] = withBackendActions(installments);
  const first: CollectionFollowup = {
    id: 101, note: "原跟进", employee: "甲", result: "已联系", created_at: "2026-10-01T09:00:00",
  };
  const next = { ...first, id: 102, note: "新增跟进" };
  const history = vi.mocked(installmentsApi.followups);
  const add = vi.mocked(installmentsApi.addFollowup);
  const ui = userEvent.setup({ pointerEventsCheck: 0 });

  async function fillDraft(scope: ReturnType<typeof within>) {
    await ui.click(await scope.findByRole("button", { name: "登记跟进" }));
    await ui.click(scope.getByRole("combobox"));
    await ui.click(await screen.findByText("已联系", { selector: ".ant-select-item-option-content" }));
    await ui.type(scope.getByLabelText("沟通备注"), "新增跟进");
    return scope.getByRole("button", { name: "保存跟进" });
  }

  it("详情保存后同步同合约展开行，再展开时读取其他人的新记录", async () => {
    let rows = [first];
    let resolveFirst!: (records: CollectionFollowup[]) => void;
    history.mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; })).mockImplementation(async () => rows);
    add.mockImplementationOnce(async () => {
      rows = [next, first];
      return next;
    });
    renderLight(<>
      <section aria-label="展开行"><ContractFollowups contract={contract} /></section>
      <section aria-label="合约详情"><ContractFollowups contract={contract} /></section>
    </>, { user: "admin" });
    const list = within(screen.getByLabelText("展开行"));
    const detail = within(screen.getByLabelText("合约详情"));
    await ui.click(list.getByText("催收跟进"));
    await ui.click(detail.getByText("催收跟进"));
    expect(history).toHaveBeenCalledTimes(1);
    await act(async () => resolveFirst(rows));
    expect(await list.findByText("原跟进")).toBeVisible();
    await ui.click(await fillDraft(detail));
    expect(await list.findByText("新增跟进")).toBeVisible();
    expect(await detail.findByText("新增跟进")).toBeVisible();
    expect(history).toHaveBeenCalledTimes(2);
    await ui.click(list.getByText("催收跟进"));
    rows = [{ ...first, id: 103, note: "其他人的新跟进", is_mine: false }, ...rows];
    await ui.click(list.getByText("催收跟进"));
    expect(await list.findByText("其他人的新跟进")).toBeVisible();
  });

  it("快速收起再展开时较慢的旧跟进请求不能覆盖最新记录", async () => {
    let resolveOld!: (rows: CollectionFollowup[]) => void;
    history.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; })).mockResolvedValue([next]);
    renderLight(<ContractFollowups contract={contract} />, { user: "admin" });
    const toggle = screen.getByText("催收跟进");
    await ui.click(toggle);
    expect(await screen.findByRole("status", { name: "正在加载跟进记录…" })).toBeVisible();
    await ui.click(toggle);
    await ui.click(toggle);
    expect(await screen.findByText("新增跟进")).toBeVisible();
    await act(async () => { resolveOld([first]); });
    expect(screen.getByText("新增跟进")).toBeVisible();
    expect(screen.queryByText("原跟进")).toBeNull();
  });

  it("保存冲突自动读取最新跟进，读取失败保留草稿并阻止旧记录重试，恢复后换键提交", async () => {
    history.mockResolvedValueOnce([first]).mockRejectedValueOnce(new Error("跟进刷新失败")).mockResolvedValue([next, first]);
    add.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { code: "ORDER_STATUS_CONFLICT", message: "跟进记录已更新" } } })
      .mockRejectedValueOnce(new Error("本次提交未成功"))
      .mockResolvedValueOnce({ ...next, id: 103 });
    renderLight(<ContractFollowups contract={contract} />, { user: "admin" });
    await ui.click(screen.getByText("催收跟进"));
    const save = await fillDraft(screen);
    await ui.click(save);
    expect(await screen.findByText("跟进刷新失败")).toBeVisible();
    expect(save).toBeDisabled();
    expect(screen.getByLabelText("沟通备注")).toHaveValue("新增跟进");
    await ui.click(screen.getByRole("button", { name: "重新加载跟进记录" }));
    await waitFor(() => expect(save).toBeEnabled());
    expect(add).toHaveBeenCalledTimes(1);
    await ui.click(save);
    await waitFor(() => expect(add).toHaveBeenCalledTimes(2));
    expect(add.mock.calls.map(([, payload]) => payload.previous_id)).toEqual([101, 102]);
    expect(add.mock.calls[1][1].note).toBe("新增跟进");
    expect(add.mock.calls[1][2]).not.toBe(add.mock.calls[0][2]);
    expect(await screen.findByText("本次提交未成功")).toBeVisible();
    await ui.click(save);
    await waitFor(() => expect(add).toHaveBeenCalledTimes(3));
    expect(add.mock.calls[2][2]).toBe(add.mock.calls[1][2]);
  });

  it("新增承诺扣除其他人的未履约余额，超额时不提交", async ({ onTestFinished }) => {
    vi.setSystemTime(new Date(2026, 9, 2, 23, 59));
    onTestFinished(() => { vi.useRealTimers(); });
    const promise: CollectionFollowup = { ...first, result: "承诺还款", is_mine: false,
      promised_on: "2026-10-02", promised_amount: "80.00",
      fulfillment: { status: "部分履约", remaining: "50.01", paid: "29.99", late: false },
    };
    history.mockResolvedValueOnce([promise]).mockResolvedValueOnce([{
      ...promise, fulfillment: { ...promise.fulfillment!, status: "已失约" },
    }]);
    renderLight(<ContractFollowups contract={{ ...contract, remaining_receivable: "100.00" }} />, { user: "admin" });
    await ui.click(screen.getByText("催收跟进"));
    await ui.click(await screen.findByRole("button", { name: "登记跟进" }));
    await ui.click(screen.getByRole("combobox"));
    await ui.click(await screen.findByText("承诺还款", { selector: ".ant-select-item-option-content" }));
    expect(await screen.findByText("可承诺金额 ¥49.99")).toBeVisible();
    const field = screen.getByLabelText("承诺金额");
    await ui.type(field, "50");
    expect(await screen.findByText("承诺金额不能超过 ¥49.99")).toBeVisible();
    expect(add).not.toHaveBeenCalled();
    await ui.clear(field);
    await ui.type(field, "49.99");
    await waitFor(() => expect(screen.queryByText("承诺金额不能超过 ¥49.99")).toBeNull());
    expect(screen.getByText("部分履约")).toBeVisible();
    vi.setSystemTime(new Date(2026, 9, 3, 0, 1));
    fireEvent(window, new Event("focus"));
    expect(await screen.findByText("已失约")).toBeVisible();
    expect(screen.getByLabelText("承诺金额")).toHaveValue("49.99");
    expect(screen.getByText("可承诺金额 ¥49.99")).toBeVisible();
    expect(add).not.toHaveBeenCalled();
  });

  it("手机切换失约记录按当前金额重新约期，保存后普通跟进不继承旧承诺", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: query.includes("max-width: 640px") }));
    const overdue = (id: number, remaining: string): CollectionFollowup => ({
      ...first, id, result: "承诺还款", promised_on: "2026-10-02", promised_amount: remaining,
      fulfillment: { status: "已失约", remaining, paid: "0.00", late: false },
    });
    const rows = [overdue(102, "80.00"), overdue(101, "30.00")];
    const saved: CollectionFollowup = { ...first, id: 103, result: "承诺还款", rescheduled_from: 101,
      promised_amount: "30.00", promised_on: "2099-01-01", note: "第二笔约期" };
    history.mockResolvedValueOnce(rows).mockResolvedValueOnce([saved, rows[0]]);
    add.mockResolvedValueOnce(saved);
    renderLight(<ContractFollowups contract={contract} />, { user: "admin" });
    await ui.click(screen.getByText("催收跟进"));
    await ui.click((await screen.findAllByRole("button", { name: "重新约期" }))[0]);
    await ui.type(screen.getByLabelText("沟通备注"), "第一笔约期");
    await ui.click(screen.getByRole("button", { name: "取消" }));
    await ui.click(screen.getAllByRole("button", { name: "重新约期" })[1]);
    expect(screen.getByLabelText("承诺金额")).toHaveValue("30.00");
    expect(screen.getByLabelText("沟通备注")).toHaveValue("");
    await ui.click(screen.getByLabelText("新承诺日期"));
    await ui.selectOptions(await screen.findByLabelText("年份"), "2099");
    await ui.selectOptions(screen.getByLabelText("月份"), "0");
    await ui.click(screen.getByLabelText("2099-01-01"));
    await ui.type(screen.getByLabelText("沟通备注"), "第二笔约期");
    await ui.click(screen.getByRole("button", { name: "确认重新约期" }));
    expect(await screen.findByText("第二笔约期", { selector: "div.contract-followups__note" })).toBeVisible();
    expect(add).toHaveBeenCalledWith(contract.id, expect.objectContaining({
      rescheduled_from: 101, previous_id: 102, promised_amount: "30.00", promised_on: "2099-01-01", note: "第二笔约期",
    }), expect.any(String));
    await ui.click(screen.getByRole("button", { name: "登记跟进" }));
    expect(screen.getByLabelText("沟通备注")).toHaveValue("");
    expect(screen.queryByLabelText("承诺金额")).toBeNull();
    expect(screen.queryByLabelText("承诺还款日期")).toBeNull();
  });

  it("重新展开时跟进金额变化需先核对，原承诺已处理时禁止再次约期", async () => {
    const source: CollectionFollowup = {
      ...first, result: "承诺还款", promised_on: "2026-10-02", promised_amount: "80.00",
      fulfillment: { status: "已失约", remaining: "80.00", paid: "0.00", late: false },
    };
    history.mockResolvedValueOnce([source])
      .mockResolvedValueOnce([{ ...source, fulfillment: { status: "已失约", remaining: "50.00", paid: "30.00", late: false } }])
      .mockResolvedValue([{ ...source, fulfillment: { status: "已履约", remaining: "0.00", paid: "80.00", late: true } }]);
    renderLight(<ContractFollowups contract={contract} />, { user: "admin" });
    const toggle = screen.getByText("催收跟进");
    await ui.click(toggle);
    await ui.click(await screen.findByRole("button", { name: "重新约期" }));
    await ui.type(screen.getByLabelText("沟通备注"), "客户约期");
    await ui.click(screen.getByRole("button", { name: "取消" }));
    await ui.click(screen.getByRole("button", { name: "登记跟进" }));
    expect(screen.getByLabelText("沟通备注")).toHaveValue("");
    expect(screen.queryByLabelText("承诺金额")).toBeNull();
    expect(screen.queryByLabelText("承诺还款日期")).toBeNull();
    await ui.click(screen.getByRole("button", { name: "取消" }));
    await ui.click(screen.getByRole("button", { name: "重新约期" }));
    expect(screen.getByLabelText("承诺金额")).toHaveValue("80.00");
    await ui.type(screen.getByLabelText("沟通备注"), "客户约期");
    const save = screen.getByRole("button", { name: "确认重新约期" });
    await ui.click(toggle);
    await ui.click(toggle);
    const confirm = await screen.findByRole("button", { name: /使用最新金额/ });
    expect(save).toBeDisabled();
    expect(confirm).toHaveTextContent("50.00");
    await ui.click(confirm);
    expect(save).toBeEnabled();
    expect(screen.getByLabelText("沟通备注")).toHaveValue("客户约期");
    await ui.click(toggle);
    await ui.click(toggle);
    expect(await screen.findByText("已履约")).toBeVisible();
    expect(save).toBeDisabled();
    expect(add).not.toHaveBeenCalled();
  });
});
