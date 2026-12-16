/**
 * 资金账户页签容器（PoolsAndRoutesPanel）+ 设置导航注册表。
 * 2026-11-17 删除业务↔池过账路由后，容器只承载「资金账户定义」视图，不再有「过账路由」页签。
 */
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { poolsApi } from "@/shared/api/pools.api";
import { PoolsAndRoutesPanel } from "@/settings/config_center/business_categories/fund_accounts/PoolsAndRoutesPanel";
import { CONFIG_CENTER_GROUP_ORDER, SETTINGS_ITEMS, SETTINGS_TAB_ORDER } from "@/settings/configCatalog";
import { PANEL_REGISTRY } from "@/settings/panels/panelRegistry";

vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/options.api");

describe("设置导航注册表", () => {
  it("设置页与配置中心共用单一导航顺序", () => {
    expect(SETTINGS_TAB_ORDER).toEqual([
      "business-dictionary",
      "game-knowledge",
      "ai-configuration",
      "order-import",
      "organization",
      "roles",
      "audit",
      "appearance",
      "version-history",
    ]);
    expect(CONFIG_CENTER_GROUP_ORDER).toEqual(["FIELD", "MASTER", "BUSINESS", "SEQUENCE", "PREFERENCES"]);
    expect(new Set(SETTINGS_TAB_ORDER).size).toBe(SETTINGS_TAB_ORDER.length);
  });

  it("每个配置项都有对应面板渲染器，且注册表无孤儿项", () => {
    const catalogKeys = new Set(SETTINGS_ITEMS.map((item) => item.key));
    const registryKeys = new Set(Object.keys(PANEL_REGISTRY));
    // 漏注册会导致页签点了空白（renderTab 返回 null），且无其它测试会红。
    expect([...catalogKeys].filter((key) => !registryKeys.has(key))).toEqual([]);
    // 孤儿注册（catalog 没列）永远访问不到，属死代码。
    expect([...registryKeys].filter((key) => !catalogKeys.has(key))).toEqual([]);
  });
});

describe("PoolsAndRoutesPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearOptionSetsCache();
    seedOptionSets();
    vi.mocked(poolsApi.list).mockResolvedValue([
      { id: 1, code: "HJ_CUSTODY", name: "托管账户", pool_type: "OTHER", status: "ACTIVE", is_default: true },
    ] as never);
  });

  it("渲染资金账户定义视图并加载账户列表", async () => {
    renderLight(<PoolsAndRoutesPanel />, { user: "admin" });

    expect(await screen.findByRole("cell", { name: "托管账户" })).toBeInTheDocument();
    expect(screen.queryByText("HJ_CUSTODY")).not.toBeInTheDocument();
    expect(screen.getByText("已配置资金账户")).toBeInTheDocument();
  });
});
