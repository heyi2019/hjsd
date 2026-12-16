// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { buildEventEdits, buildOperationEventCreates, buildOrderEdits, buildProfileEdits } from "@/business/shared/order_detail/editing/execution-edit-payload";
import type { Account } from "@/shared/api/types/accounts";
import { propagateSharedOrderExtra, sharedOrderIdsForEdit } from "@/business/shared/order_detail/editing/editor-utils";
import { resolveExecutionPlatform } from "@/business/shared/order_detail/OrderDetail.shared";
import { mergeLedgerOrderWithDetail } from "@/business/orders/ledger/ledger-order-merge";
import { buildManualCashflowEdits } from "@/business/shared/order_detail/editing/cashflow-drafts";

describe("详情编辑保存载荷", () => {
  it("手工收支合并保存只发送变动字段，保留时间精度和每笔原值，拒绝无效输入", () => {
    const original = { id: 11, flow_no: "ZC00011", kind: "MANUAL" as const, direction: "OUT", pool_id: 8,
      amount: "15.00", created_at: "2026-12-15T08:30:10.123456", operator_user_ids: [1], operator: "何一", note: "手续费", rebate_id: null };
    const second = { ...original, id: 12, flow_no: "ZC00012" };
    const expected = { amount: "15.00", occurred_at: original.created_at, pool_id: 8, operator_user_ids: [1], note: "手续费" };
    const draft = { original, changes: { amount: "20", operator_user_ids: [] } };
    expect(buildManualCashflowEdits({
      ZC00011: draft,
      ZC00012: { original: second, changes: { amount: "15", note: "平台费" } },
    })).toEqual([
      { flow_no: original.flow_no, expected, amount: "20", operator_user_ids: [] },
      { flow_no: second.flow_no, expected, note: "平台费" },
    ]);
    expect(buildManualCashflowEdits({ ZC00011: { original, changes: { amount: "15.0", operator_user_ids: [1] } } })).toEqual([]);
    for (const changes of [{ amount: "0" }, { amount: "1.234" }, { note: " " }, { occurred_at: "" }]) {
      expect(() => buildManualCashflowEdits({ ZC00011: { original, changes } })).toThrow();
    }
  });

  it("新增运营动作忽略空行，有操作人或平台时必须补齐动作时间", () => {
    const empty = { operation_type: "CONSIGNMENT" as const, occurred_at: "", form_extra: {} };
    expect(buildOperationEventCreates({ empty })).toEqual([]);
    const draft = { ...empty, operator_user_ids: [1] };
    expect(() => buildOperationEventCreates({ draft })).toThrow("请填写运营动作时间");
    expect(() => buildOperationEventCreates({ platform: { ...empty, form_extra: { consignment_platforms: ["平台甲"] } } }))
      .toThrow("请填写运营动作时间");
    const occurred_at = "2026-12-16T12:00:00";
    expect(buildOperationEventCreates({ empty, draft: { ...draft, occurred_at } })).toEqual([
      { operation_type: "CONSIGNMENT", operator_user_ids: [1], occurred_at },
    ]);
  });

  it("账号编辑只提交变更字段及对应原值，区分账号和表单扩展字段", () => {
    const original = { id: 1, status: "WAITING", cost_amount: "100.00", created_by: "admin", note: "原备注", game_type: "game_01", extra_values: { a: "旧", b: "保留", c: "删除" } } as Account;
    const edited = { ...original, note: "新备注", extra_values: { a: "新", b: "保留" } };
    expect(buildProfileEdits(original, edited, original.extra_values!, { b: "修改", c: "删除" })).toEqual({
      profile: { note: "新备注", extra_values: { a: "新", c: null }, form_extra: { b: "修改" } },
      expectedProfile: { note: "原备注", extra_values: { a: "旧", c: "删除" }, form_extra: { b: "保留" } },
    });
  });

  it("大量事件编辑只需线性匹配原记录，并保持草稿顺序", () => {
    let reads = 0;
    const events = Array.from({ length: 200 }, (_, index) => ({
      get id() { reads += 1; return index + 1; },
      amount: "100", note: null, occurred_at: "",
    }));
    const drafts = Object.fromEntries(events.map((_, index) => [index + 1, {
      id: 200 - index, expected_amount: "100", amount: "120", note: null, occurred_at: "",
    }]));
    const result = buildEventEdits(events, drafts);
    expect(result).toHaveLength(200);
    expect(result.map((item) => item.id)).toEqual(Array.from({ length: 200 }, (_, index) => 200 - index));
    expect(reads).toBeLessThanOrEqual(400);
  });

  it("重复事件编号使用首条原记录，找不到原记录时跳过", () => {
    const events = [
      { id: 7, amount: "100", note: null, occurred_at: "" },
      { id: 7, amount: "200", note: null, occurred_at: "" },
    ];
    expect(buildEventEdits(events, {
      7: { id: 7, expected_amount: "100", amount: "100", note: null, occurred_at: "" },
      9: { id: 9, expected_amount: "100", amount: "200", note: null, occurred_at: "" },
    })).toEqual([]);
  });
  it("只改事件备注时不提交未修改的时间", () => {
    const time = "2026-09-10T12:00:00";
    expect(buildEventEdits([{ id: 7, amount: "100", note: "旧备注", occurred_at: time }], {
      7: { id: 7, expected_amount: "100", amount: "100", note: "新备注", occurred_at: time },
    })).toEqual([{ id: 7, expected: { note: "旧备注" }, expected_amount: "100", amount: "100", note: "新备注" }]);
  });

  it("订单编辑对照业务时间而非建档时间", () => {
    const original = [{ order_id: 21, created_at: "2026-11-14T01:00:00", occurred_at: "2026-09-10T01:00:00", note: "旧备注" }];
    expect(buildOrderEdits(original, {
      21: { order_id: 21, occurred_at: "2026-09-10T01:00:00", note: "新备注", form_extra: {} },
    })).toEqual([{ order_id: 21, expected: { note: "旧备注" }, note: "新备注" }]);
  });
  it("会提交事件和订单实际修改的文本、时间和操作人", () => {
    const payload = buildEventEdits(
      [{ id: 7, amount: "100.00", note: "旧备注", occurred_at: "2026-11-14T01:00:00" }],
      {
        7: {
          id: 7,
          expected_amount: "100.00",
          amount: "100.00",
          note: "新备注",
          occurred_at: "2026-11-14T02:00:00",
          operator_user_ids: [11, 12],
        },
      },
    );

    expect(payload).toEqual([
      {
        id: 7,
        expected: { note: "旧备注", occurred_at: "2026-11-14T01:00:00", operator_user_ids: [] },
        expected_amount: "100.00",
        amount: "100.00",
        note: "新备注",
        occurred_at: "2026-11-14T02:00:00",
        operator_user_ids: [11, 12],
      },
    ]);
    const original = [{ order_id: 21, created_at: "2026-11-14T01:00:00", note: "旧备注" }];
    expect(buildOrderEdits(original, {
      21: { order_id: 21, occurred_at: "2026-11-14T01:00:00", note: "旧备注", form_extra: { sell_bound_phone: "139" } },
    })).toEqual([{ order_id: 21, expected: { form_extra: { sell_bound_phone: null } }, form_extra: { sell_bound_phone: "139" } }]);
    expect(buildOrderEdits(original, {
      21: { order_id: 21, occurred_at: "2026-11-14T02:00:00", note: "新备注", form_extra: {} },
    })).toEqual([{ order_id: 21, expected: { occurred_at: "2026-11-14T01:00:00", note: "旧备注" }, occurred_at: "2026-11-14T02:00:00", note: "新备注" }]);
  });

  it("运营动作修改平台后，操作明细使用同一份事件草稿", () => {
    const event = {
      event_type: "OPERATE",
      operation_type: "CONSIGNMENT" as const,
      form_extra: { consignment_platforms: ["千寻"] },
    };

    expect(resolveExecutionPlatform("千寻", event, {
      form_extra: { consignment_platforms: ["盼之"] },
    })).toBe("盼之");
  });

  it("操作明细优先显示历史平台快照，并用字典解析没有快照的平台和草稿", () => {
    const event = {
      event_type: "OPERATE",
      operation_type: "CONSIGNMENT" as const,
      form_extra: { consignment_platforms: ["platform_1", "platform_2"], consignment_platform_labels: { platform_1: "历史名称" } },
    };
    const labels = new Map([["platform_1", "当前名称"], ["platform_2", "盼之"], ["platform_3", "新平台"]]);
    expect(resolveExecutionPlatform("历史名称、盼之", event, undefined, labels)).toBe("历史名称、盼之");
    expect(resolveExecutionPlatform("历史名称、盼之", event, { form_extra: { consignment_platforms: ["platform_3"] } }, labels)).toBe("新平台");
    expect(resolveExecutionPlatform("-", { ...event, form_extra: { consignment_platforms: ["unknown"] } }, undefined, labels)).toBe("unknown");
  });

  it("运营动作清空平台后，执行明细不再回退到旧快照", () => {
    const event = {
      event_type: "OPERATE",
      operation_type: "CONSIGNMENT" as const,
      form_extra: { consignment_platforms: ["千寻"] },
    };

    expect(resolveExecutionPlatform("千寻", event, { form_extra: {} })).toBe("-");
  });

  it("交付共享字段修改后，详情内的相关订单草稿一起更新", () => {
    const result = propagateSharedOrderExtra(
      {
        1: { order_id: 1, occurred_at: "", note: "", form_extra: { delivery_note: "保留" } },
      },
      [1, 2],
      { bound_phone_owner: "新绑定人" },
      [{ order_id: 2, created_at: "2026-11-01T10:00:00", note: "原备注" }],
    );

    expect(result[1].form_extra).toEqual({ delivery_note: "保留", bound_phone_owner: "新绑定人" });
    expect(result[2].form_extra).toEqual({ bound_phone_owner: "新绑定人" });
    expect(result[2]).toMatchObject({ occurred_at: "2026-11-01T10:00:00", note: "原备注" });
  });

  it("批量同步交付字段时线性匹配订单并保留首条同号记录", () => {
    let reads = 0;
    const originals = Array.from({ length: 200 }, (_, index) => ({
      get order_id() { reads += 1; return index + 1; },
      created_at: `time-${index + 1}`, note: `备注-${index + 1}`,
    }));
    originals.push({ order_id: 1, created_at: "duplicate", note: "duplicate" });
    const result = propagateSharedOrderExtra({}, Array.from({ length: 200 }, (_, index) => 200 - index),
      { bound_phone_owner: "甲" }, originals);
    expect(result[1]).toMatchObject({ occurred_at: "time-1", note: "备注-1", form_extra: { bound_phone_owner: "甲" } });
    expect(result[200]).toMatchObject({ occurred_at: "time-200", note: "备注-200" });
    expect(reads).toBeLessThanOrEqual(402);
  });

  it("没有共享字段时保留原草稿，已有草稿优先于原订单", () => {
    const drafts = { 1: { order_id: 1, occurred_at: "draft", note: "草稿", form_extra: {} } };
    expect(propagateSharedOrderExtra(drafts, [1], { unrelated: "x" })).toBe(drafts);
    expect(propagateSharedOrderExtra(drafts, [1, 2], { bound_phone_owner: "甲" }, [
      { order_id: 1, created_at: "original", note: "原订单" },
    ])).toEqual({
      1: { order_id: 1, occurred_at: "draft", note: "草稿", form_extra: { bound_phone_owner: "甲" } },
      2: { order_id: 2, occurred_at: "", note: "", form_extra: { bound_phone_owner: "甲" } },
    });
  });

  it("详情缓存存在时使用全部关联订单，否则只更新当前订单", () => {
    expect(sharedOrderIdsForEdit({ orders: [{ order_id: 3 }, { order_id: 4 }] } as never, 9)).toEqual([3, 4]);
    expect(sharedOrderIdsForEdit(undefined, 9)).toEqual([9]);
  });

  it("订单详情保存后同步更新订单台账主列表字段", () => {
    const order = {
      id: 7,
      account_id: 9,
      account_game_type: "旧类型",
      account_game_account: "旧账号",
      account_status: "WAITING",
      cost_amount: "10.00",
    };
    const detail = {
      account: {
        id: 9,
        game_type: "新类型",
        game_account: "新账号",
        status: "SOLD",
        cost_amount: "20.00",
      },
    };

    expect(mergeLedgerOrderWithDetail(order as never, detail as never)).toMatchObject({
      id: 7,
      account_game_type: "新类型",
      account_game_account: "新账号",
      account_status: "SOLD",
      cost_amount: "20.00",
    });
  });
});
