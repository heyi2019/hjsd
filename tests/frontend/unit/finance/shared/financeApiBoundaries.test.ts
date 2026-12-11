// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { mergeFormExtra } from "@/shared/lib/formExtra";

describe("资金写入表单扩展字段", () => {
  it("清空自定义字段时保留零、关闭状态和未修改的历史字段", () => {
    expect(mergeFormExtra(
      { amount: 0, enabled: false, cleared: null, emptyChoices: [] },
      { cleared: "旧值", emptyChoices: ["旧选项"], history: "其他操作记录" },
    )).toEqual({ amount: 0, enabled: false, history: "其他操作记录" });
  });
});
