import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Form } from "antd";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { OrderProfileModal, type OrderProfileTarget } from "@/business/shared/operations/profile-modal";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import * as session from "@/shared/state/session";
import type { Account } from "@/shared/api/types/accounts";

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

let ui: ReturnType<typeof userEvent.setup>;
afterEach(() => vi.restoreAllMocks());

const account = {
  id: 7,
  source_order_id: 71,
  source_order_no: "HS0071",
  game_account: "acc-001",
  game_type: "原神",
  game_password: "pwd",
  channel_region: "天空岛",
  bound_phone: "13800000000",
  platform: "安卓",
  has_secondary: false,
  account_description: "初始描述",
  account_images: [] as string[],
  note: "",
} as unknown as Account;

let onClose: () => void;
let onSaved: (account: Account) => void;

function renderModal(target: OrderProfileTarget) {
  return renderLight(
    <OrderProfileModal target={target} onClose={onClose} onSaved={onSaved} />,
    { user: "admin" },
  );
}

async function attachImage(content: string, name: string) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([content], name, { type: "image/png" }) as File & { text: () => Promise<string> };
  file.text = () => Promise.resolve(content);
  Object.defineProperty(input, "files", { value: [file], configurable: true, writable: true });
  // rc-upload 的 processFile 是 Promise 链，必须 await act 冲刷
  await act(async () => {
    fireEvent.change(input);
  });
}

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  onClose = vi.fn();
  onSaved = vi.fn();
  vi.mocked(ordersApi.updateExecution).mockResolvedValue({ ok: true });
  vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
});

describe("OrderProfileModal：描述与图片读取", () => {
  it.each(["description", "images"] as const)("%s 超时跨秒重试保持相同请求内容，修改草稿后使用新时间", async (mode) => {
    onTestFinished(() => { vi.useRealTimers(); });
    vi.setSystemTime(new Date(2026, 10, 20, 10, 0, 0));
    const update = vi.mocked(ordersApi.updateExecution).mockRejectedValueOnce(new Error("首次超时"))
      .mockRejectedValueOnce(new Error("再次超时"));
    renderModal({ account: { ...account, account_description: "" }, mode });
    const edit = async (text: string) => {
      if (mode === "images") await attachImage(text, text + ".png");
      else fireEvent.change(screen.getByLabelText("账号描述"), { target: { value: text } });
    };
    await edit("first");
    const save = screen.getByRole("button", { name: /保存/ });
    await waitFor(() => expect(save).toBeEnabled());
    await ui.click(save);
    await screen.findByText("首次超时");
    vi.setSystemTime(new Date(2026, 10, 20, 10, 1, 0));
    await ui.click(save);
    await screen.findByText("再次超时");
    expect(update.mock.calls[1]).toEqual(update.mock.calls[0]);
    await edit("changed");
    await ui.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(update.mock.calls[2][1].new_events?.[0].occurred_at).not.toBe(update.mock.calls[0][1].new_events?.[0].occurred_at);
  });

  it.each([false, true])("编辑中失去运营登记权限后阻止保存，恢复权限保留草稿，手机模式 %s", async mobile => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: mobile && query.includes("max-width: 640px") }));
    const original = session.useSession;
    let allowed = true;
    vi.spyOn(session, "useSession").mockImplementation(() => {
      const current = original();
      return { ...current, can: permission => permission === "order.event.post" ? allowed : current.can(permission) };
    });
    const target = { account, mode: "description" } as const;
    const view = renderModal(target);
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("账号描述"), { target: { value: "保留草稿" } });
    const save = screen.getByRole("button", { name: /保存/ });
    await waitFor(() => expect(save).toBeEnabled());
    allowed = false;
    view.rerender(<OrderProfileModal target={target} onClose={onClose} onSaved={onSaved} />);
    expect(save).toBeDisabled();
    await ui.click(save);
    expect(ordersApi.updateExecution).not.toHaveBeenCalled();
    allowed = true;
    view.rerender(<OrderProfileModal target={target} onClose={onClose} onSaved={onSaved} />);
    expect(screen.getByLabelText("账号描述")).toHaveValue("保留草稿");
    expect(save).toBeEnabled();
  });

  it("已有描述先只读，取消编辑恢复内容且不生成运营记录", async () => {
    renderModal({ account, mode: "description" });
    const area = await screen.findByLabelText("账号描述");
    expect((area as HTMLTextAreaElement).labels?.[0]).toHaveTextContent("账号描述");
    expect(area).toBeDisabled();
    expect(screen.queryByRole("button", { name: /^保存/ })).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    expect(area).toBeEnabled();
    expect(screen.getByRole("button", { name: /保存/ })).toBeDisabled();
    fireEvent.change(area, { target: { value: "草稿" } });
    fireEvent.change(area, { target: { value: "初始描述" } });
    expect(screen.getByRole("button", { name: /保存/ })).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "取消" }));
    expect(area).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await ui.clear(area);
    await ui.type(area, "临时修改");
    await ui.click(screen.getByRole("button", { name: "取消" }));
    await ui.click(await screen.findByRole("button", { name: "继续编辑" }));
    expect(area).toHaveValue("临时修改");
    await ui.click(screen.getByRole("button", { name: "取消" }));
    await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
    expect(area).toHaveValue("初始描述");
    expect(area).toBeDisabled();
    expect(ordersApi.updateExecution).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("已有作图先只读，取消编辑恢复图片", async () => {
    renderModal({ account: { ...account, account_images: ["https://cdn/1.png"] }, mode: "images" });
    const dialog = await screen.findByRole("dialog", { name: /^作图/ });
    expect(await within(dialog).findByRole("img", { name: "作图1" })).toBeVisible();
    expect(dialog.querySelector('input[type="file"]')).toBeDisabled();
    expect(within(dialog).queryByRole("button", { name: /^保存/ })).not.toBeInTheDocument();
    await ui.click(within(dialog).getByRole("button", { name: "编辑" }));
    expect(dialog.querySelector('input[type="file"]')).toBeEnabled();
    await attachImage("draft", "draft.png");
    await ui.click(within(dialog).getByRole("button", { name: "取消" }));
    await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
    expect(dialog.querySelector('input[type="file"]')).toBeDisabled();
    expect(within(dialog).getByRole("img", { name: "作图1" })).toHaveAttribute("src", "https://cdn/1.png");
    expect(within(dialog).queryByText("draft.png")).not.toBeInTheDocument();
    expect(ordersApi.updateExecution).not.toHaveBeenCalled();
  });
  it.each(["description", "images"] as const)("%s 切换账号后恢复默认操作人", async (mode) => {
    const { rerender } = renderModal({ account, mode });
    const select = await screen.findByRole("combobox", { name: "操作人" });
    await waitFor(() => expect(select.closest(".ant-select")).toHaveTextContent("管理员"));
    const second = { ...account, id: 8, source_order_id: 72, game_account: "acc-002" };
    rerender(<OrderProfileModal target={{ account: second, mode }} onClose={onClose} onSaved={onSaved} />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
  });
  it("同一账号刷新时保留草稿与打开时的并发校验原值", async () => {
    const { rerender } = renderModal({ account, mode: "description" });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    const area = await screen.findByLabelText("账号描述");
    fireEvent.change(area, { target: { value: "我的草稿" } });
    const refreshed = { ...account, account_description: "其他人已修改" };
    rerender(<OrderProfileModal target={{ account: refreshed, mode: "description" }} onClose={onClose} onSaved={onSaved} />);
    expect(area).toHaveValue("我的草稿");
    await ui.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalled());
    expect(ordersApi.updateExecution).toHaveBeenCalledWith(71, expect.objectContaining({
      profile: { account_description: "我的草稿" }, expected_profile: { account_description: "初始描述" },
    }));
  });

  it("员工目录失败或重试中暂停保存，重试成功后恢复", async () => {
    let finish!: (employees: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("员工目录不可用"))
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    renderModal({ account, mode: "description" });
    const dialog = await screen.findByRole("dialog", { name: /^描述/ });
    expect(await within(dialog).findByText(/员工目录不可用/)).toBeInTheDocument();
    await ui.click(within(dialog).getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("账号描述"), { target: { value: "更新描述" } });
    const save = within(dialog).getByRole("button", { name: /^保存/ });
    expect(save).toBeDisabled();
    await ui.click(within(dialog).getByRole("button", { name: "重新加载" }));
    expect(save).toBeDisabled();
    await act(async () => { finish([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]); });
    await waitFor(() => expect(save).toBeEnabled());
    await ui.click(save);
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledTimes(1));
  });

  it("校验期间切换账号，不提交旧账号的运营资料", async () => {
    const originalUseForm = Form.useForm;
    let finish!: (value: { operator_user_ids: number[] }) => void;
    const validation = new Promise<{ operator_user_ids: number[] }>((resolve) => { finish = resolve; });
    vi.spyOn(Form, "useForm").mockImplementation((...args) => {
      const result = originalUseForm(...args);
      result[0].validateFields = () => validation as never;
      return result;
    });
    const { rerender } = renderModal({ account, mode: "description" });
    await screen.findByPlaceholderText("补充账号等级、资源、限制等信息");
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("账号描述"), { target: { value: "更新描述" } });
    await ui.click(screen.getByRole("button", { name: /保存/ }));
    const second = { ...account, id: 8, source_order_id: 72, game_account: "acc-002" };
    rerender(<OrderProfileModal target={{ account: second, mode: "description" }} onClose={onClose} onSaved={onSaved} />);
    await act(async () => { finish({ operator_user_ids: [1] }); await validation; });
    expect(ordersApi.updateExecution).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });
  it("资料保存防止重复提交，旧订单完成后不关闭新订单", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.updateExecution>>) => void;
    vi.mocked(ordersApi.updateExecution).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { rerender } = renderModal({ account, mode: "description" });
    const area = await screen.findByPlaceholderText("补充账号等级、资源、限制等信息");
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(area, { target: { value: "第一单描述" } });
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledTimes(1));
    expect(area).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "操作人" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await act(async () => { await Promise.resolve(); });
    expect(ordersApi.updateExecution).toHaveBeenCalledTimes(1);
    const second = { ...account, id: 8, source_order_id: 72, source_order_no: "HS0072", game_account: "acc-002", account_description: "第二单" };
    rerender(<OrderProfileModal target={{ account: second, mode: "description" }} onClose={onClose} onSaved={onSaved} />);
    await waitFor(() => expect(screen.getByPlaceholderText("补充账号等级、资源、限制等信息")).toHaveValue("第二单"));
    expect(screen.getByPlaceholderText("补充账号等级、资源、限制等信息")).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByRole("button", { name: /保存/ })).not.toHaveClass("ant-btn-loading");
    fireEvent.change(screen.getByPlaceholderText("补充账号等级、资源、限制等信息"), { target: { value: "第二单草稿" } });
    await act(async () => finish({ ok: true }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText("补充账号等级、资源、限制等信息")).toHaveValue("第二单草稿");
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: 7, account_description: "第一单描述" }), expect.objectContaining({ mode: "description", account: expect.objectContaining({ id: 7 }) }));
  });
  it("description 模式：输入描述后通过订单执行接口保存账号资料", async () => {
    renderModal({ account, mode: "description" });
    expect(await screen.findByRole("dialog", { name: /^描述/ })).toBeInTheDocument();
    const area = screen.getByPlaceholderText("补充账号等级、资源、限制等信息");
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    // 只读标识区与输入框约束
    for (const label of ["订单编号", "游戏类型", "游戏账号"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(area).toHaveAttribute("rows", "5");
    expect(area).toHaveAttribute("maxlength", "400");
    await ui.clear(area);
    await ui.type(area, "满级账号");
    await ui.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalled());
    expect(vi.mocked(ordersApi.updateExecution).mock.calls[0]).toEqual([
      71,
      { profile: { account_description: "满级账号" }, expected_profile: { account_description: "初始描述" }, events: [], new_events: [expect.objectContaining({ operation_type: "DESCRIPTION", occurred_at: expect.any(String), operator_user_ids: [1] })] },
    ]);
    expect(onSaved).toHaveBeenCalledWith({ ...account, account_description: "满级账号" }, expect.objectContaining({ account, mode: "description" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("图片保存期间禁止继续上传", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.updateExecution>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof ordersApi.updateExecution>>>((resolve) => { finish = resolve; });
    vi.mocked(ordersApi.updateExecution).mockReturnValueOnce(pending);
    const withImages = { ...account, account_images: ["https://cdn/1.png"] } as Account;
    renderModal({ account: withImages, mode: "images" });
    await screen.findByRole("dialog", { name: /^作图/ });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await attachImage("extra", "extra.png");
    await ui.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledTimes(1));
    try {
      expect(screen.getByRole("dialog", { name: /^作图/ }).querySelector('input[type="file"]')).toBeDisabled();
    } finally {
      await act(async () => { finish({ ok: true }); await pending; });
    }
  });

  it("图片资料刷新时保留打开时的图片和并发校验原值", async () => {
    const original = { ...account, account_images: ["https://cdn/old.png"] };
    const { rerender } = renderModal({ account: original, mode: "images" });
    await screen.findByRole("dialog", { name: /^作图/ });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await attachImage("extra", "extra.png");
    rerender(<OrderProfileModal target={{ account: { ...original, account_images: ["https://cdn/new.png"] }, mode: "images" }} onClose={onClose} onSaved={onSaved} />);
    await ui.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalled());
    expect(ordersApi.updateExecution).toHaveBeenCalledWith(71, expect.objectContaining({
      profile: { account_images: ["https://cdn/old.png", expect.stringMatching(/^data:/)] }, expected_profile: { account_images: ["https://cdn/old.png"] },
      events: [], new_events: [expect.objectContaining({ operation_type: "IMAGE", occurred_at: expect.any(String), operator_user_ids: [1] })],
    }));
  });

  it("images 模式：上传新图后保存走 FileReader 生成 data URL", async () => {
    renderModal({ account, mode: "images" });
    await screen.findByRole("dialog", { name: /^作图/ });
    await ui.click(screen.getByRole("button", { name: /保存/ }));
    expect(ordersApi.updateExecution).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /保存/ })).toBeDisabled();
    await attachImage("image-bytes", "shot.png");
    await ui.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalled());
    const images = (vi.mocked(ordersApi.updateExecution).mock.calls[0][1] as {
      profile: { account_images: string[] };
    }).profile.account_images;
    expect(images).toHaveLength(1);
    expect(images[0]).toMatch(/^data:/);
  });

  it("图片读取中断后显示错误并允许重试", async () => {
    renderModal({ account, mode: "images" });
    await screen.findByRole("dialog", { name: /^作图/ });
    await attachImage("image-bytes", "shot.png");
    const reader = { readAsDataURL: vi.fn() } as unknown as FileReader;
    vi.spyOn(globalThis, "FileReader").mockImplementation(function () { return reader; });
    await ui.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(reader.readAsDataURL).toHaveBeenCalled());
    await act(async () => reader.onabort?.(new ProgressEvent("abort") as ProgressEvent<FileReader>));
    expect(await screen.findByRole("alert")).toHaveTextContent("图片读取中断");
    expect(ordersApi.updateExecution).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /保存/ })).not.toHaveClass("ant-btn-loading");
  });

  it("保存失败时在当前弹窗显示错误并保留草稿", async () => {
    vi.mocked(ordersApi.updateExecution).mockRejectedValue(new Error("save boom"));
    renderModal({ account, mode: "description" });
    await screen.findByRole("dialog", { name: /^描述/ });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("账号描述"), { target: { value: "更新描述" } });
    await ui.click(screen.getByRole("button", { name: /保存/ }));
    expect(await within(screen.getByRole("dialog", { name: /^描述/ })).findByText("save boom")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("补充账号等级、资源、限制等信息")).toHaveValue("更新描述");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
