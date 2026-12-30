import { Form } from "antd";
import { useState } from "react";
import { act, cleanup, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { useCreateBusinessLookups } from "@/business/shared/order-create/create/useCreateBusinessLookups";
import { useEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
import { useReferenceList } from "@/shared/hooks/useReferenceList";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { useOrderDetailEditor } from "@/business/shared/order_detail/editing/use-order-detail-editor";
import { EmployeeSelectControl } from "@/shared/forms/ResponsibleEmployeeSelect";
import { api, capturePrefetch, clearApiCache } from "@/shared/api/client";
import { gameTypesApi } from "@/shared/api/misc.api";
import { employeesApi, teamsApi, usersApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { rolesApi } from "@/shared/api/roles.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import type { Account } from "@/shared/api/types/accounts";
import type { EmployeeOption } from "@/shared/api/types/org";
import { clearOptionSetsCache, loadOptionSets, useOptionSet, useOptionSetResource } from "@/shared/lib/options/optionSets";
import { useOrderFormConfig, useOrderFormSectionLabels } from "@/shared/forms/configurable-field/context";
import { UsersPanel } from "@/settings/users/members/UsersPanel";
import { TeamsPanel } from "@/settings/users/teams/TeamsPanel";

const original: EmployeeOption = { id: 1, username: "admin", display_name: "管理员", is_active: true };
const added: EmployeeOption = { id: 2, username: "new-user", display_name: "新员工", is_active: true };
let employees: EmployeeOption[];

function EmployeeSelectors() {
  const [createOpen, setCreateOpen] = useState(false);
  const [createEmployee, setCreateEmployee] = useState<number>();
  const [detailEmployee, setDetailEmployee] = useState<number>();
  const lookups = useCreateBusinessLookups(createOpen);
  const editor = useOrderDetailEditor({
    getExecutionDetail: () => undefined,
    onSaved: () => undefined,
    onRefreshFailed: () => undefined,
  });
  return <>
    <EmployeeSelectControl aria-label="建单操作人" employees={lookups.employees} value={createEmployee} onChange={(value) => setCreateEmployee(value as number)} />
    <output data-testid="建单员工">{lookups.employees.map((item) => item.display_name).join("、")}</output>
    <output data-testid="建单账户">{lookups.pools.map((item) => item.name).join("、")}</output>
    <output data-testid="建单游戏">{lookups.gameTypes.map((item) => item.name).join("、")}</output>
    <output data-testid="资料错误">{lookups.loadError?.message ?? ""}</output>
    <button onClick={() => setCreateOpen(true)}>打开建单</button>
    <Form form={editor.invEditExtraForm} />
    <button onClick={() => void editor.openEditor({ id: 1, extra_values: {} } as Account)}>编辑订单</button>
    <button onClick={editor.cancelInlineEdit}>关闭编辑</button>
    <output data-testid="编辑状态">{editor.inlineEditId ?? "未编辑"}</output>
    <EmployeeSelectControl aria-label="详情操作人" employees={editor.employees} value={detailEmployee} onChange={(value) => setDetailEmployee(value as number)} />
    <output data-testid="详情在职员工">{editor.employees.filter((item) => item.is_active).map((item) => item.display_name).join("、")}</output>
    <output data-testid="详情账户">{editor.pools.map((item) => item.name).join("、")}</output>
  </>;
}

function DictionaryProbe() {
  const options = useOptionSet("PAYMENT_PLATFORM");
  return <output data-testid="平台选项">{options?.map((item) => item.label).join("、") ?? "加载中"}</output>;
}

function FormConfigProbe() {
  const { config } = useOrderFormConfig("HS");
  const { labels } = useOrderFormSectionLabels("HS");
  return <>
    <output data-testid="字段配置">{config.note?.label ?? ""}</output>
    <output data-testid="板块标题">{labels.EXTRA ?? ""}</output>
  </>;
}

beforeEach(() => {
  employees = [original];
  vi.spyOn(listColumnsApi, "all").mockResolvedValue([]);
  vi.spyOn(optionSetsApi, "list").mockResolvedValue({ items: [] });
  vi.spyOn(employeesApi, "list").mockImplementation(async () => [...employees]);
  vi.spyOn(poolsApi, "list").mockResolvedValue([]);
  vi.spyOn(rolesApi, "list").mockResolvedValue([{ code: "ADMIN", name: "管理员", permissions: [], system: true }]);
  vi.spyOn(gameTypesApi, "list").mockResolvedValue([]);
  vi.spyOn(api, "post").mockImplementation(async () => {
    employees = [...employees, added];
    return { data: added } as never;
  });
  vi.spyOn(api, "patch").mockImplementation(async (_url, payload) => {
    employees = employees.map((employee) => employee.id === added.id
      ? { ...employee, ...payload as Partial<EmployeeOption> }
      : employee);
    return { data: employees[1] } as never;
  });
});

// 顶层恢复：vi.spyOn 的 mock 实现会跨用例残留，必须每个用例后清理，
// 否则上面的 usersApi.list mock 会污染后续用例的「暂无用户」断言。
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("基础资料变更后的选项", () => {
  it("切换业务类型时不显示上一类型的板块标题，迟到响应不能覆盖当前标题", async () => {
    let finishOld!: (value: Record<string, string>) => void;
    let finishNew!: (value: Record<string, string>) => void;
    const list = vi.spyOn(orderFormFieldsApi, "listSectionLabels")
      .mockResolvedValueOnce({ EXTRA: "回收标题" })
      .mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { finishNew = resolve; }));
    const { result, rerender } = renderHook(({ scope }) => useOrderFormSectionLabels(scope), { initialProps: { scope: "HS" } });
    await waitFor(() => expect(result.current.labels.EXTRA).toBe("回收标题"));
    rerender({ scope: "TH" });
    expect(result.current.labels).toEqual({});
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    rerender({ scope: "DG" });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
    await act(async () => { finishNew({ EXTRA: "代挂标题" }); });
    await act(async () => { finishOld({ EXTRA: "提号旧标题" }); });
    expect(result.current.labels.EXTRA).toBe("代挂标题");
  });

  it("游戏资料断连保留已有名称，联网后更新游戏和渠道且卸载后不再补读", async () => {
    const game = { id: 1, value: "game_01", name: "旧游戏", sort_order: 1, is_active: false, is_default: false,
      channel_regions: [{ value: "channel_01", label: "旧渠道" }] };
    const offline = Object.assign(new Error("offline"), { code: "ERR_NETWORK" });
    const list = vi.mocked(gameTypesApi.list).mockResolvedValueOnce([game]).mockRejectedValueOnce(offline)
      .mockResolvedValueOnce([{ ...game, name: "新游戏", channel_regions: [{ value: "channel_01", label: "新渠道" }] }])
      .mockRejectedValueOnce(offline);
    const { result, unmount } = renderHook(() => useGameReferences());
    await waitFor(() => expect(result.current.gameLabel("game_01")).toBe("旧游戏"));
    await act(async () => { await result.current.reload(); });
    expect(result.current.channelLabel("channel_01")).toBe("旧渠道");
    expect(result.current.error).not.toBeNull();
    act(() => { window.dispatchEvent(new Event("erp:connection-restored")); });
    await waitFor(() => expect(result.current.gameLabel("game_01")).toBe("新游戏"));
    expect(result.current.channelLabel("channel_01")).toBe("新渠道");
    expect(result.current.error).toBeNull();
    expect(list).toHaveBeenLastCalledWith({ include_inactive: true });
    await act(async () => { await result.current.reload(); });
    unmount();
    window.dispatchEvent(new Event("erp:connection-restored"));
    expect(list).toHaveBeenCalledTimes(4);
  });

  it("游戏资料刷新响应异常时保留已有名称，重试可接受空列表", async () => {
    vi.mocked(gameTypesApi.list)
      .mockResolvedValueOnce([{ id: 1, value: "game_01", name: "原游戏", sort_order: 1, is_active: true, is_default: false }])
      .mockResolvedValueOnce(undefined as never)
      .mockResolvedValueOnce([]);
    const { result } = renderHook(() => useGameReferences());
    await waitFor(() => expect(result.current.gameLabel("game_01")).toBe("原游戏"));
    await act(async () => { await result.current.reload(); });
    expect(result.current.error).not.toBeNull();
    expect(result.current.gameLabel("game_01")).toBe("原游戏");
    await act(async () => { await result.current.reload(); });
    expect(result.current.error).toBeNull();
    expect(result.current.data).toEqual([]);
  });

  it.each(["资金账户", "游戏类型"])("%s列表响应异常时提示错误，重试后恢复", async (resource) => {
    const list = resource === "资金账户" ? poolsApi.list : gameTypesApi.list;
    vi.mocked(list).mockResolvedValueOnce(undefined as never);
    const { result } = renderHook(() => useCreateBusinessLookups(false));
    await waitFor(() => expect(result.current.canRetryLookups).toBe(true));
    expect(result.current.loadError).not.toBeNull();
    await act(async () => { await result.current.retryLookups(); });
    expect(result.current.loadError).toBeNull();
    expect(result.current.canRetryLookups).toBe(false);
  });

  it("建单联网后只补读失败的游戏与渠道，保留账户和员工资料并清除旧提示", async () => {
    vi.mocked(gameTypesApi.list)
      .mockRejectedValueOnce(Object.assign(new Error("offline"), { code: "ERR_NETWORK" }))
      .mockResolvedValueOnce([{ id: 1, value: "game_01", name: "游戏", sort_order: 1, is_active: true,
        is_default: false, channel_regions: [{ value: "channel_01", label: "渠道" }] }]);
    const { result } = renderHook(() => useCreateBusinessLookups(true));
    await waitFor(() => expect(result.current.canRetryLookups).toBe(true));
    act(() => { window.dispatchEvent(new Event("erp:connection-restored")); });
    await waitFor(() => expect(result.current.loadError).toBeNull());
    expect(result.current.gameTypes[0].channel_regions?.[0].label).toBe("渠道");
    expect(gameTypesApi.list).toHaveBeenCalledTimes(2);
    expect(gameTypesApi.list).toHaveBeenLastCalledWith({ include_inactive: false }, { fresh: true });
    expect(poolsApi.list).toHaveBeenCalledOnce();
    expect(employeesApi.list).toHaveBeenCalledOnce();
  });

  it("打开建单时更新其他设备修改的资金账户和游戏类型", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, name: "旧账户", code: "OLD", status: "ACTIVE" }]);
    vi.mocked(gameTypesApi.list).mockResolvedValue([{ id: 1, value: "game_01", name: "旧游戏", sort_order: 1, is_active: true, is_default: false }]);
    renderLight(<EmployeeSelectors />, { user: "admin" });
    await waitFor(() => expect(screen.getByTestId("建单账户")).toHaveTextContent("旧账户"));
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, name: "新增账户", code: "NEW", status: "ACTIVE" }]);
    vi.mocked(gameTypesApi.list).mockResolvedValue([{ id: 4, value: "game_04", name: "新增游戏", sort_order: 1, is_active: true, is_default: false }]);

    await user.click(screen.getByRole("button", { name: "打开建单" }));
    await waitFor(() => expect(screen.getByTestId("建单账户")).toHaveTextContent("新增账户"));
    expect(screen.getByTestId("建单游戏")).toHaveTextContent("新增游戏");
    expect(poolsApi.list).toHaveBeenLastCalledWith({ activeOnly: true });
    expect(gameTypesApi.list).toHaveBeenCalledWith({ include_inactive: false }, { fresh: true });
  });

  it("新增资金账户和游戏类型后已打开的建单资料同步更新", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, name: "旧账户", code: "OLD", status: "ACTIVE" }]);
    renderLight(<EmployeeSelectors />, { user: "admin" });
    await screen.findByText("管理员", { selector: "output" });
    await user.click(screen.getByRole("button", { name: "编辑订单" }));
    await waitFor(() => expect(screen.getByTestId("详情账户")).toHaveTextContent("旧账户"));
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, name: "新增账户", code: "NEW", status: "ACTIVE" }]);
    vi.mocked(gameTypesApi.list).mockResolvedValue([{ id: 4, value: "game_04", name: "新增游戏", sort_order: 1, is_active: true, is_default: false }]);

    await act(async () => { await poolsApi.create({ name: "新增账户" }); });
    await waitFor(() => expect(screen.getByTestId("建单账户")).toHaveTextContent("新增账户"));
    await waitFor(() => expect(screen.getByTestId("详情账户")).toHaveTextContent("新增账户"));
    await act(async () => { await gameTypesApi.create({ name: "新增游戏" }); });
    await waitFor(() => expect(screen.getByTestId("建单游戏")).toHaveTextContent("新增游戏"));
  });

  it("新增团队后用户管理的团队选项更新，迟到的旧请求不会覆盖新结果", async () => {
    let resolveOld!: (items: Awaited<ReturnType<typeof usersApi.list>>) => void;
    const userList = vi.spyOn(usersApi, "list").mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; })).mockResolvedValue([]);
    let teams: Awaited<ReturnType<typeof teamsApi.list>> = [];
    const teamList = vi.spyOn(teamsApi, "list").mockImplementation(async () => [...teams]);
    vi.spyOn(optionSetsApi, "list").mockResolvedValue({ items: [] } as never);
    vi.mocked(api.post).mockImplementation(async () => {
      teams = [{ id: 2, code: "T2", name: "新团队", is_active: true }];
      return { data: teams[0] } as never;
    });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<UsersPanel />, { user: "admin" });
    await waitFor(() => expect(teamList).toHaveBeenCalledTimes(1));

    await act(async () => { await teamsApi.create({ name: "新团队" }); });
    await waitFor(() => expect(userList).toHaveBeenCalledTimes(2));
    await act(async () => { resolveOld([]); });
    // 团队资料变更后页面会重载一次，等加载结束再打开编辑器，否则表单处于 disabled。
    await waitFor(() => expect(screen.queryByLabelText("正在加载数据")).not.toBeInTheDocument());
    await user.click(await screen.findByRole("button", { name: "新增" }));
    await user.click(await screen.findByRole("combobox", { name: "所属团队" }));
    expect(await screen.findByText("新团队", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
  });

  it("用户管理打开团队和账户选择时读取其他设备的最新资料", async () => {
    vi.spyOn(usersApi, "list").mockResolvedValue([]);
    let teams: Awaited<ReturnType<typeof teamsApi.list>> = [];
    vi.spyOn(teamsApi, "list").mockImplementation(async () => [...teams]);
    vi.spyOn(optionSetsApi, "list").mockResolvedValue({ items: [] } as never);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("暂无用户");
    teams = [{ id: 2, code: "T2", name: "新团队", is_active: true }];
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, name: "新增账户", code: "NEW", status: "ACTIVE" }]);

    // 新建用户表单默认隐藏，先打开编辑器再操作团队/账户选择器。
    await user.click(await screen.findByRole("button", { name: "新增" }));
    await user.click(await screen.findByRole("combobox", { name: "所属团队" }));
    expect(await screen.findByText("新团队", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("combobox", { name: "可见资金账户" }));
    expect(await screen.findByText("新增账户", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    expect(teamsApi.list).toHaveBeenCalledWith({ fresh: true });
    expect(poolsApi.list).toHaveBeenCalledWith({ fresh: true });
  });

  it("另一个标签页修改员工后，当前页面自动更新操作人选项", async () => {
    renderLight(<EmployeeSelectors />, { user: "admin" });
    await screen.findByText("管理员", { selector: "output" });
    employees = [original, added];
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", {
        key: "hj.reference-data-changed",
        newValue: JSON.stringify({ resource: "employees", id: "other-tab" }),
      }));
    });
    await waitFor(() => expect(screen.getByTestId("建单员工")).toHaveTextContent("新员工"));
  });

  it("另一个标签页新增员工后，用户管理列表也自动更新", async () => {
    let users: Awaited<ReturnType<typeof usersApi.list>> = [];
    vi.spyOn(usersApi, "list").mockImplementation(async () => [...users]);
    vi.spyOn(teamsApi, "list").mockResolvedValue([]);
    vi.spyOn(optionSetsApi, "list").mockResolvedValue({ items: [] } as never);
    renderLight(<UsersPanel />, { user: "admin" });
    await screen.findByText("暂无用户");
    users = [{ ...added, role: "VIEWER", owner_scope: "SELF", pool_ids: [], team_ids: [], must_change_password: false }];

    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", {
        key: "hj.reference-data-changed",
        newValue: JSON.stringify({ resource: "employees", id: "other-tab" }),
      }));
    });
    expect(await screen.findByText("new-user")).toBeInTheDocument();
  });

  it("另一个标签页新增团队后，团队管理列表自动更新", async () => {
    let teams: Awaited<ReturnType<typeof teamsApi.list>> = [];
    vi.spyOn(teamsApi, "list").mockImplementation(async () => [...teams]);
    renderLight(<TeamsPanel />, { user: "admin" });
    await screen.findByText("暂无团队");
    teams = [{ id: 2, code: "T2", name: "新团队", is_active: true }];

    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", {
        key: "hj.reference-data-changed",
        newValue: JSON.stringify({ resource: "teams", id: "other-tab" }),
      }));
    });
    expect(await screen.findByText("新团队")).toBeInTheDocument();
  });

  it("恢复连接只补读网络失败的基础资料，重复通知不重复请求", async () => {
    clearOptionSetsCache();
    const offline = Object.assign(new Error("offline"), { code: "ERR_NETWORK" });
    const list = vi.fn().mockRejectedValueOnce(offline).mockResolvedValue([added]);
    const invalid = vi.fn().mockRejectedValue(new Error("资料格式错误"));
    const sets = vi.spyOn(optionSetsApi, "list").mockRejectedValueOnce(offline)
      .mockResolvedValue({ items: [{ code: "PAYMENT_PLATFORM", options: [] }] } as never);
    const { result } = renderHook(() => ({
      staff: useReferenceList("employees", list),
      teams: useReferenceList("teams", invalid),
      platforms: useOptionSetResource("PAYMENT_PLATFORM"),
    }));
    await waitFor(() => expect(result.current.platforms.error).not.toBeNull());
    const restore = () => window.dispatchEvent(new Event("erp:connection-restored"));
    await act(async () => { restore(); restore(); });
    expect(result.current.staff.items).toEqual([added]);
    expect(result.current.platforms.options).toEqual([]);
    act(() => { restore(); });
    expect(list).toHaveBeenCalledTimes(2);
    expect(sets).toHaveBeenCalledTimes(2);
    expect(invalid).toHaveBeenCalledOnce();
  });

  it("员工名单响应缺失时显示加载错误，重试可接受空名单", async () => {
    vi.mocked(employeesApi.list).mockResolvedValueOnce(undefined as never).mockResolvedValueOnce([]);
    const { result } = renderHook(() => useEmployeeOptions());
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
    await act(async () => { await result.current.reloadFresh(); });
    expect(result.current.error).toBeNull();
    expect(result.current.employees).toEqual([]);
  });

  it("字典响应缺少列表时不缓存为空字典，后续可重新加载", async () => {
    clearOptionSetsCache();
    vi.spyOn(optionSetsApi, "list").mockResolvedValueOnce({} as never).mockResolvedValueOnce({ items: [{ code: "PAYMENT_PLATFORM", options: [{ value: "new", label: "新平台" }] }] } as never);
    await expect(loadOptionSets()).rejects.toThrow();
    await expect(loadOptionSets()).resolves.toMatchObject({ PAYMENT_PLATFORM: [{ value: "new", label: "新平台" }] });
  });

  it("字典选项格式错误时显示加载失败，重试后恢复", async () => {
    clearOptionSetsCache();
    vi.spyOn(optionSetsApi, "list")
      .mockResolvedValueOnce({ items: [{ code: "PAYMENT_PLATFORM", options: {} }] } as never)
      .mockResolvedValueOnce({ items: [{ code: "PAYMENT_PLATFORM", options: [{ value: "new", label: "新平台" }] }] } as never);
    const { result } = renderHook(() => useOptionSetResource("PAYMENT_PLATFORM"));
    await waitFor(() => expect(result.current.error?.message).toMatch(/词典加载失败/));
    expect(result.current.options).toBeNull();
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.options?.[0].label).toBe("新平台"));
    expect(result.current.error).toBeNull();
  });

  it("字典选项条目不完整时不写入缓存，重新加载后恢复", async () => {
    const list = vi.spyOn(optionSetsApi, "list");
    for (const invalid of [null, { value: null, label: "名称" }, { value: "code", label: null }]) {
      clearOptionSetsCache();
      list.mockResolvedValueOnce({ items: [{ code: "PAYMENT_PLATFORM", options: [invalid] }] } as never);
      await expect(loadOptionSets()).rejects.toThrow("选项词典数据不完整");
      list.mockResolvedValueOnce({ items: [{ code: "PAYMENT_PLATFORM", options: [{ value: "new", label: "新平台" }] }] } as never);
      await expect(loadOptionSets()).resolves.toMatchObject({ PAYMENT_PLATFORM: [{ value: "new", label: "新平台" }] });
    }
  });

  it("所需字典缺失时显示错误，重试后允许合法空选项", async () => {
    clearOptionSetsCache();
    vi.spyOn(optionSetsApi, "list").mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({ items: [{ code: "PAYMENT_PLATFORM", options: [] }] } as never);
    const { result } = renderHook(() => useOptionSetResource("PAYMENT_PLATFORM"));
    await waitFor(() => expect(result.current.error?.message).toMatch(/词典/));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.options).toEqual([]));
    expect(result.current.error).toBeNull();
  });

  it("停用期间字典更新后重新启用，不返回旧选项", async () => {
    clearOptionSetsCache();
    let finish!: (value: Awaited<ReturnType<typeof optionSetsApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof optionSetsApi.list>>>((resolve) => { finish = resolve; });
    vi.spyOn(optionSetsApi, "list")
      .mockResolvedValueOnce({ items: [{ code: "PAYMENT_PLATFORM", options: [{ value: "old", label: "旧平台" }] }] } as never)
      .mockReturnValueOnce(pending);
    const { result, rerender } = renderHook(({ enabled }) => useOptionSetResource("PAYMENT_PLATFORM", enabled), {
      initialProps: { enabled: true },
    });
    await waitFor(() => expect(result.current.options?.[0].label).toBe("旧平台"));
    rerender({ enabled: false });
    expect(result.current.options).toBeNull();
    act(() => clearOptionSetsCache());
    rerender({ enabled: true });
    expect(result.current.options).toBeNull();
    expect(result.current.loading).toBe(true);
    await act(async () => { finish({ items: [{ code: "PAYMENT_PLATFORM", options: [{ value: "new", label: "新平台" }] }] } as never); await pending; });
    expect(result.current.options?.[0].label).toBe("新平台");
  });

  it("同一次基础资料变更只读取一次相同来源，连续变更分别刷新", async () => {
    const list = vi.fn(async () => ["初始"]);
    const { result } = renderHook(() => [
      useReferenceList("employees", list),
      useReferenceList("employees", list),
    ]);
    await waitFor(() => expect(result.current.every(item => item.settled)).toBe(true));
    list.mockClear().mockResolvedValueOnce(["旧"]).mockResolvedValueOnce(["最新"]);
    await act(async () => {
      notifyReferenceDataChanged("employees");
      notifyReferenceDataChanged("employees");
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(result.current.map(item => item.items)).toEqual([["最新"], ["最新"]]);
  });

  it("基础资料切换后旧重载函数不打断当前请求，卸载后不再请求", async () => {
    let finish!: (value: string[]) => void;
    const pending = new Promise<string[]>((resolve) => { finish = resolve; });
    const first = vi.fn().mockResolvedValue(["旧资料"]);
    const second = vi.fn().mockReturnValue(pending);
    const { result, rerender, unmount } = renderHook(({ list }) => useReferenceList<string>("employees", list), { initialProps: { list: first } });
    await waitFor(() => expect(result.current.items).toEqual(["旧资料"]));
    const oldReload = result.current.reload;
    rerender({ list: second });
    expect(result.current.items).toEqual([]);
    expect(result.current.settled).toBe(false);
    expect(result.current.loading).toBe(true);
    await act(async () => { await oldReload(); });
    expect(first).toHaveBeenCalledTimes(1);
    await act(async () => { finish(["新资料"]); await pending; });
    expect(result.current.items).toEqual(["新资料"]);
    const reload = result.current.reload;
    unmount();
    await act(async () => { await reload(); });
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("停用自动加载时结束加载状态并忽略旧响应，重新启用可恢复", async () => {
    let finishOld!: (value: string[]) => void;
    const oldRequest = new Promise<string[]>((resolve) => { finishOld = resolve; });
    const list = vi.fn().mockReturnValueOnce(oldRequest).mockResolvedValueOnce(["最新资料"]);
    const { result, rerender } = renderHook(({ enabled }) => useReferenceList("employees", list, enabled), {
      initialProps: { enabled: true },
    });
    await waitFor(() => expect(result.current.loading).toBe(true));
    rerender({ enabled: false });
    expect(result.current.loading).toBe(false);
    expect(result.current.settled).toBe(false);
    await act(async () => { finishOld(["过期资料"]); await oldRequest; });
    expect(result.current.items).toEqual([]);
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.items).toEqual(["最新资料"]));
    expect(result.current.loading).toBe(false);
  });

  it("旧资料请求晚返回时不向调用方返回过期结果", async () => {
    let finish!: (value: string[]) => void;
    const pending = new Promise<string[]>((resolve) => { finish = resolve; });
    const first = vi.fn().mockReturnValue(pending);
    const second = vi.fn().mockResolvedValue(["新资料"]);
    const { result, rerender } = renderHook(({ list }) => useReferenceList<string>("employees", list, false), { initialProps: { list: first } });
    let oldResult!: Promise<string[]>;
    act(() => { oldResult = result.current.reload(); });
    rerender({ list: second });
    await act(async () => { await result.current.reload(); });
    await act(async () => { finish(["旧资料"]); await pending; });
    await expect(oldResult).resolves.toEqual([]);
    expect(result.current.items).toEqual(["新资料"]);
  });

  it("切换为未读取的资料源后，变更通知不会提前加载它", async () => {
    const first = vi.fn().mockResolvedValue(["旧资料"]);
    const second = vi.fn().mockResolvedValue(["新资料"]);
    const { result, rerender } = renderHook(({ list }) => useReferenceList<string>("employees", list, false), { initialProps: { list: first } });
    await act(async () => { await result.current.reload(); });
    rerender({ list: second });
    expect(result.current.items).toEqual([]);
    expect(result.current.settled).toBe(false);
    act(() => notifyReferenceDataChanged("employees"));
    expect(second).not.toHaveBeenCalled();
    await act(async () => { await result.current.reload(); });
    expect(result.current.items).toEqual(["新资料"]);
  });

  it("切回之前的资料源时不恢复切换前的旧列表", async () => {
    const first = vi.fn().mockResolvedValue(["旧资料"]);
    const second = vi.fn().mockResolvedValue(["其他资料"]);
    const { result, rerender } = renderHook(({ list }) => useReferenceList<string>("employees", list, false), { initialProps: { list: first } });
    await act(async () => { await result.current.reload(); });
    rerender({ list: second });
    rerender({ list: first });
    expect(result.current.items).toEqual([]);
    expect(result.current.settled).toBe(false);
  });

  it("选项字典更新后，已打开页面使用新选项，旧请求不能覆盖新选项", async () => {
    clearOptionSetsCache();
    let resolveOld!: (value: Awaited<ReturnType<typeof optionSetsApi.list>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof optionSetsApi.list>>>((resolve) => { resolveOld = resolve; });
    const list = vi.spyOn(optionSetsApi, "list").mockReturnValueOnce(oldRequest)
      .mockResolvedValue({ items: [{ code: "PAYMENT_PLATFORM", options: [{ value: "new", label: "新平台" }] }] } as never);
    vi.spyOn(api, "put").mockResolvedValue({ data: {} } as never);
    renderLight(<DictionaryProbe />, { user: "admin" });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));

    await act(async () => { await optionSetsApi.update("PAYMENT_PLATFORM", { options: [{ value: "new", label: "新平台" }], expected_options: [] }); });
    await waitFor(() => expect(screen.getByTestId("平台选项")).toHaveTextContent("新平台"));
    await act(async () => { resolveOld({ items: [{ code: "PAYMENT_PLATFORM", options: [{ value: "old", label: "旧平台" }] }] } as never); });
    expect(screen.getByTestId("平台选项")).toHaveTextContent("新平台");
  });

  it("基础资料变更后旧请求失败，不应覆盖更新成功的状态", async () => {
    let rejectOld!: (error: Error) => void;
    vi.mocked(poolsApi.list).mockReturnValueOnce(new Promise((_resolve, reject) => { rejectOld = reject; }))
      .mockResolvedValue([{ id: 3, name: "新增账户", code: "NEW", status: "ACTIVE" }]);
    renderLight(<EmployeeSelectors />, { user: "admin" });
    await waitFor(() => expect(poolsApi.list).toHaveBeenCalledTimes(1));

    await act(async () => { await poolsApi.create({ name: "新增账户" }); });
    await waitFor(() => expect(screen.getByTestId("建单账户")).toHaveTextContent("新增账户"));
    await act(async () => { rejectOld(new Error("旧请求失败")); });
    expect(screen.getByTestId("资料错误")).not.toHaveTextContent("旧请求失败");
  });

  it("订单编辑首帧复用有效字段和标题，配置变更后重新读取", async () => {
    const fill = capturePrefetch();
    fill("/order-form-fields", { order_type_code: "HS", include_inactive: true }, [{ field_key: "note", label: "原备注" }]);
    fill("/order-form-fields/section-labels", { order_type_code: "HS" }, { EXTRA: "原板块" });
    const fields = vi.spyOn(orderFormFieldsApi, "list").mockResolvedValue([{ field_key: "note", label: "现备注" }] as never);
    const sections = vi.spyOn(orderFormFieldsApi, "listSectionLabels").mockResolvedValue({ EXTRA: "现板块" });
    const { result } = renderHook(() => ({
      fields: useOrderFormConfig("HS"), sections: useOrderFormSectionLabels("HS"),
    }));
    expect(result.current.fields.ready).toBe(true);
    expect(result.current.fields.config.note.label).toBe("原备注");
    expect(result.current.sections.labels.EXTRA).toBe("原板块");
    expect(fields).not.toHaveBeenCalled();
    expect(sections).not.toHaveBeenCalled();
    act(() => {
      clearApiCache();
      notifyReferenceDataChanged("formFields");
      notifyReferenceDataChanged("formSections");
    });
    await waitFor(() => expect(result.current.fields.config.note.label).toBe("现备注"));
    expect(result.current.sections.labels.EXTRA).toBe("现板块");
    expect(fields).toHaveBeenCalledTimes(1);
    expect(sections).toHaveBeenCalledTimes(1);
  });

  it("联网后补加载当前表单的字段与板块标题，切换类型后取消旧表单补读", async () => {
    const timeout = Object.assign(new Error("timeout"), { code: "ETIMEDOUT" });
    const fields = vi.spyOn(orderFormFieldsApi, "list")
      .mockRejectedValueOnce(timeout).mockRejectedValueOnce(timeout)
      .mockResolvedValue([{ field_key: "note", label: "代挂备注" }] as never);
    const sections = vi.spyOn(orderFormFieldsApi, "listSectionLabels")
      .mockRejectedValueOnce(timeout).mockRejectedValueOnce(timeout)
      .mockResolvedValue({ EXTRA: "代挂补充" });
    const { result, rerender } = renderHook(({ scope }) => ({
      fields: useOrderFormConfig(scope), sections: useOrderFormSectionLabels(scope),
      draft: useState(""),
    }), { initialProps: { scope: "HS" } });
    await waitFor(() => expect(result.current.fields.error).not.toBeNull());
    rerender({ scope: "DG" });
    await waitFor(() => expect(result.current.fields.error).not.toBeNull());
    act(() => { result.current.draft[1]("未保存备注"); });
    act(() => { window.dispatchEvent(new Event("erp:connection-restored")); });
    await waitFor(() => expect(result.current.fields.ready).toBe(true));
    expect(result.current.fields.config.note.label).toBe("代挂备注");
    expect(result.current.sections.labels.EXTRA).toBe("代挂补充");
    expect(result.current.draft[0]).toBe("未保存备注");
    expect(fields.mock.calls.map(([scope]) => scope)).toEqual(["HS", "DG", "DG"]);
    expect(sections.mock.calls.map(([scope]) => scope)).toEqual(["HS", "DG", "DG"]);
  });

  it("字段和板块标题在设置中修改后，预加载的表单无需刷新即可更新", async () => {
    const fields = vi.spyOn(orderFormFieldsApi, "list").mockResolvedValue([{ field_key: "note", label: "旧字段" }] as never);
    const sections = vi.spyOn(orderFormFieldsApi, "listSectionLabels").mockResolvedValue({ EXTRA: "旧板块" });
    vi.spyOn(api, "put").mockResolvedValue({ data: {} } as never);
    renderLight(<FormConfigProbe />, { user: "admin" });
    await screen.findByText("旧字段");
    await screen.findByText("旧板块");
    fields.mockResolvedValue([{ field_key: "note", label: "新字段" }] as never);
    sections.mockResolvedValue({ EXTRA: "新板块" });

    await act(async () => { await orderFormFieldsApi.update(1, { label: "新字段" }); });
    await waitFor(() => expect(screen.getByTestId("字段配置")).toHaveTextContent("新字段"));
    await act(async () => { await orderFormFieldsApi.saveSectionLabels({ order_type_code: "HS", labels: { EXTRA: "新板块" } }); });
    await waitFor(() => expect(screen.getByTestId("板块标题")).toHaveTextContent("新板块"));
  });
});

describe("员工变更后的操作人选项", () => {
  it("其他设备新增员工后，打开操作人下拉即可取得最新名单", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<EmployeeSelectors />, { user: "admin" });
    await screen.findByText("管理员", { selector: "output" });
    employees = [original, added];

    await user.click(screen.getByRole("combobox", { name: "建单操作人" }));
    expect(await screen.findByText("新员工", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    expect(employeesApi.list).toHaveBeenCalledWith({ fresh: true });
  });

  it("打开下拉后的旧请求晚到时，不能覆盖刚新增的员工", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<EmployeeSelectors />, { user: "admin" });
    await screen.findByText("管理员", { selector: "output" });
    let resolveOld!: (items: EmployeeOption[]) => void;
    vi.mocked(employeesApi.list).mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    await user.click(screen.getByRole("combobox", { name: "建单操作人" }));
    await waitFor(() => expect(employeesApi.list).toHaveBeenCalledWith({ fresh: true }));

    await act(async () => { await usersApi.create({ username: added.username }); });
    await waitFor(() => expect(screen.getByTestId("建单员工")).toHaveTextContent("新员工"));
    await act(async () => { resolveOld([original]); });
    expect(await screen.findByText("新员工", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
  });

  it("已有员工名单时，刷新未完成也能立即进入订单编辑", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<EmployeeSelectors />, { user: "admin" });
    await screen.findByText("管理员", { selector: "output" });
    await user.click(screen.getByRole("button", { name: "编辑订单" }));
    await waitFor(() => expect(screen.getByTestId("编辑状态")).toHaveTextContent("1"));
    await user.click(screen.getByRole("button", { name: "关闭编辑" }));
    let resolveRefresh!: (items: EmployeeOption[]) => void;
    vi.mocked(employeesApi.list).mockReturnValueOnce(new Promise((resolve) => { resolveRefresh = resolve; }));
    await user.click(screen.getByRole("button", { name: "编辑订单" }));
    expect(screen.getByTestId("编辑状态")).toHaveTextContent("1");
    expect(employeesApi.list).toHaveBeenLastCalledWith({ fresh: true });
    await act(async () => { resolveRefresh([original, added]); });
    await waitFor(() => expect(screen.getByTestId("详情在职员工")).toHaveTextContent("新员工"));
  });

  it("已打开的建单和订单详情同步新增、改名和停用的员工", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<EmployeeSelectors />, { user: "admin" });
    await waitFor(() => expect(employeesApi.list).toHaveBeenCalled());
    await user.click(screen.getByRole("button", { name: "编辑订单" }));
    await waitFor(() => expect(employeesApi.list).toHaveBeenCalledTimes(2));

    await act(async () => { await usersApi.create({ username: added.username }); });
    expect(JSON.parse(localStorage.getItem("hj.reference-data-changed") ?? "null")).toMatchObject({ resource: "employees" });

    for (const label of ["建单操作人", "详情操作人"]) {
      await user.click(screen.getByRole("combobox", { name: label }));
      const choices = await screen.findAllByText("新员工", { selector: ".ant-select-item-option-content" });
      const choice = choices[choices.length - 1];
      await user.click(choice);
      expect(screen.getByRole("combobox", { name: label }).closest(".ant-select")).toHaveTextContent("新员工");
    }

    await act(async () => { await usersApi.update(added.id, { display_name: "更名员工" }); });
    await waitFor(() => {
      expect(screen.getByTestId("建单员工")).toHaveTextContent("更名员工");
      expect(screen.getByTestId("详情在职员工")).toHaveTextContent("更名员工");
      for (const label of ["建单操作人", "详情操作人"]) {
        expect(screen.getByRole("combobox", { name: label }).closest(".ant-select")).toHaveTextContent("更名员工");
      }
    });

    await act(async () => { await usersApi.update(added.id, { is_active: false }); });
    await waitFor(() => {
      expect(screen.getByTestId("建单员工")).not.toHaveTextContent("更名员工");
      expect(screen.getByTestId("详情在职员工")).not.toHaveTextContent("更名员工");
    });
  });

  it("员工新增时，较早发出的旧名单请求不能覆盖新名单", async () => {
    let resolveOld!: (items: EmployeeOption[]) => void;
    vi.mocked(employeesApi.list).mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<EmployeeSelectors />, { user: "admin" });
    await waitFor(() => expect(employeesApi.list).toHaveBeenCalledTimes(1));

    await act(async () => { await usersApi.create({ username: added.username }); });
    await waitFor(() => expect(employeesApi.list).toHaveBeenCalledTimes(2));
    await act(async () => { resolveOld([original]); });
    await user.click(screen.getByRole("combobox", { name: "建单操作人" }));
    expect(await screen.findByText("新员工", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
  });

  it("新增员工失败时不触发名单更新", async () => {
    renderLight(<EmployeeSelectors />, { user: "admin" });
    await screen.findByText("管理员", { selector: "output" });
    vi.mocked(api.post).mockRejectedValueOnce(new Error("保存失败"));
    const previousNotification = localStorage.getItem("hj.reference-data-changed");

    await act(async () => { await expect(usersApi.create({ username: added.username })).rejects.toThrow("保存失败"); });
    expect(employeesApi.list).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("建单员工")).toHaveTextContent("管理员");
    expect(localStorage.getItem("hj.reference-data-changed")).toBe(previousNotification);
  });
});
