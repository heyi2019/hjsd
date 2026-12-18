import { fundingAccount } from "../support/funding-account";
import { fillOrderAccount } from "../support/order-account";
import { uploadDeliveryProof } from "../support/delivery-proof";
import { chooseLedgerAction, openLedgerMenu } from "../support/order-ledger";
import { orderParticipant } from "../support/order-participant";
import { selectParty } from "../support/party-selection";
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { navItem } from "../support/api-stub";

const base = process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8124/api";
const headers = { "X-Dev-User": "admin" };

test.describe("手机库存详情", () => {
  test.use({
    hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 },
  });

  test("编辑库存在手机横竖屏完整显示账号、交付和图片控件", async ({ page, request }) => {
    const gameAccount = `edit-mobile-${Date.now()}`;
    const created = await request.post(`${base}/orders`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: {
      order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-10-17",
      account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: gameAccount, game_type: "王者荣耀" },
      form_extra: { business_responsible_ids: [1] },
    } });
    expect(created.status(), await created.text()).toBe(201);
    const { order_no } = await created.json();
    await page.goto("/#/business/inventory");
    await page.getByRole("button", { name: new RegExp(order_no) }).tap();
    async function edit() {
      await page.getByRole("button", { name: "操作", exact: true }).tap();
      await page.getByRole("menuitem", { name: "编辑", exact: true }).tap();
    }
    await edit();
    const editor = page.locator(".order-detail--editing");
    const sections = editor.locator("details.h5-order-disclosure");
    await expect(page.getByRole("heading", { name: "编辑库存" })).toBeVisible();
    await expect(sections.locator("summary")).toHaveText(["游戏账号信息", "交付信息", "运营信息", "资金明细", "参与方信息", "操作明细"]);
    await expect(editor.locator("details.h5-order-disclosure[open]")).toHaveCount(6);
    const account = page.getByRole("textbox", { name: /编辑游戏账号/ });
    const owner = page.getByRole("textbox", { name: "编辑手机号绑定人" });
    const upload = page.getByLabel("上传钱包实名图片", { exact: true });
    const save = page.getByRole("button", { name: "保存修改" });
    const cancel = page.getByRole("button", { name: /^取\s*消$/ });
    const gameTypeCell = page.getByRole("cell").filter({ has: page.getByLabel("编辑游戏 / 产品类型") }).last();
    const accountCell = page.getByRole("cell").filter({ has: account }).last();
    for (const viewport of [
      { width: 320, height: 568 }, { width: 390, height: 844 },
      { width: 568, height: 320 }, { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(save).toBeInViewport({ ratio: 1 });
      await expect.poll(async () => {
        const [typeBox, accountBox] = await Promise.all([gameTypeCell.boundingBox(), accountCell.boundingBox()]);
        return typeBox && accountBox && Math.abs(typeBox.y - accountBox.y) < 2;
      }, { message: "编辑时竖屏每行一组字段，横屏每行两组字段" }).toBe(viewport.width > viewport.height);
      const fieldSize = await account.evaluate(input => getComputedStyle(input).fontSize);
      await expect(gameTypeCell.locator(".ant-select-selection-item")).toHaveCSS("font-size", fieldSize);
      await expect(editor.locator(".ant-descriptions-item-label").first()).toHaveCSS("font-size", fieldSize);
      await expect(owner).toHaveCSS("font-size", fieldSize);
      await expect(editor.locator(".order-detail__party-label").first()).toHaveCSS("font-size", fieldSize);
      await expect(editor.locator(".order-detail__image-upload").first()).toHaveCSS("font-size", fieldSize);
      const operator = page.locator(".order-detail__delivery-responsible");
      const controls = [account, owner, operator, page.locator("label").filter({ has: upload }), save, cancel];
      for (const control of controls) {
        await expect(control).toBeVisible();
        const clipped = await control.evaluate((node) => {
          const box = node.getBoundingClientRect();
          let left = 0;
          let right = innerWidth;
          for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            if (parent.tagName !== "TD" && getComputedStyle(parent).overflowX === "visible") continue;
            const bounds = parent.getBoundingClientRect();
            left = Math.max(left, bounds.left);
            right = Math.min(right, bounds.right);
          }
          return Math.max(left - box.left, box.right - right, 0);
        });
        expect(clipped, `${viewport.width}px 下 ${control} 超出可见区域的宽度`).toBeLessThanOrEqual(1);
      }
    }
    await owner.fill("取消的草稿");
    const delivery = sections.locator("summary").filter({ hasText: "交付信息" });
    await delivery.tap();
    await expect(owner).toBeHidden();
    await delivery.tap();
    await expect(owner).toHaveValue("取消的草稿");
    await delivery.tap();
    await cancel.tap();
    await edit();
    await expect(editor.locator("details.h5-order-disclosure[open]")).toHaveCount(6);
    await expect(owner).toHaveValue("");
    await page.setViewportSize({ width: 390, height: 844 });
    await owner.fill("库存编辑人员");
    await upload.setInputFiles({
      name: "库存凭证.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPIa/oPAANRAfDljC8uAAAAAElFTkSuQmCC", "base64"),
    });
    await expect(page.getByRole("img", { name: "钱包实名图片 1" })).toBeVisible();
    await delivery.tap();
    await expect(owner).toBeHidden();
    await save.tap();
    await expect(save).toHaveCount(0);
    await page.reload();
    await expect(page.getByText("库存编辑人员", { exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: "钱包实名图片 1" })).toBeVisible();
  });

  test("旋转手机后仍可查看并复制同一库存账号", async ({ page, request, browserName }) => {
    if (browserName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const prefix = `rotate-${Date.now()}`;
    const gameAccount = `${prefix}-1`;
    let orderNo = "";
    for (let index = 1; index <= 8; index++) {
      const created = await request.post(`${base}/orders`, {
        headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
        data: { order_type: "DG", ...orderParticipant("DG"), trade_date: "2026-10-17",
          account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `${prefix}-${index}`, game_type: "王者荣耀" },
          form_extra: { business_responsible_ids: [1] } },
      });
      expect(created.status(), await created.text()).toBe(201);
      if (index === 1) orderNo = (await created.json()).order_no;
    }
    await page.goto("/#/business/inventory");
    const search = page.getByRole("searchbox", { name: "搜索库存账号" });
    await search.fill(prefix);
    await search.press("Enter");
    await search.blur();
    const summary = page.getByRole("button", { name: new RegExp(orderNo) });
    await expect(summary).toContainText(gameAccount);
    await expect(summary).toContainText(/KU_\d{5}/);
    const stockNo = (await summary.innerText()).match(/KU_\d{5}/)![0];
    const firstSummary = page.getByRole("button").filter({ hasText: `${prefix}-8` });
    for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(viewport);
      // 横屏保留两行统计卡，先滚到首条库存，再验证滚向目标记录及返回定位。
      if (viewport.width > viewport.height) await firstSummary.scrollIntoViewIfNeeded();
      await expect(firstSummary).toBeInViewport();
      await firstSummary.tap({ trial: true });
      await expect(summary.getByText(/成本/)).toBeVisible();
      await expect(summary).toContainText("0.00");
      await expect.poll(() => summary.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && node.scrollWidth <= node.clientWidth + 1;
      })).toBe(true);
    }
    await expect.poll(() => summary.evaluate(async (element) => {
      element.scrollIntoView({ block: "center", behavior: "instant" });
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const rect = element.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    }), { message: "横屏列表滚动到目标库存后记录返回位置" }).toBe(true);
    await expect(firstSummary).not.toBeInViewport();
    await expect(summary).toBeInViewport();
    const topBefore = (await summary.boundingBox())!.y;
    await summary.tap();
    await expect(page.getByRole("heading", { name: "库存详情" })).toBeInViewport();
    const nav = page.getByRole("navigation", { name: "主导航" });
    await expect(nav).toBeHidden();
    await page.goBack();
    await expect(search).toHaveValue(prefix);
    await expect(nav).toBeVisible();
    await expect.poll(async () => {
      const box = await summary.boundingBox();
      return box ? Math.abs(box.y - topBefore) : Infinity;
    }, { message: "浏览器返回后保留所查库存的滚动位置" }).toBeLessThan(3);
    await page.goForward();
    await expect(page.getByRole("heading", { name: "库存详情" })).toBeVisible();
    const detailUrl = page.url();

    const profile = page.locator(".order-detail__section--profile");
    const accountField = profile.locator('[data-field-key="gameAccount"]');
    const gameTypeField = profile.locator('[data-field-key="gameType"]');
    const copy = accountField.getByRole("button", { name: /复制游戏账号/ });
    for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(viewport);
      for (const [label, value] of [["库存编号", stockNo], ["订单号", orderNo]]) {
        const copyNumber = page.getByRole("button", { name: `复制${label}`, exact: true });
        await expect(copyNumber).toHaveCSS("width", "24px");
        await expect(copyNumber).toHaveCSS("height", "24px");
        await copyNumber.tap({ trial: browserName !== "chromium" });
        if (browserName === "chromium") {
          await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(value);
        }
      }
      await expect(copy).toBeVisible();
      await expect(copy).toHaveCSS("width", "24px");
      await expect(copy).toHaveCSS("height", "24px");
      await expect(accountField).toContainText(gameAccount);
      await expect(gameTypeField).toContainText("王者荣耀");
      await expect.poll(async () => {
        const [gameType, account] = await Promise.all([gameTypeField.boundingBox(), accountField.boundingBox()]);
        return gameType && account && Math.abs(gameType.y - account.y) <= 1 && gameType.x + gameType.width <= account.x;
      }, { message: "游戏名称和账号在横竖屏双列并排，长账号可换行" }).toBe(true);
      await expect.poll(async () => {
        const box = await copy.boundingBox();
        return !!box && box.x >= 0 && box.x + box.width <= viewport.width;
      }, { message: `${viewport.width}px 下无需横滑即可复制账号` }).toBe(true);
      if (browserName === "chromium") {
        await page.evaluate(() => navigator.clipboard.writeText(""));
        await copy.tap();
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(gameAccount);
      } else {
        // WebKit 不支持授予剪贴板读取权限，记录原生写入成功后实际传入的内容。
        await page.evaluate(() => {
          const write = navigator.clipboard.writeText.bind(navigator.clipboard);
          delete document.body.dataset.copied;
          navigator.clipboard.writeText = async (text) => {
            await write(text);
            document.body.dataset.copied = text;
            delete (navigator.clipboard as Partial<Clipboard>).writeText;
          };
        });
        await copy.tap();
        await expect(page.locator("body")).toHaveAttribute("data-copied", gameAccount);
      }
    }
    await page.getByRole("button", { name: "返回库存列表" }).tap();
    await expect(search).toHaveValue(prefix);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("columnheader", { name: "入库操作人" })).toBeVisible();
    const desktopAccount = page.getByRole("cell", { name: gameAccount, exact: true });
    await expect(desktopAccount).toBeVisible();
    await desktopAccount.click();
    for (const [label, value] of [["库存编号", stockNo], ["订单号", orderNo]]) {
      const copyNumber = page.getByRole("button", { name: `复制${label}`, exact: true });
      await expect(copyNumber).toBeVisible();
      if (browserName === "chromium") {
        await copyNumber.click();
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(value);
        await expect(copyNumber).toBeVisible();
      }
    }
    const direct = await page.context().newPage();
    await direct.goto(detailUrl);
    await expect(direct.locator('.order-detail__section--profile [data-field-key="gameAccount"]')).toContainText(gameAccount);
    await expect(direct.getByRole("navigation", { name: "主导航" })).toBeHidden();
    await direct.getByRole("button", { name: "返回库存列表" }).tap();
    await expect(direct.getByRole("searchbox", { name: "搜索库存账号" })).toBeVisible();
    await expect(direct.getByRole("navigation", { name: "主导航" })).toBeVisible();
  });
});

test.describe("手机订单台账", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("订单和库存的资金明细在手机横竖屏展示摘要和流水表格", async ({ page, request, browserName }, testInfo) => {
    const gameAccount = `cashflow-mobile-${Date.now()}`;
    const created = await request.post(`${base}/orders`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: {
      order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-10-17",
      account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: gameAccount, game_type: "王者荣耀" },
      form_extra: { business_responsible_ids: [1] },
    } });
    expect(created.status(), await created.text()).toBe(201);
    const order = await created.json();
    const note = "历史导入：收购时间 2026-10-17 00:00:00，分销渠道已核对原始买入金额";
    const buy = await request.post(`${base}/orders/${order.id}/events`, {
      headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
      data: { event_type: "BUY", pool_id: await fundingAccount(request, base), amount: "4650.00", occurred_on: "2026-10-17", operator_user_ids: [1], note },
    });
    expect(buy.status(), await buy.text()).toBe(201);
    const flows = await request.get(base + "/orders/" + order.id + "/cashflow-details?scope=all&include_summary=true", { headers });
    expect(flows.ok()).toBe(true);
    const flow = (await flows.json()).items.find((item: { note: string }) => item.note === note);
    expect(flow?.flow_no).toBeTruthy();
    for (const entry of ["订单台账", "库存中心"]) {
      await test.step(entry, async () => {
        await page.setViewportSize({ width: 390, height: 844 });
        if (entry === "订单台账") {
          await page.goto(`/#/business/ledger/${order.id}`);
        } else {
          await page.goto("/#/business/inventory");
          const search = page.getByRole("searchbox", { name: "搜索库存账号" });
          await search.fill(gameAccount);
          await search.press("Enter");
          await page.getByRole("button", { name: new RegExp(order.order_no) }).tap();
        }
        const detail = page.getByRole("region", { name: entry === "订单台账" ? "订单详情" : "库存详情", exact: true });
        const summary = detail.locator(".h5-ledger-summary");
        const actions = detail.getByRole("button", { name: "操作", exact: true });
        await expect(actions).toHaveCSS("height", "36px");
        await expect(actions).toHaveCSS("font-weight", "700");
        await expect(actions).toHaveCSS("background-image", "none");
        await expect(actions).toHaveCSS("background-color", await summary.evaluate(node => getComputedStyle(node).backgroundColor));
        if (entry === "订单台账") {
          await expect(summary.locator('[data-field-key="inventory_operator"] dt')).toHaveText("入库操作人");
          await expect(summary.locator('[data-field-key="account_status"] dt')).toHaveText("库存状态");
        }
        const finance = detail.getByRole("region", { name: "资金明细" });
        const cards = finance.locator(".ui-amount-count-summary__separate > .ui-amount-count-summary__metric");
        await expect(cards).toHaveCount(4);
        await expect(cards.nth(0)).toContainText("1 笔");
        await expect(cards.nth(1)).toContainText("0 笔");
        await expect(cards.nth(2)).toContainText("4,650.00");
        await expect(cards.nth(3)).toContainText("0.00");
        const boxes = await cards.evaluateAll(nodes => nodes.map(node => {
          const { top, left, right } = node.getBoundingClientRect();
          return { top, left, right };
        }));
        const [expense, income, expenseAmount, incomeAmount] = boxes;
        expect.soft(expense.top).toBe(income.top);
        expect.soft(expenseAmount.top).toBe(incomeAmount.top);
        expect.soft(expenseAmount.top).toBeGreaterThan(expense.top);
        expect.soft(income.left).toBeGreaterThanOrEqual(expense.right);
        expect.soft(incomeAmount.left).toBeGreaterThanOrEqual(expenseAmount.right);
        const width = page.viewportSize()!.width;
        expect.soft(boxes.every(box => box.left >= 0 && box.right <= width)).toBe(true);

        const table = finance.getByRole("table", { name: "资金明细表" });
        const record = table.getByRole("row").filter({ hasText: note });
        const execution = page.getByRole("table", { name: "操作明细" });
        const readCellStyle = (cell: Element) => {
          const style = getComputedStyle(cell);
          return [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight, style.padding];
        };
        for (const viewport of [{ width: 320, height: 680 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
          await page.setViewportSize(viewport);
          for (const label of ["库存编号", "订单号"]) {
            const copy = summary.getByRole("button", { name: `复制${label}`, exact: true });
            await expect(copy).toHaveCSS("width", "24px");
            await expect.poll(() => copy.evaluate(button => {
              const text = button.previousElementSibling!.getBoundingClientRect();
              const gap = button.getBoundingClientRect().left - text.right;
              return text.height <= 24 && gap >= 0 && gap <= 4;
            }), { message: `${viewport.width}px 下${label}完整显示，复制按钮紧跟编号` }).toBe(true);
          }
          await expect.poll(async () => {
            const [button, card] = await Promise.all([actions.boundingBox(), summary.boundingBox()]);
            return button && card ? Math.round(card.y - button.y - button.height) : null;
          }).toBe(8);
          await expect.poll(() => summary.evaluate((card) => {
            const [first, second] = Array.from(card.children);
            if (!first || !second) return false;
            const left = first.getBoundingClientRect();
            const right = second.getBoundingClientRect();
            return Math.abs(left.top - right.top) <= 1 && left.right <= right.left && [first, second].every((field) => {
              const label = field.querySelector("dt")!.getBoundingClientRect();
              const value = field.querySelector("dd")!.getBoundingClientRect();
              return label.right <= value.left && value.right <= field.getBoundingClientRect().right + 1;
            });
          })).toBe(true);
          await expect(table.getByRole("columnheader")).toHaveText(["收支", "金额", "创建时间", "操作人", "收支备注"]);
          await expect(record.getByRole("cell", { name: "4,650.00" })).toBeVisible();
          await expect(record.getByRole("cell", { name: note, exact: true })).toBeVisible();
          await expect(record.getByRole("cell", { name: "支出", exact: true })).toHaveCSS("white-space", "nowrap");
          await expect(record.getByRole("button", { name: "编辑" })).toHaveCount(0);
          expect(await table.getByRole("columnheader", { name: "收支", exact: true }).evaluate(readCellStyle))
            .toEqual(await execution.getByRole("columnheader", { name: "操作分类", exact: true }).evaluate(readCellStyle));
          const scroll = await record.evaluate((row) => {
            const content = row.closest<HTMLElement>(".ant-table-content")!;
            const available = content.scrollWidth - content.clientWidth;
            content.scrollLeft = available;
            const reached = content.scrollLeft;
            content.scrollLeft = 0;
            return { available, reached, overflowX: getComputedStyle(content).overflowX };
          });
          expect(scroll.overflowX).toBe("auto");
          expect(scroll.reached).toBe(scroll.available);
          if (viewport.width <= 390) expect(scroll.available).toBeGreaterThan(0);
        }
        expect.soft(await page.evaluate(() => window.scrollX === 0 &&
          document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => localStorage.setItem("heijin-theme-mode", "black"));
        await page.reload();
        await expect(actions).toHaveCSS("color", "rgb(89, 229, 255)");
        await expect(summary).toHaveCSS("background-image", /^linear-gradient/);
        await expect(detail.getByText("正在加载字段配置…", { exact: true })).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath(`tech-black-${entry === "订单台账" ? "order" : "stock"}-detail.png`), animations: "disabled" });
        await page.evaluate(() => localStorage.setItem("heijin-theme-mode", "light"));
        await page.reload();
      });
    }
    if (browserName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/#/funds");
    await page.getByRole("tab", { name: "资金明细" }).click();
    const panel = page.getByRole("tabpanel", { name: "资金明细" });
    await panel.getByRole("button", { name: /^筛选/ }).tap();
    await panel.getByRole("button", { name: "全部", exact: true }).tap();
    await panel.getByRole("button", { name: /^筛选/ }).tap();
    const search = panel.getByRole("searchbox", { name: "流水搜索" });
    await search.fill(flow.flow_no);
    await search.press("Enter");
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      // 流水号可以搜索，手机端在展开后才显示可复制的编号。
      const record = panel.locator(".ant-table-row").filter({ hasText: width === 390 ? order.order_no : flow.flow_no });
      await expect(record).toBeVisible();
      await expect(panel.getByRole("button", { name: "复制流水号", exact: true })).toHaveCount(0);
      await record.getByRole("button", { name: /expand|展开/i }).click();
      await expect(panel.getByText(flow.flow_no, { exact: true }).last()).toBeVisible();
      for (const [label, value] of [["流水号", flow.flow_no], ["关联订单号", order.order_no]]) {
        const copy = panel.getByRole("button", { name: "复制" + label, exact: true });
        await expect(copy).toHaveCSS("width", "24px");
        if (browserName === "chromium") {
          await page.evaluate(() => navigator.clipboard.writeText(""));
          await copy.click();
          await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(value);
        }
      }
      await record.getByRole("button", { expanded: true }).click();
    }
  });

  test("横竖屏滚动订单详情时可直接保存修改", async ({ page, request }) => {
    const gameAccount = `ledger-mobile-${Date.now()}`;
    const created = await request.post(`${base}/orders`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: {
      order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-10-17",
      account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: gameAccount, game_type: "王者荣耀" },
      form_extra: { business_responsible_ids: [1] },
    } });
    expect(created.status(), await created.text()).toBe(201);
    const order = await created.json();
    const bought = await request.post(`${base}/orders/${order.id}/events`, {
      headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
      data: { event_type: "BUY", pool_id: await fundingAccount(request, base), amount: "100.00", occurred_on: "2026-10-17", operator_user_ids: [1] },
    });
    expect(bought.status(), await bought.text()).toBe(201);
    await page.goto("/#/business/ledger");
    await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
    await page.getByLabel("订单列表").getByRole("button", { name: new RegExp(order.order_no) }).tap();
    const detail = page.getByRole("tabpanel", { name: "订单台账" });
    const actions = detail.getByRole("button", { name: "操作", exact: true });
    await page.setViewportSize({ width: 320, height: 568 });
    await actions.tap();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "售出", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "寄售（上架）", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "描述", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "作图", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "运营", exact: true })).toHaveCount(0);
    await menu.getByRole("menuitem", { name: "编辑", exact: true }).tap();
    const editor = detail.locator(".order-detail--editing");
    const save = page.getByRole("button", { name: "保存修改" });
    await expect(editor).toBeVisible();
    const account = editor.getByRole("textbox", { name: /编辑游戏账号/ });
    await expect(account).toHaveValue(gameAccount);
    await expect.poll(async () => {
      const [field, header, footer] = await Promise.all([
        account.boundingBox(), page.getByRole("banner").boundingBox(), page.locator(".order-detail__h5-footer").boundingBox(),
      ]);
      return field && header && footer && field.y >= header.y + header.height && field.y + field.height <= footer.y;
    }, { message: "从操作菜单进入编辑，即可在顶栏和保存条之间看到完整的游戏账号输入框", timeout: 3000 }).toBe(true);
    const owner = editor.getByRole("textbox", { name: "编辑手机号绑定人" });
    await owner.fill("台账编辑人员");
    const fieldSize = await account.evaluate(input => getComputedStyle(input).fontSize);
    for (const name of ["运营信息", "资金明细表", "操作明细"]) {
      const table = editor.getByRole("table", { name, exact: true });
      await expect(table).toBeVisible();
      await expect(table.getByRole("cell").first()).toHaveCSS("font-size", fieldSize);
      await expect.poll(() => table.evaluate(node => {
        const box = node.closest<HTMLElement>(".ant-table-content")!;
        box.scrollLeft = box.scrollWidth;
        const right = box.scrollLeft;
        box.scrollLeft = 0;
        return right > 0 && Math.abs(right + box.clientWidth - box.scrollWidth) <= 1;
      }), { message: `${name} 可滑至末列` }).toBe(true);
    }
    const amount = editor.getByLabel(/编辑执行金额/).first();
    const finance = editor.getByRole("table", { name: "资金明细表" });
    const flowAmount = finance.getByLabel(/^编辑金额 /);
    await expect(finance.getByRole("columnheader")).toHaveText(["收支", "金额", "创建时间", "操作人", "收支备注"]);
    await expect(flowAmount).toHaveValue("100.00");
    for (const money of [flowAmount, amount]) {
      const box = money.locator("..");
      const unitSize = await box.locator(".ant-input-suffix").evaluate(node => parseFloat(getComputedStyle(node).fontSize));
      expect(unitSize).toBeLessThan(parseFloat(fieldSize));
      expect((await box.boundingBox())!.width).toBeLessThan(100);
    }
    await flowAmount.fill("1234567890123456.78");
    await expect(amount).toHaveValue("1234567890123456.78");
    for (const money of [flowAmount, amount]) {
      expect(await money.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    }
    await flowAmount.fill("112.50");
    await expect(amount).toHaveValue("112.50");
    await amount.fill("123.45");
    await expect(flowAmount).toHaveValue("123.45");
    const flowTime = finance.getByLabel(/^编辑创建时间 /);
    const actionTime = editor.getByLabel(/编辑执行时间 回收入库/);
    await flowTime.fill("2026-10-17 11:15");
    await flowTime.press("Enter");
    await expect(actionTime).toHaveValue("2026-10-17 11:15");
    await actionTime.fill("2026-10-17 12:30");
    await actionTime.press("Enter");
    await expect(flowTime).toHaveValue("2026-10-17 12:30");
    await expect(amount).toHaveCSS("font-size", fieldSize);
    await expect(editor.getByLabel(/编辑执行时间/).first()).toHaveCSS("font-size", fieldSize);
    await amount.fill("");
    await editor.locator("summary").filter({ hasText: "运营信息" }).tap();
    await editor.locator("summary").filter({ hasText: "操作明细" }).tap();
    await expect(amount).toBeHidden();
    await save.tap();
    await expect(editor.getByRole("table", { name: "操作明细" }).getByText("请输入金额", { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(editor.locator(".order-detail__section--operation details")).toHaveJSProperty("open", false);
    await expect(owner).toHaveValue("台账编辑人员");
    await amount.fill("123.45");
    for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(viewport);
      await expect(page.getByRole("navigation", { name: "主导航" })).toBeHidden();
      let startY = 0;
      for (const edge of ["start", "end"] as const) {
        await editor.evaluate((node, block) => node.scrollIntoView({ block, behavior: "instant" }), edge);
        const editorY = (await editor.boundingBox())!.y;
        if (edge === "start") startY = editorY;
        else expect(startY - editorY).toBeGreaterThan(20);
        await expect(save).toBeInViewport({ ratio: 1 });
        await expect.poll(async () => {
          const button = await save.boundingBox();
          return button && button.width > viewport.width * 0.7
            && Math.abs(viewport.height - button.y - button.height) <= 8;
        }).toBe(true);
      }
    }
    const saved = page.waitForRequest(r => r.method() === "PATCH" && r.url().endsWith(`/orders/${order.id}/execution-edit`));
    await save.tap();
    expect((await saved).postDataJSON()).toMatchObject({ events: [{ amount: "123.45", expected_amount: "100.00", occurred_at: "2026-10-17T12:30:00" }], cashflows: [] });
    await expect(editor).toHaveCount(0);
    await expect(detail.getByText("台账编辑人员", { exact: true })).toBeVisible();
    for (const name of ["资金明细表", "操作明细"]) {
      await expect(detail.getByRole("table", { name, exact: true })).toContainText("123.45");
      await expect(detail.getByRole("table", { name, exact: true })).toContainText("2026-10-17 12:30");
    }
    await page.reload();
    const accountCell = detail.locator('.order-detail__section--profile [data-field-key="gameAccount"]');
    await expect(accountCell.getByText(gameAccount, { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await actions.tap();
    await menu.getByRole("menuitem", { name: "资金收支", exact: true }).tap();
    const cashflow = page.getByRole("dialog", { name: /资金收支/ });
    const manualSummary = cashflow.locator(".ui-amount-count-summary__cards");
    for (const direction of ["expense", "income"]) {
      await expect(manualSummary.locator(`[data-direction="${direction}"] .ui-amount-count-summary__count`)).toHaveText(/^0\D*$/);
    }
    const saveCashflow = cashflow.getByRole("button", { name: /^保\s*存$/ });
    await expect(saveCashflow).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => {
      const [primary, dialog] = await Promise.all([saveCashflow.boundingBox(), cashflow.boundingBox()]);
      return primary && dialog && primary.width > dialog.width * 0.6;
    }).toBe(true);
    await cashflow.getByRole("button", { name: "Close" }).tap();
    await expect(cashflow).toHaveCount(0);
  });

  test("直达已售订单时从顶栏下方打开操作，资金和分润在前、取消在末尾", async ({ page, request }) => {
    const tradeDate = "2026-10-17";
    const created = await request.post(`${base}/orders`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: {
      order_type: "HS", ...orderParticipant("HS"), trade_date: tradeDate,
      account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `ledger-menu-${Date.now()}`, game_type: "王者荣耀" },
      form_extra: { business_responsible_ids: [1], sell_delivery_responsible_ids: [1] },
    } });
    expect(created.status(), await created.text()).toBe(201);
    const order = await created.json();
    const pool_id = await fundingAccount(request, base);
    for (const [event_type, amount] of [["BUY", "100"], ["SELL", "300"]]) {
      const event = await request.post(`${base}/orders/${order.id}/events`, {
        headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
        data: { event_type, amount, pool_id, occurred_on: tradeDate, operator_user_ids: [1] },
      });
      expect(event.status(), await event.text()).toBe(201);
    }
    await page.goto(`/#/business/ledger/${order.id}`);
    const detail = page.getByRole("tabpanel", { name: "订单台账" });
    const header = page.locator(".topbar");
    await expect(header.getByRole("heading", { name: "订单详情" })).toBeInViewport();
    const summary = detail.locator(".h5-ledger-summary");
    await expect(summary.locator("dt")).toHaveText(["库存编号", "订单号", "客户", "入库时间", "入库操作人", "成本",
      "在手时间", "业务模式", "业务类型", "订单状态", "售卖时间", "售卖金额", "售出操作人", "库存状态", "分润状态"]);
    await expect.poll(() => summary.evaluate((card) => {
      const stock = card.querySelector('[data-field-key="account_status"]')!.getBoundingClientRect();
      const allocation = card.querySelector('[data-field-key="allocation_status"]')!.getBoundingClientRect();
      return Math.abs(stock.top - allocation.top) <= 1 && stock.right <= allocation.left;
    })).toBe(true);
    await expect(summary.locator('[data-field-key="sale_amount"] dd')).toContainText("300.00");
    await expect(detail.locator('[data-field-key="operation_operator"]')).toHaveCount(0);
    const actions = detail.getByRole("button", { name: "操作", exact: true });
    await expect(actions).toBeInViewport();
    const heading = (await header.boundingBox())!;
    const button = (await actions.boundingBox())!;
    expect(button.x).toBeGreaterThan(heading.width / 2);
    expect(button.y).toBeGreaterThanOrEqual(heading.y + heading.height);
    await expect(detail.getByRole("button", { name: "资金收支", exact: true })).toHaveCount(0);
    await actions.tap();
    const menu = page.getByRole("menu");
    const items = menu.getByRole("menuitem");
    await expect(items.nth(0)).toHaveText("资金收支");
    await expect(items.nth(1)).toHaveText("分润配置");
    await expect(items.last()).toHaveText("取消");
    await expect(menu.getByRole("separator")).toBeVisible();
    await expect(items.last()).toHaveClass(/ant-dropdown-menu-item-danger/);
    await expect(menu.getByRole("menuitem", { name: "售出", exact: true })).toHaveCount(0);
    await items.nth(1).tap();
    await expect(page.getByRole("dialog", { name: `分润 · ${order.order_no}` })).toBeVisible();
  });
});

test.describe(() => {
test.use({ serviceWorkers: "block" });
test("已交付分期订单可从页面登记退款，手机操作随分期结清状态更新", async ({ page, request }) => {
  const created = await request.post(`${base}/orders`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: {
    order_type: "HS", ...orderParticipant("HS"), trade_date: "2026-10-17",
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `e2e-refund-${Date.now()}`, game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1] },
  } });
  expect(created.status()).toBe(201);
  const order = await created.json();
  const buyEvent = await request.post(`${base}/orders/${order.id}/events`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: { event_type: "BUY", pool_id: await fundingAccount(request, base), amount: "100", occurred_on: "2026-10-17" } });
  expect(buyEvent.status()).toBe(201);
  const installment = await request.post(`${base}/installments/stock-sale`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: { order_id: order.id, principal: "100", down_payment: "0", periods: 1, per_period: "100", first_due_on: "2026-10-17", paid_on: "2026-10-17" } });
  expect(installment.status()).toBe(201);
  const contract = await installment.json();
  const desktop = { width: 1440, height: 900 };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/#/business/ledger/${order.id}`);
  const actions = page.getByRole("button", { name: "操作", exact: true });
  const menu = page.getByRole("menu");
  await actions.click();
  await expect(menu.getByRole("menuitem", { name: "资金收支", exact: true })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "售出", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "分润配置", exact: true, disabled: false })).toHaveCount(0);
  const pools = await (await request.get(`${base}/pools`, { headers })).json();
  const receiptPool = pools.find((pool: { status: string }) => pool.status === "ACTIVE");
  expect(receiptPool).toBeTruthy();
  const payment = await request.post(`${base}/installments/${contract.id}/payments`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: { amount: "100", paid_on: "2026-10-17", period_no: 1, pool_id: receiptPool.id, operator_user_ids: [1] } });
  expect(payment.status()).toBe(200);
  await page.reload();
  await actions.click();
  await expect(menu.getByRole("menuitem", { name: "分润配置", exact: true })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "售出", exact: true })).toHaveCount(0);
  const delivered = await request.post(`${base}/installments/${contract.id}/deliver`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: { delivered_on: "2026-10-17", note: "联调交付凭证" } });
  expect(delivered.status()).toBe(200);
  await page.setViewportSize(desktop);
  await page.goto("/");
  await navItem(page, "业务中心").click();
  // 业务中心默认落 URL 指定的 Tab（导航进来是 #/business/inventory 库存中心），
  // 「搜索订单」只在「订单台账」面板内，必须先切 Tab。
  await page.getByRole("tab", { name: "订单台账" }).click();
  await page.getByLabel("搜索订单").fill(order.order_no);
  const row = page.getByRole("row").filter({ hasText: order.order_no }).first();
  await page.route("**/api/order-form-fields?*order_type_code=REFUND*", route => route.fulfill({ status: 503, json: { detail: "配置暂不可用" } }));
  await chooseLedgerAction(row, "资金收支");
  const modal = page.getByRole("dialog", { name: /资金收支/ });
  await expect(modal.getByText(/字段配置加载失败/)).toBeVisible();
  await expect(modal.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
  await page.unroute("**/api/order-form-fields?*order_type_code=REFUND*");
  await modal.getByRole("button", { name: "重新加载" }).click();
  await expect(modal.getByRole("button", { name: "保存", exact: true })).toBeEnabled();
  // 退款作为订单资金明细登记，不产生 REFUND 业务事件。
  await modal.getByPlaceholder("请输入资金金额").fill("30");
  await modal.getByPlaceholder("请输入收支备注").fill("联调退款");
  await modal.locator('.ant-form-item:has(.ant-form-item-label:has-text("资金账户")) .ant-select-selector').click();
  await page.getByTitle("投资款荷包", { exact: true }).last().click();
  // 提交走订单资金明细接口（POST /orders/{id}/cashflows），不再 POST /orders/{id}/events。
  const response = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/cashflows`) && r.request().method() === "POST");
  await modal.getByRole("button", { name: "保存", exact: true }).click();
  expect((await response).status()).toBe(201);
  // 断言口径：订单下新增一笔支出（OUT）资金明细，金额 30、原因 OTHER（响应为 { items } 信封）。
  const flows = (await (await request.get(`${base}/cashflows?order_id=${order.id}`, { headers })).json()) as {
    items: Array<{ direction: string; amount: string; category: string; note?: string | null }>;
  };
  const refundFlow = flows.items.find(
    (flow) => flow.direction === "OUT" && Number(flow.amount) === 30 && flow.category === "OTHER",
  );
  expect(refundFlow, "订单下应有一笔 30 元支出资金明细").toBeTruthy();
  expect(refundFlow!.note).toBe("联调退款");
});
});

test.describe.serial("重写入用例（串行隔离）", () => {
  async function verifyConsignmentRefundAndResale(page: Page, request: APIRequestContext, refundAmount: "80" | "200") {
    const gameAccount = `e2e-sale-rebate-${Date.now()}`;
    const game = `代挂游戏-${Date.now()}`;
    const platform = `寄售平台-${Date.now()}`;
    expect((await request.post(`${base}/option-sets/INTERMEDIARY_PLATFORM/items`, { headers, data: { label: platform } })).status()).toBe(201);
    const configured = await request.post(`${base}/game-types`, {
      headers, data: { name: game, channel_regions: [{ label: "测试区" }] },
    });
    expect(configured.status()).toBe(201);
    await page.goto("/");
    await page.getByRole("button", { name: /^代挂/ }).click();
    const createModal = page.getByRole("dialog");
    await fillOrderAccount(page, createModal, game, gameAccount);
    await createModal.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
    await expect(createModal.getByLabel("账号密码")).toHaveValue("E2E-pass");
    await selectParty(page, request, createModal, "customer", `委托客户-${Date.now()}`);
    await expect(createModal.getByLabel("账号密码")).toHaveValue("E2E-pass");
    const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/orders" && r.request().method() === "POST");
    await createModal.getByRole("button", { name: "创建订单" }).click();
    const sourceOrder = await created;
    expect(sourceOrder.status(), await sourceOrder.text()).toBe(201);
    const order = await sourceOrder.json();
    await page.goto("/");
    await navItem(page, "业务中心").click();
    await page.getByRole("tab", { name: "库存中心" }).click();
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
    // 搜索为子串匹配：e2e_consignment_1 会同时命中 _1/_10/_11/_12，故必须用「精确单元格文本」
    // 定位目标行，否则 .first() 会点进按最新排序的 _12 等误匹配行。
    const targetRow = page
      .getByRole("row")
      .filter({ has: page.getByText(gameAccount, { exact: true }) })
      .first();
    await targetRow.getByRole("button", { name: "运营" }).click();
    await page.getByRole("menuitem", { name: "寄售（上架）" }).click();
    const listing = page.getByRole("dialog", { name: "登记寄售" });
    await listing.getByRole("combobox", { name: "寄售平台" }).click();
    await page.getByTitle(platform, { exact: true }).last().click();
    await listing.getByLabel("寄售价格").fill("300");
    const listed = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/events`) && r.request().method() === "POST");
    await listing.getByRole("button", { name: "确认上架" }).click();
    expect((await listed).status()).toBe(201);
    await expect(listing).toBeHidden();
    await expect(targetRow).toBeVisible();
    const active = await (await request.get(`${base}/orders/${order.id}/execution-detail`, { headers })).json();
    expect(active.orders[0].active_consignments).toHaveLength(1);
    expect((await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json()).items).toHaveLength(0);
    await targetRow.getByRole("button", { name: "运营" }).click();
    await page.getByRole("menuitem", { name: "下架", exact: true }).click();
    const offsale = page.getByRole("dialog", { name: "下架" });
    await offsale.getByRole("combobox", { name: "下架平台" }).click();
    await page.getByTitle(new RegExp(platform)).last().click();
    await offsale.getByRole("button", { name: "确认下架" }).click();
    await expect(offsale.getByText("请填写下架原因")).toBeVisible();
    const unchanged = await (await request.get(`${base}/orders/${order.id}/execution-detail`, { headers })).json();
    expect(unchanged.orders[0].active_consignments).toHaveLength(1);
    await offsale.getByLabel("下架原因").fill("平台调整，暂时下架");
    const unlisted = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/events`) && r.request().method() === "POST");
    await offsale.getByRole("button", { name: "确认下架" }).click();
    expect((await unlisted).status()).toBe(201);
    await expect(offsale).toBeHidden();
    await expect(targetRow).toBeVisible();
    const inactive = await (await request.get(`${base}/orders/${order.id}/execution-detail`, { headers })).json();
    expect(inactive.orders[0].active_consignments).toHaveLength(0);
    expect((await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json()).items).toHaveLength(0);
    await targetRow.getByRole("button", { name: "售出" }).click();
    // 代挂账号的售出弹窗标题为「售出代挂账号」（非回收/提号的「售出回收/提号账号」），用正则匹配。
    const saleModal = page.getByRole("dialog", { name: /售出.*账号/ });
    await expect(saleModal.getByText("分期付款", { exact: true })).toHaveCount(0);
    // 先满足首付账户校验，才能覆盖代挂订单禁止分期的业务规则。
    const pools = await (await request.get(`${base}/pools`, { headers })).json();
    const receiptPool = pools.find((pool: { status: string }) => pool.status === "ACTIVE");
    expect(receiptPool).toBeTruthy();
    const rejectedInstallment = await request.post(`${base}/installments/stock-sale`, {
      headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
      data: { order_id: order.id, contract_type: "STOCK_SALE", principal: "200", down_payment: "50", pool_id: receiptPool.id,
        periods: 1, per_period: "150", first_due_on: "2027-01-01", paid_on: "2026-12-01" },
    });
    expect(rejectedInstallment.status()).toBe(422);
    expect(await rejectedInstallment.text()).toContain("代挂售出仅全款，不提供分期出售");
    const contracts = await (await request.get(`${base}/installments`, { headers })).json();
    expect(contracts.items.filter((item: { order_id: number }) => item.order_id === order.id)).toHaveLength(0);
    const rejectedOrder = await (await request.get(`${base}/orders/${order.id}`, { headers })).json();
    expect(rejectedOrder.status).toBe("ACTIVE");
    expect(rejectedOrder.events.filter((event: { event_type: string }) => event.event_type === "SELL")).toHaveLength(0);
    expect((await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json()).items).toHaveLength(0);
    await expect(targetRow).toBeVisible();

    // 后端按委托方昵称复用或建立客户并关联原订单。
    const buyerName = `E2E买家-${Date.now()}`;
    await selectParty(page, request, saleModal, "customer", buyerName);
    const employees = await (await request.get(`${base}/users/options`, { headers })).json();
    const operator = employees.find((employee: { is_active: boolean }) => employee.is_active);
    expect(operator).toBeTruthy();
    const saleOperator = saleModal.locator('.ant-form-item:has(.ant-form-item-label:has-text("售出操作人"))');
    if (await saleOperator.getByTitle(operator.display_name, { exact: true }).count() === 0) {
      await saleOperator.locator('.ant-select-selector').click();
      await page.getByTitle(operator.display_name, { exact: true }).last().click();
    }
    await saleModal.getByRole("heading", { name: "委托方信息" }).click();
    await expect(page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")).toHaveCount(0);

    const commission = saleModal.locator("input[id$=_amount]:not([id$=_sale_amount])");
    await saleModal.getByLabel("售出金额（仅记录）").fill("1000");
    await commission.fill("-1");

    await saleModal
      .locator('.ant-form-item:has(.ant-form-item-label:has-text("资金账户"))')
      .locator(".ant-select-selector")
      .click();
    await page.getByTitle("投资款荷包", { exact: true }).last().click();

    await commission.fill("0");
    await saleModal.getByRole("button", { name: "确认售出" }).click();
    await expect(saleModal.getByText("利润必须大于 0")).toBeVisible();
    const zeroRejected = await (await request.get(`${base}/orders/${order.id}`, { headers })).json();
    expect(zeroRejected.status).toBe("ACTIVE");
    expect(zeroRejected.events.filter((event: { event_type: string }) => event.event_type === "SELL")).toHaveLength(0);
    expect((await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json()).items).toHaveLength(0);
    await commission.fill("-1");
    await saleModal.getByRole("button", { name: "确认售出" }).click();
    await expect(saleModal.getByText("利润不能为负数")).toBeVisible();
    const rejected = await (await request.get(`${base}/orders/${order.id}`, { headers })).json();
    expect(rejected.status).toBe("ACTIVE");
    expect(rejected.events.filter((event: { event_type: string }) => event.event_type === "SELL")).toHaveLength(0);
    expect((await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json()).items).toHaveLength(0);
    await expect(targetRow).toBeAttached();
    await commission.fill("200");

    // 售出已保存但回执丢失时，页面重试须沿用原请求键。
    const saleKeys: Array<string | null> = [];
    let savedSale = false;
    await page.route(url => url.pathname === `/api/orders/${order.id}/stock-sale`, async route => {
      if (route.request().method() !== "POST") return route.fallback();
      saleKeys.push(await route.request().headerValue("idempotency-key"));
      const response = await route.fetch();
      if (!savedSale && response.status() === 201) {
        savedSale = true;
        return route.abort("timedout");
      }
      return route.fulfill({ response });
    });
    await saleModal.getByRole("button", { name: "确认售出" }).click();
    await expect(saleModal.locator(".ui-error-banner")).toBeVisible();
    expect(savedSale).toBe(true);
    await saleModal.getByRole("button", { name: "确认售出" }).click();
    await expect(saleModal).toBeHidden();
    expect(saleKeys).toHaveLength(2);
    expect(saleKeys[0]).toBeTruthy();
    expect(saleKeys[1]).toBe(saleKeys[0]);
    const detail = await (await request.get(`${base}/orders/${order.id}`, { headers })).json();
    // 库存统一口径：代挂（CONSIGNMENT）售出映射为 DG 订单类型。
    expect(detail.order_type).toBe("DG");
    const sell = detail.events.find((e: { event_type: string }) => e.event_type === "SELL");
    expect(sell.operator_user_ids).toContain(operator.id);
    expect(Number(sell.form_extra.sale_amount)).toBe(1000);
    expect(detail.events.filter((e: { event_type: string }) => e.event_type === "SELL")).toHaveLength(1);
    const saleFlows = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json();
    expect(saleFlows.items.map((flow: { direction: string; amount: string }) => [flow.direction, flow.amount])).toEqual([["IN", "200.00"]]);
    // 售出→返点建链：DG 订单可建 SELL 类型返点（rebates.py 要求 order_type==DG）。
    await page.goto("/#/business/ledger");
    await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
    await page.getByRole("button", { name: "执行订单搜索" }).click();
    const ledgerRow = page.getByRole("row").filter({ hasText: order.order_no }).first();
    await expect(ledgerRow).toContainText("1,000.00");
    await chooseLedgerAction(ledgerRow, "返点");
    const rebate = page.getByRole("dialog", { name: "登记返点" });
    await rebate.getByLabel("返点金额").fill("100");
    // 同时中断核单响应，验证手动重试沿用原草稿。
    await page.route("**/api/rebates/confirmation", route => route.abort("timedout"), { times: 1 });
    const rebateKeys: Array<string | null> = [];
    let savedRebate: { source_order_id: number; rebate_type: string; amount: string } | undefined;
    await page.route(url => url.pathname === "/api/rebates", async route => {
      if (route.request().method() !== "POST") return route.fallback();
      rebateKeys.push(await route.request().headerValue("idempotency-key"));
      const response = await route.fetch();
      if (!savedRebate && response.status() === 201) {
        savedRebate = await response.json();
        return route.abort("timedout");
      }
      return route.fulfill({ response });
    });
    await rebate.getByRole("button", { name: "确认登记" }).click();
    await expect(rebate.locator(".ui-error-banner")).toBeVisible();
    expect(savedRebate).toMatchObject({ source_order_id: order.id, rebate_type: "SELL", amount: "100.00" });
    await rebate.getByRole("button", { name: "确认登记" }).click();
    await expect(rebate).toBeHidden();
    expect(rebateKeys).toHaveLength(2);
    expect(rebateKeys[0]).toBeTruthy();
    expect(rebateKeys[1]).toBe(rebateKeys[0]);
    // 口径变更：返点结算模型已重构——DG 代挂沿用统一 SELL 事件登记卖出金额与利润，
    // 不再有独立「登记结算」流程，也不再生成 REBATE_FEE 手续费分录
    // （后端 /rebates/{id}/settlements 端点与 REBATE_FEE 类别均已移除）。
    // 返点收入在资金明细中随关联订单流水展示。
    await navItem(page, "资金中心").click();
    await page.getByRole("tab", { name: "资金明细" }).click();
    await page.getByRole("button", { name: "全部" }).click();
    await page.getByRole("searchbox", { name: "流水搜索" }).fill(detail.order_no);
    await page.getByRole("searchbox", { name: "流水搜索" }).press("Enter");
    const financeRows = page.getByRole("row").filter({ hasText: detail.order_no });
    await expect(financeRows).toHaveCount(2);
    await expect(financeRows.filter({ hasText: "返点" }).getByRole("cell", { name: "100.00", exact: true })).toBeVisible();
    await expect(financeRows.getByRole("cell", { name: "200.00", exact: true })).toBeVisible();
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "业务分析" }).click();
    await page.getByRole("tab", { name: "订单利润" }).click();
    const reportRow = page.getByRole("row").filter({ hasText: detail.order_no });
    await expect(reportRow).toBeVisible();
    await expect(reportRow.getByRole("cell", { name: "300.00", exact: true })).toHaveCount(2);
    await expect(reportRow.getByRole("cell", { name: "100.00", exact: true })).toBeVisible();

    // 退款回库后保留已确认返点，重新售出按同一订单的全部实际流水计算。
    await page.goto("/#/business/ledger");
    await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
    await page.getByRole("button", { name: "执行订单搜索" }).click();
    const refundLedgerRow = page.getByRole("row").filter({ hasText: order.order_no }).first();
    await refundLedgerRow.getByRole("button", { name: "分润配置" }).click();
    const allocation = page.getByRole("dialog", { name: `分润 · ${order.order_no}` });
    const allocationView = await (await request.get(`${base}/orders/${order.id}/profit-allocations`, { headers })).json();
    expect(Number(allocationView.order_profit)).toBe(300);
    await allocation.getByLabel("比例").nth(1).fill((100 - Number(allocationView.company_rate)).toFixed(2));
    const allocated = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/profit-allocations`) && r.request().method() === "PUT");
    await allocation.locator(".ant-modal-footer .ant-btn-primary").click();
    expect((await allocated).status()).toBe(200);
    await expect(allocation).toBeHidden();
    await chooseLedgerAction(refundLedgerRow, "取消");
    const cancellation = page.getByRole("dialog", { name: `取消 · ${order.order_no}` });
    await cancellation.getByLabel("取消原因").fill("客户退款后回库");
    const flowsBeforeRejection = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json();
    await cancellation.getByLabel("退款金额").fill("250");
    await cancellation.getByRole("button", { name: "确认取消" }).click();
    await expect(cancellation.getByText("退款金额不能超过 ¥200.00")).toBeVisible();
    const rejectedCancellation = await (await request.get(`${base}/orders/${order.id}`, { headers })).json();
    expect(rejectedCancellation.status).toBe("COMPLETED");
    expect(rejectedCancellation.events.filter((event: { event_type: string }) => event.event_type === "CANCEL")).toHaveLength(0);
    const flowsAfterRejection = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json();
    expect(flowsAfterRejection.items).toHaveLength(2);
    expect(flowsAfterRejection.items).toEqual(flowsBeforeRejection.items);
    await cancellation.getByLabel("退款金额").fill(refundAmount);
    await cancellation.getByLabel("付款账户").locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]").locator(".ant-select-selector").click();
    await page.getByTitle("利润荷包", { exact: true }).last().click();
    await cancellation.getByRole("button", { name: "确认取消" }).click();
    await expect(cancellation.getByText("退款必须使用原交易的资金账户")).toBeVisible();
    expect((await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json()).items).toEqual(flowsBeforeRejection.items);
    await cancellation.getByLabel("付款账户").locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]").locator(".ant-select-selector").click();
    await page.getByTitle("投资款荷包", { exact: true }).last().click();
    const cancelled = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/events`) && r.request().method() === "POST");
    await cancellation.getByRole("button", { name: "确认取消" }).click();
    expect((await cancelled).status()).toBe(201);
    await page.goto("/#/workbench");
    await page.getByRole("tab", { name: "售出消息" }).click();
    const historicalNotice = page.locator(".notification__button").filter({ hasText: order.order_no }).filter({ hasText: "分润已配置" }).first();
    await expect(historicalNotice).toContainText("订单售出完成后才能配置分润");
    await historicalNotice.click();
    const noticeDetail = page.getByRole("dialog", { name: "订单分润通知详情" });
    await expect(noticeDetail).toContainText("订单售出完成后才能配置分润");
    await noticeDetail.getByRole("button", { name: "Close" }).click();
    await page.goto("/#/business/inventory");
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
    await expect(targetRow).toBeVisible();
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "业务分析" }).click();
    await page.getByRole("tab", { name: "订单利润" }).click();
    await page.getByRole("button", { name: "全部", exact: true }).click();
    await expect(reportRow).toHaveCount(0);
    await page.getByRole("tab", { name: "人员业绩" }).click();
    await page.getByRole("tab", { name: "分润对账" }).click();
    await page.getByText("全员分润", { exact: true }).click();
    await expect(page.getByRole("row").filter({ hasText: order.order_no })).toHaveCount(0);
    await page.goto("/#/business/inventory");
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
    await targetRow.getByRole("button", { name: "售出" }).click();
    const resale = page.getByRole("dialog", { name: "售出代挂账号" });
    await selectParty(page, request, resale, "customer", buyerName);
    await resale.getByLabel("售出金额（仅记录）").fill("1500");
    await resale.locator("input[id$=_amount]:not([id$=_sale_amount])").fill("300");
    const resold = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/stock-sale`) && r.request().method() === "POST");
    await resale.getByRole("button", { name: "确认售出" }).click();
    expect((await resold).status()).toBe(201);
    await page.goto("/#/business/ledger");
    await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
    await page.getByRole("button", { name: "执行订单搜索" }).click();
    await expect(ledgerRow).toContainText("1,500.00");
    await page.goto("/#/funds");
    await page.getByRole("tab", { name: "资金明细" }).click();
    await page.getByRole("button", { name: "全部" }).click();
    const search = page.getByRole("searchbox", { name: "流水搜索" });
    await search.fill(order.order_no);
    await search.press("Enter");
    await expect(financeRows).toHaveCount(4);
    for (const amount of ["100.00", "300.00"]) {
      await expect(financeRows.getByRole("cell", { name: amount, exact: true })).toBeVisible();
    }
    await expect(financeRows.getByRole("cell", { name: "200.00", exact: true })).toHaveCount(refundAmount === "200" ? 2 : 1);
    if (refundAmount === "80") await expect(financeRows.getByRole("cell", { name: "80.00", exact: true })).toBeVisible();
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "业务分析" }).click();
    await page.getByRole("tab", { name: "订单利润" }).click();
    for (const amount of ["600.00", "100.00", refundAmount === "80" ? "80.00" : "200.00", refundAmount === "80" ? "520.00" : "400.00"]) {
      await expect(reportRow.getByRole("cell", { name: amount, exact: true })).toBeVisible();
    }
    await page.getByRole("tab", { name: "人员业绩" }).click();
    await page.getByRole("tab", { name: "分润对账" }).click();
    await page.getByText("全员分润", { exact: true }).click();
    await expect(page.getByRole("row").filter({ hasText: order.order_no }).first()).toContainText(refundAmount === "80" ? "520.00" : "400.00");
    await page.getByRole("tab", { name: "业务分析" }).click();
    await page.getByRole("tab", { name: "订单利润" }).click();
    return reportRow;
  }

  test("页面售出绑定操作人，返点登记后在返点明细可见", async ({ page, request }) => {
    test.setTimeout(120000);
    const profit = await verifyConsignmentRefundAndResale(page, request, "80");
    await expect(profit.getByRole("cell", { name: "520.00", exact: true })).toBeVisible();
  });

  test("代挂全额退款回库再售并保留返点", async ({ page, request }) => {
    test.setTimeout(120000);
    const profit = await verifyConsignmentRefundAndResale(page, request, "200");
    await expect(profit.getByRole("cell", { name: "400.00", exact: true })).toBeVisible();
  });
});

test("代挂在平台上架并登记返点后从本系统出库", async ({ page, request }) => {
  const suffix = Date.now();
  const gameAccount = `dg-system-offsale-${suffix}`;
  const game = `代挂出库游戏-${suffix}`;
  const platform = `代挂出库平台-${suffix}`;
  expect((await request.post(`${base}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } })).status()).toBe(201);
  expect((await request.post(`${base}/option-sets/INTERMEDIARY_PLATFORM/items`, { headers, data: { label: platform } })).status()).toBe(201);
  await page.goto("/");
  await page.getByRole("button", { name: /^代挂/ }).click();
  const create = page.getByRole("dialog");
  await fillOrderAccount(page, create, game, gameAccount);
  await create.locator(".ant-select:has(#channel_region) .ant-select-selector").click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).click();
  await selectParty(page, request, create, "customer", `代挂客户-${suffix}`);
  const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/orders" && r.request().method() === "POST");
  await create.getByRole("button", { name: "创建订单" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const order = await response.json();
  await page.goto("/#/business/inventory");
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  const row = page.getByRole("row").filter({ has: page.getByText(gameAccount, { exact: true }) });
  await row.getByRole("button", { name: "运营" }).click();
  await page.route(`**/api/orders/${order.id}/execution-detail*`, route => route.fulfill({ status: 503, json: { detail: "上架记录不可用" } }));
  await page.getByRole("menuitem", { name: "寄售（上架）" }).click();
  const listing = page.getByRole("dialog", { name: "登记寄售" });
  await expect(listing.getByRole("alert")).toHaveCount(1);
  await expect(listing.getByRole("button", { name: "重新加载" })).toBeVisible();
  await expect(listing.getByText("上架记录不可用，请重新加载")).toHaveCount(0);
  await expect(listing.getByText("暂无上架记录")).toHaveCount(0);
  await expect(listing.getByRole("button", { name: "确认上架" })).toBeDisabled();
  await page.unroute(`**/api/orders/${order.id}/execution-detail*`);
  await listing.getByRole("button", { name: "重新加载" }).click();
  await expect(listing.getByText("暂无上架记录")).toBeVisible();
  await listing.getByRole("combobox", { name: "寄售平台" }).click();
  await page.getByTitle(platform, { exact: true }).last().click();
  const listed = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/events`) && r.request().method() === "POST");
  await listing.getByRole("button", { name: "确认上架" }).click();
  expect((await listed).status()).toBe(201);
  await expect(listing).toBeHidden();
  await page.route("**/api/users/options", route => route.fulfill({ status: 503, json: { detail: "员工目录暂不可用" } }));
  await page.reload();
  await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(gameAccount);
  await row.getByRole("button", { name: "返点" }).click();
  const rebate = page.getByRole("dialog", { name: "登记返点" });
  const employeeError = rebate.getByRole("alert");
  await expect(employeeError).toBeVisible();
  await rebate.getByLabel("返点金额").fill("100");
  await page.unroute("**/api/users/options");
  await employeeError.getByRole("button", { name: "重新加载" }).click();
  await expect(employeeError).toHaveCount(0);
  await expect(rebate.getByLabel("返点金额")).toHaveValue("100");
  await expect(rebate.locator(".responsible-employee-select")).toContainText("种子用户1");
  let createRequests = 0;
  page.on("request", r => { if (new URL(r.url()).pathname === "/api/rebates" && r.method() === "POST") createRequests += 1; });
  await rebate.getByLabel("返点金额").fill("0.00");
  await rebate.getByRole("button", { name: "确认登记" }).click();
  await expect(rebate.getByText("返点金额必须大于 0").first()).toBeVisible();
  expect(createRequests).toBe(0);
  await rebate.getByLabel("返点金额").fill("100");
  const registered = page.waitForResponse(r => r.url().endsWith("/rebates") && r.request().method() === "POST");
  await rebate.getByRole("button", { name: "确认登记" }).click();
  expect((await registered).status()).toBe(201);
  await expect(rebate).toBeHidden();
  await row.getByRole("button", { name: "运营" }).click();
  await page.getByRole("menuitem", { name: "下架", exact: true }).click();
  const offsale = page.getByRole("dialog", { name: "下架" });
  await offsale.getByRole("combobox", { name: "下架平台" }).click();
  await page.getByTitle(/本系统（上架于/).last().click();
  const outbound = page.getByRole("dialog", { name: "出库" });
  await outbound.getByRole("button", { name: "确认出库" }).click();
  await expect(outbound.getByText("请填写下架原因")).toBeVisible();
  const before = await (await request.get(`${base}/orders/${order.id}/execution-detail`, { headers })).json();
  expect(before.orders[0].active_consignments).toHaveLength(1);
  const flowsBefore = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json();
  expect(flowsBefore.items).toHaveLength(1);
  await outbound.getByLabel("下架原因").fill("委托结束，账号退出库存");
  const unlisted = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/inventory-offsale`) && r.request().method() === "POST");
  await outbound.getByRole("button", { name: "确认出库" }).click();
  expect((await unlisted).status()).toBe(200);
  await expect(outbound).toBeHidden();
  await expect(row).toHaveCount(0);
  const detail = await (await request.get(`${base}/orders/${order.id}/execution-detail`, { headers })).json();
  expect(detail.orders[0].status).toBe("CANCELLED");
  expect(detail.orders[0].active_consignments).toHaveLength(0);
  const flowsAfter = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json();
  expect(flowsAfter.items).toEqual(flowsBefore.items);
  await page.goto("/#/funds");
  await page.getByRole("tab", { name: "资金明细" }).click();
  await page.getByRole("button", { name: "全部" }).click();
  const search = page.getByRole("searchbox", { name: "流水搜索" });
  await search.fill(order.order_no);
  await search.press("Enter");
  const financeRow = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(financeRow).toHaveCount(1);
  await expect(financeRow.getByRole("cell", { name: "100.00", exact: true })).toBeVisible();
  await page.goto("/#/operations");
  await page.getByRole("tab", { name: "业务分析" }).click();
  await page.getByRole("tab", { name: "订单利润" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  const profit = page.getByRole("row").filter({ hasText: order.order_no });
  await expect(profit).toBeVisible();
  await expect(profit.getByRole("cell", { name: "100.00", exact: true })).toHaveCount(3);
  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
  const historicalOrderRow = page.getByRole("row").filter({ hasText: order.order_no }).first();
  await chooseLedgerAction(historicalOrderRow, "返点");
  const historical = page.getByRole("dialog", { name: "登记返点" });
  await expect(historical.getByText("已取消订单不可新增返点，已有返点仍可编辑。")).toBeVisible();
  await expect(historical.getByRole("button", { name: "确认登记" })).toBeDisabled();
  const table = historical.getByRole("table", { name: "返点明细表" });
  await table.getByRole("button", { name: "编辑" }).click();
  let editRequests = 0;
  page.on("request", r => { if (/\/rebates\/\d+$/.test(new URL(r.url()).pathname) && r.method() === "PATCH") editRequests += 1; });
  await table.getByLabel("编辑返点金额").fill("0.00");
  await table.getByRole("button", { name: "保存", exact: true }).click();
  await expect(table.getByText("返点金额必须大于 0")).toBeVisible();
  expect(editRequests).toBe(0);
  await table.getByLabel("编辑返点金额").fill("110");
  const updated = page.waitForResponse(r => /\/rebates\/\d+$/.test(new URL(r.url()).pathname) && r.request().method() === "PATCH");
  await table.getByRole("button", { name: "保存", exact: true }).click();
  expect((await updated).status()).toBe(200);
  await expect(table.getByText("110.00", { exact: true })).toBeVisible();
  const editedFlows = await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json();
  expect(editedFlows.items).toHaveLength(1);
  expect(Number(editedFlows.items[0].amount)).toBe(110);
  await historical.getByRole("button", { name: "Close", exact: true }).click();
  await page.route("**/api/rebates?*", route => route.fulfill({ status: 503, json: { detail: "返点明细暂不可用" } }));
  await chooseLedgerAction(historicalOrderRow, "返点");
  await expect(historical.getByRole("button", { name: "重试加载" })).toBeVisible();
  await expect(historical.getByRole("table", { name: "返点明细表" })).toHaveCount(0);
  await page.unroute("**/api/rebates?*");
  await historical.getByRole("button", { name: "重试加载" }).click();
  await expect(historical.getByRole("table", { name: "返点明细表" }).getByText("110.00", { exact: true })).toBeVisible();
  await historical.getByRole("button", { name: "Close", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/#/business/ledger/${order.id}`);
  await page.getByRole("tabpanel", { name: "订单台账" }).getByRole("button", { name: "操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "返点", exact: true }).click({ timeout: 10000 });
  const mobileHistorical = page.getByRole("dialog", { name: "登记返点" });
  await expect(mobileHistorical.getByText("已取消订单不可新增返点，已有返点仍可编辑。")).toBeVisible();
  await expect(mobileHistorical.getByRole("button", { name: "确认登记" })).toBeDisabled();
  await expect(mobileHistorical.getByRole("button", { name: "编辑", exact: true })).toBeVisible();
});

test.describe("手机提号分期链路", () => {
  test.use({ actionTimeout: 10000, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("页面建单、分期售出和收款后，资金与利润一致", async ({ page, request }) => {
    test.setTimeout(120000);
    const suffix = Date.now();
    const account = `mobile-installment-${suffix}`;
    const game = `手机提号-${suffix}`;
    const buyer = `手机买家-${suffix}`;
    expect((await request.post(`${base}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } })).status()).toBe(201);
    expect((await request.post(`${base}/customers`, { headers, data: { display_name: buyer } })).status()).toBe(201);
    await page.goto("/");
    await page.getByRole("button", { name: /^提号/ }).tap();
    const create = page.getByRole("dialog");
    await fillOrderAccount(page, create, game, account, "tap");
    await create.locator(".ant-select:has(#channel_region) .ant-select-selector").tap();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).tap();
    await create.locator("#th_purchase_amount").fill("100");
    await create.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").tap();
    await page.locator("#payment_pool_id_list [role=option]").first().tap();
    await selectParty(page, request, create, "counterparty", `供货商-${suffix}`);
    const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/orders" && r.request().method() === "POST");
    await create.getByRole("button", { name: "创建订单" }).tap();
    const response = await created;
    expect(response.status()).toBe(201);
    const order = await response.json();

    await page.goto("/#/business/inventory");
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
    await page.getByRole("button", { name: new RegExp(order.order_no) }).tap();
    const inventory = page.locator(".inventory-h5-detail");
    await expect(page.locator(".topbar").getByRole("heading", { name: "库存详情" })).toBeVisible();
    await inventory.getByRole("button", { name: "操作", exact: true }).tap();
    await page.getByRole("menuitem", { name: "售出", exact: true }).tap();
    const sale = page.getByRole("dialog", { name: "售出提号账号" });
    await selectParty(page, request, sale, "customer", buyer);
    await sale.getByLabel("售出金额").fill("200");
    await sale.getByText("分期付款").tap();
    await sale.getByLabel("首付金额").fill("50");
    await sale.getByLabel("分期期数").fill("1");
    await sale.getByLabel("每期金额").fill("150");
    const sold = page.waitForResponse(r => r.url().endsWith("/installments/stock-sale") && r.request().method() === "POST");
    await sale.getByRole("button", { name: "确认售出" }).tap();
    const soldResponse = await sold;
    expect(soldResponse.status()).toBe(201);
    const installment = await soldResponse.json();
    await page.goto("/#/business/collections");
    await page.getByRole("button", { name: installment.inst_no, exact: true }).tap();
    const drawer = page.getByRole("dialog", { name: "合约详情" });
    const actions = drawer.getByRole("button", { name: "操作", exact: true });
    const menu = page.getByRole("menu");
    await actions.tap();
    await expect(menu.getByRole("menuitem", { name: "换绑交付" })).toBeDisabled();
    await menu.getByRole("menuitem", { name: "登记收款" }).tap();
    const payment = page.getByRole("dialog", { name: `分期收款 · ${installment.inst_no}` });
    const receivedAmount = payment.getByLabel("本次实收");
    await receivedAmount.fill("200");
    const rejected = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
    await payment.getByRole("button", { name: "确认收款" }).tap();
    const rejectedResponse = await rejected;
    expect(rejectedResponse.status()).toBe(422);
    expect(await rejectedResponse.json()).toMatchObject({ code: "PAYMENT_EXCEEDS_RECEIVABLE" });
    await expect(payment.getByRole("alert")).toBeVisible();
    expect((await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json()).items).toHaveLength(2);
    await receivedAmount.focus();
    await expect(receivedAmount).toHaveValue("200");
    await receivedAmount.fill("150");
    await expect(receivedAmount).toHaveValue("150");
    const paid = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
    await payment.getByRole("button", { name: "确认收款" }).tap();
    const paidResponse = await paid;
    expect(paidResponse.status()).toBe(200);
    expect((await paidResponse.json()).installment.status).toBe("SETTLED");
    await expect(payment).toBeHidden();
    await actions.tap();
    await expect(menu.getByRole("menuitem", { name: "换绑交付" })).toBeEnabled();
    await menu.getByRole("menuitem", { name: "换绑交付" }).tap();
    const delivery = page.getByRole("dialog", { name: `换绑交付 · ${installment.inst_no}` });
    await uploadDeliveryProof(delivery);
    const delivered = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/deliver`) && r.request().method() === "POST");
    await delivery.getByRole("button", { name: "确认交付" }).tap();
    expect((await delivered).status()).toBe(200);
    await page.goto(`/#/business/ledger/${order.id}`);
    await page.getByRole("button", { name: "查看业务凭证" }).tap();
    await expect(page.getByRole("button", { name: /^下载换绑凭证-.*\.png$/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^播放换绑凭证-.*\.mp4$/ })).toBeVisible();
    await page.goto("/#/funds");
    await page.getByRole("tab", { name: "资金明细" }).tap();
    const search = page.getByRole("searchbox", { name: "流水搜索" });
    await search.fill(order.order_no);
    await search.press("Enter");
    const finance = page.locator(".h5-record");
    await expect(finance).toHaveCount(3);
    for (const amount of ["50.00", "100.00", "150.00"]) await expect(finance.getByText(amount, { exact: true })).toBeVisible();
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "业务分析", exact: true }).tap();
    await page.getByRole("tab", { name: "订单利润", exact: true }).tap();
    const report = page.locator(".order-profit-records .h5-record").filter({ hasText: order.order_no });
    await expect(report).toContainText("100.00");
    await report.getByRole("button", { name: "更多字段" }).tap();
    await expect(report).toContainText("200.00");
  });
});

test.describe("手机代挂退款链路", () => {
  test.use({ actionTimeout: 10000, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("手机建单、售出、返点及退款再售按流水核算", async ({ page, request }) => {
    test.setTimeout(120000);
    const suffix = Date.now();
    const account = `mobile-consignment-${suffix}`;
    const game = `手机代挂-${suffix}`;
    const customer = `手机委托方-${suffix}`;
    expect((await request.post(`${base}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } })).status()).toBe(201);
    await page.goto("/");
    await page.getByRole("button", { name: /^代挂/ }).tap();
    const create = page.getByRole("dialog");
    await fillOrderAccount(page, create, game, account, "tap");
    await create.locator(".ant-select:has(#channel_region) .ant-select-selector").tap();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).tap();
    await selectParty(page, request, create, "customer", customer);
    const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/orders" && r.request().method() === "POST");
    await create.getByRole("button", { name: "创建订单" }).tap();
    const createResponse = await created;
    expect(createResponse.status()).toBe(201);
    const order = await createResponse.json();
    await page.goto("/#/business/inventory");
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
    await page.getByRole("button", { name: new RegExp(order.order_no) }).tap();
    const inventory = page.locator(".inventory-h5-detail");
    await inventory.getByRole("button", { name: "操作", exact: true }).tap();
    await page.getByRole("menuitem", { name: "售出", exact: true }).tap();
    const sale = page.getByRole("dialog", { name: "售出代挂账号" });
    await selectParty(page, request, sale, "customer", customer);
    await sale.locator("input[id$=_amount]:not([id$=_sale_amount])").fill("200");
    const sold = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/stock-sale`) && r.request().method() === "POST");
    await sale.getByRole("button", { name: "确认售出" }).tap();
    expect((await sold).status()).toBe(201);
    await expect(sale).toBeHidden();
    await expect(inventory).toBeHidden();

    await page.goto(`/#/business/ledger/${order.id}`);
    const detail = page.getByRole("tabpanel", { name: "订单台账" });
    await detail.getByRole("button", { name: "操作", exact: true }).tap();
    await page.getByRole("menuitem", { name: "返点", exact: true }).tap();
    const rebate = page.getByRole("dialog", { name: "登记返点" });
    await rebate.getByLabel("返点金额").fill("100");
    const selectedPool = rebate.locator(".ant-select").filter({ has: page.getByRole("combobox", { name: "资金账户" }) });
    await expect(selectedPool).toContainText("投资款荷包");
    await selectedPool.locator(".ant-select-selector").tap();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "利润荷包" }).tap();
    const rebated = page.waitForResponse(r => r.url().endsWith("/rebates") && r.request().method() === "POST");
    await rebate.getByRole("button", { name: "确认登记" }).tap();
    const rebateResponse = await rebated;
    expect(rebateResponse.status()).toBe(201);
    expect((await rebateResponse.json()).rebate_type).toBe("SELL");
    const accountList = await (await request.get(`${base}/pools`, { headers })).json();
    expect(rebateResponse.request().postDataJSON().pool_id).toBe(accountList.find((pool: { name: string }) => pool.name === "利润荷包").id);
    await expect(rebate).toBeHidden();
    await detail.getByRole("button", { name: "操作", exact: true }).tap();
    await page.getByRole("menuitem", { name: "取消", exact: true }).tap();
    const cancellation = page.getByRole("dialog", { name: `取消 · ${order.order_no}` });
    await cancellation.getByLabel("取消原因").fill("手机退款回库");
    const refundAmount = cancellation.getByLabel("退款金额");
    await refundAmount.fill("250");
    await cancellation.getByRole("button", { name: "确认取消" }).tap();
    await expect(refundAmount).toHaveAttribute("aria-invalid", "true");
    expect((await (await request.get(`${base}/cashflows`, { headers, params: { order_id: order.id } })).json()).items).toHaveLength(2);
    await refundAmount.focus();
    await expect(refundAmount).toHaveValue("250");
    await refundAmount.fill("80");
    await expect(refundAmount).toHaveValue("80");
    const cancelled = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/events`) && r.request().method() === "POST");
    await cancellation.getByRole("button", { name: "确认取消" }).tap();
    expect((await cancelled).status()).toBe(201);
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "业务分析" }).tap();
    await page.getByRole("tab", { name: "订单利润" }).tap();
    await expect(page.locator(".h5-record").filter({ hasText: order.order_no })).toHaveCount(0);
    await page.goto("/#/business/inventory");
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
    await page.getByRole("button", { name: new RegExp(order.order_no) }).tap();
    await inventory.getByRole("button", { name: "操作", exact: true }).tap();
    await page.getByRole("menuitem", { name: "售出", exact: true }).tap();
    const resale = page.getByRole("dialog", { name: "售出代挂账号" });
    await selectParty(page, request, resale, "customer", customer);
    await resale.locator("input[id$=_amount]:not([id$=_sale_amount])").fill("300");
    const resold = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/stock-sale`) && r.request().method() === "POST");
    await resale.getByRole("button", { name: "确认售出" }).tap();
    expect((await resold).status()).toBe(201);
    await expect(resale).toBeHidden();
    await expect(inventory).toBeHidden();
    await page.goto("/#/funds");
    await page.getByRole("tab", { name: "资金明细" }).tap();
    const search = page.getByRole("searchbox", { name: "流水搜索" });
    await search.fill(order.order_no);
    await search.press("Enter");
    const finance = page.locator(".h5-record");
    await expect(finance).toHaveCount(4);
    for (const amount of ["80.00", "100.00", "200.00", "300.00"]) await expect(finance.getByText(amount, { exact: true })).toBeVisible();
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "业务分析" }).tap();
    await page.getByRole("tab", { name: "订单利润" }).tap();
    const report = page.locator(".order-profit-records .h5-record").filter({ hasText: order.order_no });
    await expect(report).toContainText("520.00");
    await report.getByRole("button", { name: "更多字段" }).tap();
    for (const amount of ["600.00", "80.00", "100.00"]) await expect(report.getByText(amount, { exact: true })).toBeVisible();
  });
});

test.describe("手机回收分期退款链路", () => {
  test.use({ actionTimeout: 10000, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("部分收款后手机退款回库，再售按实际资金核算", async ({ page, request }) => {
    test.setTimeout(120000);
    page.setDefaultTimeout(10000);
    const suffix = Date.now();
    const account = `mobile-recovery-refund-${suffix}`;
    const game = `手机回收-${suffix}`;
    const buyer = `手机回收买家-${suffix}`;
    expect((await request.post(`${base}/game-types`, { headers, data: { name: game, channel_regions: [{ label: "测试区" }] } })).status()).toBe(201);
    expect((await request.post(`${base}/customers`, { headers, data: { display_name: buyer } })).status()).toBe(201);
    await page.goto("/");
    await page.getByText("自营·回收").first().tap();
    const create = page.getByRole("dialog");
    await fillOrderAccount(page, create, game, account, "tap");
    await create.locator(".ant-select:has(#channel_region) .ant-select-selector").tap();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({ hasText: "测试区" }).tap();
    await create.getByLabel("有无二次").tap();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").getByText("无", { exact: true }).tap();
    await selectParty(page, request, create, "customer", `回收客户-${suffix}`);
    await create.locator("#recovery_price").fill("100");
    await create.locator(".ant-select:has(#payment_pool_id) .ant-select-selector").tap();
    await page.locator("#payment_pool_id_list [role=option]").first().tap();
    const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/orders" && r.request().method() === "POST");
    await create.getByRole("button", { name: "创建订单" }).tap();
    const createResponse = await created;
    expect(createResponse.status()).toBe(201);
    const order = await createResponse.json();
    await page.goto("/#/business/inventory");
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
    await page.getByRole("button", { name: new RegExp(order.order_no) }).tap();
    const inventory = page.locator(".inventory-h5-detail");
    await inventory.getByRole("button", { name: "操作", exact: true }).tap();
    await page.getByRole("menuitem", { name: "售出", exact: true }).tap();
    const sale = page.getByRole("dialog", { name: "售出回收账号" });
    await selectParty(page, request, sale, "customer", buyer);
    await sale.getByLabel("售出金额").fill("200");
    await sale.getByText("分期付款").tap();
    await sale.getByLabel("首付金额").fill("50");
    await sale.getByLabel("分期期数").fill("1");
    await sale.getByLabel("每期金额").fill("150");
    const sold = page.waitForResponse(r => r.url().endsWith("/installments/stock-sale") && r.request().method() === "POST");
    await sale.getByRole("button", { name: "确认售出" }).tap();
    const soldResponse = await sold;
    expect(soldResponse.status()).toBe(201);
    const installment = await soldResponse.json();
    await expect(sale).toBeHidden();
    await expect(inventory).toBeHidden();
    await page.goto("/#/business/collections");
    await page.getByRole("button", { name: installment.inst_no, exact: true }).tap();
    const drawer = page.getByRole("dialog", { name: "合约详情" });
    const actions = drawer.getByRole("button", { name: "操作", exact: true });
    const menu = page.getByRole("menu");
    await actions.tap();
    await expect(menu.getByRole("menuitem", { name: "换绑交付" })).toBeDisabled();
    await menu.getByRole("menuitem", { name: "登记收款" }).tap();
    const payment = page.getByRole("dialog", { name: `分期收款 · ${installment.inst_no}` });
    await payment.getByLabel("本次实收").fill("50");
    const paid = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/payments`) && r.request().method() === "POST");
    await payment.getByRole("button", { name: "确认收款" }).tap();
    expect((await paid).status()).toBe(200);
    await expect(payment).toBeHidden();
    await actions.tap();
    await expect(menu.getByRole("menuitem", { name: "换绑交付" })).toBeDisabled();
    await menu.getByRole("menuitem", { name: "终止分期并退款" }).tap();
    const cancellation = page.getByRole("dialog", { name: `退款登记 · ${installment.inst_no}` });
    await cancellation.getByRole("button", { name: "确认退款并终止分期" }).tap();
    await expect(cancellation.getByText(/请填写退款金额|请输入退款金额/).first()).toBeVisible();
    await cancellation.getByLabel("退款金额", { exact: true }).fill("50");
    await cancellation.getByRole("button", { name: "确认退款并终止分期" }).tap();
    await expect(cancellation.locator(".ant-form-item-explain-error").filter({ hasText: "请选择退款账户" }).first()).toBeVisible();
    await cancellation.getByLabel("退款账户").tap();
    await page.getByTitle("利润荷包", { exact: true }).last().tap();
    await cancellation.getByLabel("取消原因").fill("手机端客户退款回库");
    const cancelled = page.waitForResponse(r => r.url().endsWith(`/installments/${installment.id}/cancel`) && r.request().method() === "POST");
    await cancellation.getByRole("button", { name: "确认退款并终止分期" }).tap();
    const cancelResponse = await cancelled;
    expect(cancelResponse.status()).toBe(200);
    expect(Number((await cancelResponse.json()).refund_amount)).toBe(50);
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "业务分析" }).tap();
    await page.getByRole("tab", { name: "订单利润" }).tap();
    await expect(page.locator(".h5-record").filter({ hasText: order.order_no })).toHaveCount(0);
    await page.goto("/#/business/inventory");
    await page.getByRole("searchbox", { name: "搜索库存账号" }).fill(account);
    const returnedToInventory = page.getByRole("button", { name: new RegExp(order.order_no) });
    await expect(returnedToInventory).toBeVisible({ timeout: 25000 });
    await returnedToInventory.tap();
    await inventory.getByRole("button", { name: "操作", exact: true }).tap();
    await page.getByRole("menuitem", { name: "售出", exact: true }).tap();
    const resale = page.getByRole("dialog", { name: "售出回收账号" });
    await selectParty(page, request, resale, "customer", buyer);
    await resale.getByLabel("售出金额").fill("250");
    const resold = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/stock-sale`) && r.request().method() === "POST");
    await resale.getByRole("button", { name: "确认售出" }).tap();
    expect((await resold).status()).toBe(201);
    await expect(resale).toBeHidden();
    await expect(inventory).toBeHidden();
    await page.goto("/#/funds");
    await page.getByRole("tab", { name: "资金明细" }).tap();
    const search = page.getByRole("searchbox", { name: "流水搜索" });
    await search.fill(order.order_no);
    await search.press("Enter");
    const flows = page.locator(".h5-record");
    await expect(flows).toHaveCount(5);
    await expect(flows.getByText("50.00", { exact: true })).toHaveCount(3);
    await expect(flows.getByText("250.00", { exact: true })).toBeVisible();
    await page.goto("/#/operations");
    await page.getByRole("tab", { name: "业务分析" }).tap();
    await page.getByRole("tab", { name: "订单利润" }).tap();
    const report = page.locator(".order-profit-records .h5-record").filter({ hasText: order.order_no });
    await expect(report).toContainText("200.00");
    await report.getByRole("button", { name: "更多字段" }).tap();
    for (const amount of ["350.00", "150.00"]) await expect(report.getByText(amount, { exact: true })).toBeVisible();
  });
});

test("已取消但仍在库的代挂单可从订单台账办理系统出库", async ({ page, request }) => {
  const created = await request.post(`${base}/orders`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: {
    order_type: "DG", ...orderParticipant("DG"), trade_date: "2026-10-17",
    account_snapshot: { game_password: "E2E-pass", channel_region: "测试区", game_account: `cancelled-dg-offsale-${Date.now()}`, game_type: "王者荣耀" },
    form_extra: { business_responsible_ids: [1] },
  } });
  expect(created.status()).toBe(201);
  const order = await created.json();
  const listed = await request.post(`${base}/orders/${order.id}/events`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: {
    event_type: "OPERATE", operation_type: "CONSIGNMENT", occurred_on: "2026-10-17",
    form_extra: { consignment_platforms: ["千寻"], listed_at: "2026-10-17T10:00:00" },
  } });
  expect(listed.status()).toBe(201);
  const cancelled = await request.post(`${base}/orders/${order.id}/cancel`, { headers, data: { reason: "先取消订单" } });
  expect(cancelled.status()).toBe(200);
  await page.goto("/#/business/ledger");
  await page.getByRole("searchbox", { name: "搜索订单" }).fill(order.order_no);
  await page.getByRole("button", { name: "执行订单搜索" }).click();
  const row = page.getByRole("row").filter({ hasText: order.order_no }).first();
  const menu = await openLedgerMenu(row);
  await expect(menu.getByRole("menuitem", { name: "售出", exact: true })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "运营", exact: true }).click();
  await page.getByRole("menuitem", { name: "下架", exact: true }).click();
  const offsale = page.getByRole("dialog", { name: /^(下架|出库)$/ });
  await offsale.getByRole("combobox", { name: "下架平台" }).click();
  await page.getByTitle(/本系统（上架于/).last().click();
  const outbound = page.getByRole("dialog", { name: "出库" });
  await outbound.getByLabel("下架原因").fill("已取消账号退出库存");
  const saved = page.waitForResponse(r => r.url().endsWith(`/orders/${order.id}/inventory-offsale`) && r.request().method() === "POST");
  await outbound.getByRole("button", { name: "确认出库" }).click();
  expect((await saved).status()).toBe(200);
  await expect(outbound).toBeHidden();
  const detail = await (await request.get(`${base}/orders/${order.id}/execution-detail`, { headers })).json();
  expect(detail.account.status).toBe("VOID");
  expect(detail.orders[0].status).toBe("CANCELLED");
  expect(detail.orders[0].active_consignments).toHaveLength(0);
});
