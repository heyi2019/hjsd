import { captureUiResponses, installUiMock, uiOrders } from "../support/ui-mock";
import { checkSelectPosition } from "../support/h5-modal-select";
import { test, expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { contractActions, ledgerActions, openBusinessAction, stockActions, type Action } from "./modal-navigation";

test.beforeEach(installUiMock);
test.beforeEach(captureUiResponses);

/** 测实际标签和输入框的矩形。帮助文字、错误信息和多行备注不计入输入框高度。 */
async function checkLayout(dialog: Locator, action: Action) {
  if (action === "订单详情") await expect(dialog.locator(".order-detail")).toBeVisible();
  else {
    const profile = action === "描述" || action === "作图";
    const installment = contractActions.some(name => name === action);
    const cancellation = ["取消入库", "取消售出", "取消分期"].includes(action);
    const allocation = action === "分润配置";
    const inline = (allocation || cancellation || profile || installment || ["寄售（上架）", "返点", "资金收支", "下架"].includes(action))
      && await dialog.evaluate(element => Boolean(element.closest(".h5-action-card")));
    if (inline) {
      const submit = dialog.locator("button.h5-form-submit");
      await expect(submit).toBeVisible();
      await expect(dialog.locator(".ant-modal-footer")).toHaveCount(0);
      const cardCount = cancellation ? (action === "取消分期" ? 1 : 2) : installment ? (["登记收款", "提前结清", "换绑交付"].includes(action) ? 2 : 1) : (profile ? 2 : 3);
      await expect(dialog.locator(".h5-form-card-toggle[aria-expanded=true]")).toHaveCount(cardCount);
      await expect(dialog.locator(".h5-registration-history")).toHaveCount(allocation || cancellation || installment || profile ? 0 : 1);
      if (action === "取消分期") await expect(dialog.getByLabel("退款金额", { exact: true })).toBeVisible();
      if (cancellation) await expect(dialog.locator(".compact-form-actions .ant-btn-default")).toBeVisible();
      if (cancellation || ["下架", "终止分期并退款", "登记违约"].includes(action)) await expect(submit).toHaveClass(/ant-btn-dangerous/);
      const sheet = action !== "换绑交付";
      await expect.poll(() => dialog.evaluate((el, isSheet) => {
        const mode = isSheet ? ".h5-modal-sheet.h5-sheet-adaptive" : ".h5-modal-full";
        const rect = el.getBoundingClientRect();
        const body = el.querySelector(".ant-modal-body")!;
        const needsFullHeight = !isSheet || body.scrollHeight > body.clientHeight + 1;
        return Boolean(el.closest(mode)) && Math.abs(rect.bottom - innerHeight) <= 1
          && (needsFullHeight ? Math.abs(rect.top) <= 1 : rect.top > 1);
      }, sheet), { message: action + " 短表单贴底，内容超高时铺满可用屏幕" }).toBe(true);
      if (action === "换绑交付") {
        const proof = dialog.locator(".h5-order-proof");
        await expect(proof.locator(".h5-evidence-hints > span")).toHaveCount(3);
        await expect.poll(() => proof.evaluate(el =>
          el.querySelector(".ant-upload-select")!.getBoundingClientRect().right <
          el.querySelector(".h5-evidence-hints")!.getBoundingClientRect().left)).toBe(true);
      }
      await submit.scrollIntoViewIfNeeded();
      await expect.poll(() => submit.evaluate(button => {
        const form = button.closest("form")!;
        const last = [...form.querySelectorAll<HTMLElement>(".ant-form-item-control-input")]
          .filter(field => field.offsetHeight && !field.closest(".h5-registration-history")).at(-1);
        const history = button.closest(".ant-modal-body")!.querySelector(".h5-registration-history");
        const rect = button.getBoundingClientRect();
        return Boolean(last && (!history || rect.bottom <= history.getBoundingClientRect().top)
          && Math.abs(rect.top - last.getBoundingClientRect().bottom - 12) <= 1
          && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)));
      }), { message: action + " 主按钮紧随最后一项，已有记录排在按钮下方" }).toBe(true);
    } else if (action === "资金收支" || action === "返点" || action === "寄售（上架）") {
      const actions = dialog.locator(".registration-actions");
      const submitName = action === "资金收支" ? "保存" : action === "返点" ? "确认登记" : "确认上架";
      await expect(actions.getByRole("button", { name: submitName })).toBeVisible();
      await expect(actions.getByRole("button", { name: "取消" })).toBeVisible();
      await expect(dialog.locator(".ant-modal-footer")).toHaveCount(0);
      await expect.poll(() => actions.evaluate(el => {
        const history = el.closest(".ant-modal-body")?.querySelector('.cashflow-details, .inventory-rebate-details, [aria-label="已上架记录"]');
        return history && el.getBoundingClientRect().bottom <= history.getBoundingClientRect().top;
      })).toBe(true);
    } else await expect(dialog.locator(".ant-modal-footer button").last()).toBeVisible();
    await expect(dialog.locator(".ant-form-item-label label:visible").first()).toBeVisible();
  }
  // rc-motion 会在挂载后的帧才开始入场。动画开始前的矩形也可能是完整尺寸。
  await dialog.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  await expect.poll(() => dialog.evaluate(element => {
    if (!(element instanceof HTMLElement)) return ["弹窗容器异常"];
    const rect = element.getBoundingClientRect();
    const body = element.querySelector<HTMLElement>(".ant-modal-body")!;
    const issues: string[] = [];
    if (/ant-zoom-(appear|enter)/.test(element.className) || Number(getComputedStyle(element).opacity) < 1) {
      return ["入场中"];
    }
    if (Math.abs(rect.width - element.offsetWidth) > 1 || rect.x < -1 || rect.right > innerWidth + 1 ||
        rect.y < -1 || rect.bottom > innerHeight + 1 || body.scrollWidth > body.clientWidth + 1) issues.push("窗口越界");
    for (const button of element.querySelectorAll<HTMLElement>(".ant-modal-close, .ant-modal-footer button, .pc-modal-maximize")) {
      const r = button.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (r.x < 0 || r.right > innerWidth + 1 || r.y < 0 || r.bottom > innerHeight + 1 ||
          !button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) {
        issues.push("操作被挡 " + (button.innerText || button.ariaLabel));
      }
    }
    for (const field of element.querySelectorAll(".ant-form-item-row")) {
      const label = field.querySelector(".ant-form-item-label label");
      // 凭证原标签只供读屏器读取，检查整行卡片实际展示的标题和上传入口。
      const proofCard = field.closest(".h5-order-proof");
      if (proofCard) {
        if (!proofCard.querySelector("h2")?.textContent?.includes(label?.textContent ?? "") ||
            !field.querySelector(".ant-upload-select")?.getBoundingClientRect().width) issues.push("凭证分区或上传入口不可见");
        continue;
      }
      if (field.closest(".fund-proof-field")) {
        const title = field.querySelector(".fund-proof-heading strong");
        const add = field.querySelector(".fund-proof-upload .ant-upload-select")?.getBoundingClientRect();
        const heading = title?.getBoundingClientRect();
        const inline = field.querySelector(".purchase-proof") && innerWidth >= 641;
        const aligned = heading && add && (inline
          ? heading.right <= add.left && Math.abs((heading.top + heading.bottom - add.top - add.bottom) / 2) <= 2
          : heading.bottom <= add.top + 1 && Math.abs(heading.left - add.left) <= 2);
        if (!heading?.width || !add?.width || title?.textContent !== label?.textContent || !aligned) {
          issues.push("凭证标题或上传入口错位 " + label?.textContent);
        }
        continue;
      }
      const l = label?.getBoundingClientRect();
      const c = field.querySelector(".ant-form-item-control-input")?.getBoundingClientRect();
      if (!l?.width || !c?.width || field.closest(".h5-order-proof")) continue;
      if (Math.abs(c.left - l.right - 8) > 2 || Math.abs(l.top + l.height / 2 - c.top - c.height / 2) > 3) {
        issues.push("标签间距或对齐 " + label?.textContent);
      }
    }
    const description = element.querySelector(".order-profile-description-field .ant-input-affix-wrapper");
    const operator = element.querySelector(".responsible-employee-select .ant-form-item-control");
    if (description && operator && Math.abs(description.getBoundingClientRect().width - operator.getBoundingClientRect().width) > 1) {
      issues.push("账号描述和操作人宽度不一致");
    }
    return issues;
  }), { message: action + " 的操作按钮、间距和字段对齐" }).toEqual([]);
}

/** 手机键盘占用下半屏时，末行备注与保存操作应一起留在正文可视范围内。 */
async function checkCashflowKeyboard(dialog: Locator) {
  const field = dialog.getByLabel("收支备注", { exact: true });
  await dialog.locator(".h5-form-submit").click();
  const error = dialog.getByText("请输入收支备注", { exact: true });
  await expect(error).toBeVisible();
  await expect.poll(() => error.evaluate(node => Math.round(parseFloat(getComputedStyle(node).fontSize)))).toBe(12);
  await field.focus();
  await dialog.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperties(viewport, {
      height: { configurable: true, value: 300 },
      offsetTop: { configurable: true, value: 40 },
    });
    viewport.dispatchEvent(new Event("resize"));
  });
  try {
    await expect.poll(() => field.evaluate(input => {
      const body = input.closest(".ant-modal-body")!;
      const bounds = body.getBoundingClientRect();
      const hint = input.closest(".ant-form-item")!.querySelector(".ant-form-item-explain-error")!;
      return bounds.bottom <= 341 && input.getBoundingClientRect().top >= bounds.top - 1
        && hint.getBoundingClientRect().bottom <= bounds.bottom + 1;
    })).toBe(true);
    // 备注和提交之间增加了凭证卡。键盘打开时先保证输入与提示可见，再验证可滚动到提交。
    const submit = dialog.locator(".h5-form-submit");
    await submit.scrollIntoViewIfNeeded();
    await expect.poll(() => submit.evaluate(button => {
      const bounds = button.closest(".ant-modal-body")!.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      return bounds.bottom <= 341 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
    })).toBe(true);
    await expect(field).toBeFocused();
  } finally {
    await dialog.evaluate(() => {
      const viewport = window.visualViewport!;
      Reflect.deleteProperty(viewport, "height");
      Reflect.deleteProperty(viewport, "offsetTop");
      viewport.dispatchEvent(new Event("resize"));
    });
  }
}

async function checkPickerPopups(dialog: Locator, action: "建单" | "登记收款") {
  const page = dialog.page();
  const field = action === "建单" ? dialog.getByRole("combobox", { name: "钱包实名" }) : dialog.getByLabel("本次收款账户");
  const popup = page.locator(".ui-select-pop:visible");
  if (action === "建单") await field.tap();
  else await field.locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]").locator(".ant-select-selector").tap({ timeout: 10000 });
  await checkSelectPosition(field, true);
  await field.press("Escape");
  await expect(popup).toBeHidden();
  await expect(dialog).toBeVisible();
}

async function checkDiscard(page: Page, dialog: Locator, action: "描述" | "作图" | "返点") {
  const close = dialog.locator(".ant-modal-close");
  const confirm = page.getByRole("dialog", { name: "放弃未保存的修改？" });
  const answer = async (name: "继续编辑" | "放弃修改") => {
    await close.click();
    await expect(confirm).toBeVisible();
    await expect(confirm).not.toHaveClass(/ant-zoom-(appear|enter)/);
    await confirm.getByRole("button", { name }).click();
    await expect(confirm).toBeHidden();
  };
  const resume = () => answer("继续编辑");
  if (action === "作图") {
    const buffer = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    await dialog.locator("input[type=file]").setInputFiles({ name: "库存图片.png", mimeType: "image/png", buffer });
    await resume();
    await expect(dialog.locator(".ant-upload-list-item")).toHaveCount(1);
  } else {
    if (action === "返点") {
      await dialog.getByRole("button", { name: "编辑", exact: true }).click();
      const edit = dialog.getByLabel("编辑返点金额");
      await edit.fill("11");
      await resume();
      await expect(edit).toHaveValue(/^11(?:\.00)?$/);
      await dialog.getByRole("table").getByRole("button", { name: "取消", exact: true }).click();
    }
    const field = dialog.getByLabel(action === "描述" ? "账号描述" : "返点金额", { exact: true });
    const value = action === "描述" ? "继续编辑保留内容" : "39";
    await field.fill(value);
    await resume();
    await expect(field).toHaveValue(action === "描述" ? value : /^39(?:\.00)?$/);
  }
  await answer("放弃修改");
}

async function inspectBusiness(page: Page, info: TestInfo, mobile: boolean) {
  test.setTimeout(180_000);
  const orders = uiOrders;
  const initial = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  const alternate = mobile ? { width: 844, height: 390 } : { width: 720, height: 450 };
  for (const action of [...stockActions, ...ledgerActions, ...contractActions]) {
    await test.step(action, async () => {
      await page.setViewportSize(initial);
      await page.goto("about:blank");
      const dialog = await openBusinessAction(page, mobile, orders, action);
      if (action === "取消售出" || action === "分润配置") {
        const summary = dialog.getByLabel("账号操作摘要");
        await expect(summary).toContainText(orders.sold.account);
        await expect(summary).toContainText("王者荣耀");
        await expect(summary).toContainText("100.00");
        if (action === "取消售出") await expect(dialog.getByLabel("退款金额", { exact: true })).toHaveValue("600.00");
      }
      if (action === "库存详情") {
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(dialog).toContainText(orders.stock.number);
        await expect(dialog.getByText("游戏账号信息", { exact: true }).first()).toBeVisible();
        await dialog.scrollIntoViewIfNeeded();
      } else await checkLayout(dialog, action);
      if (mobile && (action === "建单" || action === "登记收款")) await checkPickerPopups(dialog, action);
      await page.screenshot({ path: info.outputPath((mobile ? "H5-" : "PC-") + action + ".png"), animations: "disabled" });
      await page.setViewportSize(alternate);
      if (action === "库存详情") {
        await expect(dialog).toBeVisible();
        if (mobile) await page.getByRole("button", { name: "返回库存列表" }).tap();
        else await page.locator(".inventory-table .ant-table-row-expand-icon-expanded").click();
      } else {
        await checkLayout(dialog, action);
        if (action === "寄售（上架）") {
          const records = dialog.getByRole("region", { name: "已上架记录" });
          const edit = records.getByRole("button", { name: "编辑", exact: true });
          await expect(edit).toBeEnabled();
          // 390px 手机放大两倍的可用宽度。上架记录只允许在表格内部滚动。
          if (mobile) await page.setViewportSize({ width: 195, height: 422 });
          await checkLayout(dialog, action);
          await edit.click();
          await expect(records.getByLabel("编辑寄售价格")).toBeVisible();
          if (mobile) {
            await expect.poll(() => records.getByLabel("编辑上架时间")
              .evaluate(input => input.getBoundingClientRect().width)).toBeGreaterThan(120);
          }
          await expect(dialog.getByRole("button", { name: "确认上架" })).toBeDisabled();
          await checkLayout(dialog, action);
          await records.getByRole("button", { name: "取消", exact: true }).click();
          await expect(edit).toBeEnabled();
        }
        await page.setViewportSize(initial);
        if (mobile && action === "资金收支") await checkCashflowKeyboard(dialog);
        if (action === "描述" || action === "作图" || action === "返点") await checkDiscard(page, dialog, action);
        else await dialog.locator(".ant-modal-close").click();
      }
      await expect(dialog).toBeHidden();
      if (action === "订单详情") await expect(page.getByRole("dialog", { name: /分润 ·/ })).toBeVisible();
    });
  }
}

test("业务中心 PC 弹窗与库存展开行在桌面和半屏下可操作，关闭时保护草稿", { tag: "@mock-ui" }, async ({ page }, info) => {
  await inspectBusiness(page, info, false);
});

test.describe("业务中心手机入口", () => {
  test.use({ hasTouch: true, isMobile: true });
  test("业务中心 H5 弹窗与库存详情横竖屏可操作，返回时保护草稿", { tag: ["@h5-select", "@mock-ui"] }, async ({ page }, info) => {
    await inspectBusiness(page, info, true);
  });
});

for (const mobile of [false, true]) {
  test.describe(mobile ? "手机返点编号" : "桌面返点编号", () => {
    test.use({ hasTouch: mobile, isMobile: mobile });
    test("复制历史记录的返点编号", { tag: "@mock-ui" }, async ({ page, context }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      const dialog = await openBusinessAction(page, mobile, uiOrders, "返点");
      const history = dialog.getByLabel("返点明细", { exact: true });
      const copy = history.getByRole("button", { name: "复制返点编号" });
      if (mobile) {
        await expect(copy).toBeHidden();
        await history.getByRole("button", { name: "更多字段" }).click();
      }
      await copy.click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("HS0009-RB01");
    });
  });
}

for (const mobile of [false, true]) {
  test.describe(mobile ? "手机寄售" : "桌面寄售", () => {
    test.use({ hasTouch: mobile, isMobile: mobile });
    test("关闭寄售弹窗时保护上架登记及历史编辑草稿", { tag: "@mock-ui" }, async ({ page }) => {
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      const dialog = await openBusinessAction(page, mobile, uiOrders, "寄售（上架）");
      const close = dialog.locator(".ant-modal-close");
      const records = dialog.getByLabel("已上架记录");
      await records.getByRole("button", { name: "编辑", exact: true }).click();
      const price = records.getByLabel("编辑寄售价格");
      await price.fill("123");
      await close.click();
      const confirm = page.getByRole("dialog", { name: "放弃未保存的修改？" });
      await confirm.getByRole("button", { name: "继续编辑" }).click();
      await expect(price).toHaveValue(/^123(?:\.00)?$/);
      await records.getByRole("button", { name: "取消", exact: true }).click();
      await close.click();
      await expect(dialog).toBeHidden();
      const reopened = await openBusinessAction(page, mobile, uiOrders, "寄售（上架）");
      await reopened.getByLabel("寄售价格", { exact: true }).fill("236");
      await reopened.locator(".ant-modal-close").click();
      await confirm.getByRole("button", { name: "放弃修改" }).click();
      await expect(reopened).toBeHidden();
    });
  });
}

for (const mobile of [false, true]) {
  test.describe(mobile ? "手机业务登记" : "桌面业务登记", () => {
    test.use({ hasTouch: mobile, isMobile: mobile });
    test("合约详情展示本期未收并复制收款流水编号", { tag: "@mock-ui" }, async ({ page, context }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await page.goto("/#/business/collections");
      const row = page.locator("tr.ant-table-row").filter({ hasText: uiOrders.settled.contract });
      if (mobile) await page.getByRole("button", { name: uiOrders.settled.contract, exact: true }).click();
      else await row.locator(".ant-table-row-expand-icon").click();
      const detail = mobile ? page.getByRole("dialog", { name: /合约详情/ }) : page.locator(".ant-table-expanded-row");
      if (mobile) {
        await expect(detail.locator('[data-field-key="remaining_amount"]').last()).toContainText("0.00");
        const disclosure = detail.locator("details").filter({ has: detail.page().locator("summary").filter({ hasText: "动作明细" }) });
        if (await disclosure.getAttribute("open") === null) await disclosure.locator("summary").click();
      } else {
        await expect(detail.getByRole("columnheader", { name: "本期未收" })).toBeVisible();
      }
      await detail.getByRole("button", { name: "复制流水编号" }).click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("SR00009");
    });
    test("回收前核对坏账，回收后打开新库存订单", { tag: "@mock-ui" }, async ({ page }) => {
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await page.route("**/api/installments/5/recover", route => route.fulfill({ json: {
        id: 31, installment_id: 5, account_id: 48, action: "RECOVER", related_order_id: 12,
        occurred_on: "2026-12-25", note: "协商回收",
      } }));
      const dialog = await openBusinessAction(page, mobile, uiOrders, "登记回收");
      await dialog.getByLabel("回收成本").fill("80");
      await expect(dialog.getByText(/预计登记坏账/)).toContainText("200.00");
      await dialog.getByLabel("回收说明").fill("   ");
      await dialog.getByRole("button", { name: "确认回收" }).click();
      await expect(dialog.getByText("请填写回收说明")).toBeVisible();
      await dialog.getByLabel("回收说明").fill("协商回收");
      await dialog.getByRole("button", { name: "确认回收" }).click();
      await expect(dialog).toBeHidden();
      await page.getByRole(mobile ? "link" : "button", { name: "查看新库存订单" }).click();
      if (mobile) await expect(page).toHaveURL(/#\/business\/ledger\/12$/);
      else await expect(page.getByRole("dialog", { name: "订单详情" })).toBeVisible();
    });
    test("核对期次减免余额、展期日期和结清明细", { tag: "@mock-ui" }, async ({ page }) => {
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      const waive = await openBusinessAction(page, mobile, uiOrders, "减免");
      if (!mobile) {
        const summary = page.locator(".contract-overdue-summary").first();
        await expect(summary).toContainText("逾期 12 天");
        await expect(summary).toContainText("累计逾期未收");
        await expect(summary).toContainText("200.00");
        expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      await waive.getByLabel("减免金额").fill("199.99");
      await expect(waive.getByText(/减免后仍需收 ¥0.01/)).toBeVisible();
      await waive.getByLabel("减免金额").fill("200.01");
      await expect(waive.getByText("减免金额不能超过 ¥200.00")).toBeVisible();

      await page.goto("about:blank");
      const extend = await openBusinessAction(page, mobile, uiOrders, "延期");
      const date = extend.getByLabel("新到期日");
      await date.click();
      await date.fill("2026-10-18");
      await date.press("Enter");
      await expect(extend.getByText("延期后仍逾期", { exact: true })).toBeVisible();
      await date.click();
      await expect(page.locator('td[title="2026-10-17"]:visible')).toHaveClass(/cell-disabled/);

      await page.goto("about:blank");
      const settle = await openBusinessAction(page, mobile, uiOrders, "提前结清");
      await expect(settle.getByText(/共 1 期，逐期记入/)).toBeVisible();
      const detail = settle.locator("details");
      await expect(detail.getByRole("listitem")).toBeHidden();
      await detail.locator("summary").click();
      await expect(detail.getByRole("listitem")).toHaveText(/第 1 期.*200.00/);
    });
    test("终止分期按退款金额显示账户、保留金额和确认动作", { tag: "@mock-ui" }, async ({ page }) => {
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      const dialog = await openBusinessAction(page, mobile, uiOrders, "终止分期并退款");
      const amount = dialog.getByLabel(mobile ? "退款金额" : "实际退款金额", { exact: true });
      await amount.fill("1.01");
      await expect(dialog.getByLabel("退款账户", { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "确认退款 ¥1.01 并终止分期" })).toBeVisible();
      await expect(dialog.getByText("退款金额不能超过已收款金额")).toBeVisible();
      await amount.fill("0");
      await expect(dialog.getByLabel("退款账户", { exact: true })).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "确认终止分期" })).toBeVisible();
      await expect(dialog.getByText(/本次退款 ¥0.00，保留在订单中 ¥0.00/)).toBeVisible();
    });
    test("收款后合约退出筛选时回到原列表", { tag: "@mock-ui" }, async ({ page }) => {
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      let paid = false;
      await page.route(/\/api\/installments(?:\?|$)/, route => paid
        ? route.fulfill({ json: { items: [], total: 0 } }) : route.fallback());
      await page.route("**/api/installments/5/payments", route => {
        paid = true;
        return route.fulfill({ json: { installment: { id: 5 }, schedule: { id: 1 } } });
      });
      const dialog = await openBusinessAction(page, mobile, uiOrders, "登记收款");
      await dialog.getByLabel("本次实收").fill("200");
      const posted = page.waitForResponse(response => response.url().endsWith("/installments/5/payments"));
      await dialog.getByRole("button", { name: "确认收款" }).click();
      await posted;
      await expect(dialog).toBeHidden();
      await expect(page.getByRole("dialog", { name: "合约详情" })).toBeHidden();
      await expect(page.getByRole("tab", { name: "分期与回款" })).toHaveAttribute("aria-selected", "true");
    });
    test("分期收款提示单期上限并校验超额", { tag: "@mock-ui" }, async ({ page }) => {
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      const dialog = await openBusinessAction(page, mobile, uiOrders, "登记收款");
      await expect(dialog.getByText("本次收第 1 期，最多可收 ¥200.00")).toBeVisible();
      await dialog.getByLabel("本次实收").fill("200.01");
      await expect(dialog.getByText("本次实收不能超过 ¥200.00")).toBeVisible();
    });
  });
}

test.describe("手机库存下架对象", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("选中平台与本系统时同步更新字段和确认对象", { tag: "@mock-ui" }, async ({ page }) => {
    const dialog = await openBusinessAction(page, true, uiOrders, "下架");
    await dialog.getByRole("button", { name: "选择下架" }).first().click();
    await expect(dialog.getByRole("button", { name: "✓ 已选择" })).toHaveCount(1);
    await expect(dialog.getByRole("button", { name: "确认下架 · 千寻" })).toBeVisible();
    await dialog.getByRole("button", { name: "选择出库" }).click();
    await expect(dialog.getByRole("button", { name: "✓ 已选择" })).toHaveCount(1);
    await expect(dialog.getByRole("combobox", { name: "出库对象" })).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: "出库时间" })).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: "出库原因" })).toBeVisible();
    await dialog.getByRole("button", { name: /确认出库/ }).click();
    await expect(dialog.getByText("请填写出库原因")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /确认出库/ })).toContainText("本系统");
  });
});
