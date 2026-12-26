import { captureUiResponses, installUiMock, uiExample } from "../support/ui-mock";
import { test } from "@playwright/test";

import { workflow } from "../support/modal-workflows";
import { checkModalSelects } from "../support/h5-modal-select";

test.beforeEach(installUiMock);
test.beforeEach(captureUiResponses);

test.use({ viewport: { width: 390, height: 730 }, isMobile: true, hasTouch: true });

test("H5 回收提号代挂建单逐项选择并检查区服、包赔联动", { tag: ["@h5-select", "@mock-ui"] }, async ({ page, request }, info) => {
  test.setTimeout(150000);
  const { go, btn, dialog } = workflow(page, request, info);
  for (const [name, count] of [["自营·回收", 11], ["提号", 11], ["代挂", 7]] as const) {
    await test.step(name, async () => {
      await go("");
      await btn(name);
      await checkModalSelects(dialog, count, { 游戏类型: uiExample, 中介类型: "包赔" });
    });
  }
});
