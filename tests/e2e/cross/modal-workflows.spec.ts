import { checkModalSelects } from "../support/h5-modal-select";
import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { workflow, button } from "../support/modal-workflows";

async function parties(page: Page, request: APIRequestContext, info: TestInfo, partner: boolean) {
  const { mobile, tag, btn, dialog, tab, send, choose, call, go, click } = workflow(page, request, info);
  const path = partner ? "/counterparties" : "/customers";
  const label = partner ? "合作方" : "客户";
  const name = tag + label;
  const field = partner ? "名称" : "名字";
  const targetName = tag + "目标";
  const target = await call(path, { display_name: targetName, ...(partner && { type: "PEER", source: "E2E" }) });
  const visit = async () => {
    await go("customers");
    if (partner) await tab(/^合作方/);
  };
  await visit();
  await btn(mobile ? "新建" : "新建" + label);
  await dialog.getByLabel(field, { exact: true }).fill(name);
  if (partner) await choose("", false, 1);
  const data = await send("新建" + label, /建\s*档/, path);
  const source = partner ? data : data.customer;
  const id = source.id;
  await expect(dialog).toBeHidden();
  const open = async (search: string, action: string) => {
    await visit();
    if (mobile) {
      await btn(new RegExp(search));
      await btn("操作");
      await click(page.getByRole("menuitem", { name: action, exact: true }));
      return;
    }
    const row = page.locator("tr").filter({ hasText: search }).first();
    if (partner) return btn(action, row);
    if (action === "编辑") {
      await btn("详情", row);
      return btn(action, page.locator(".ant-drawer:visible"));
    }
    await btn("更多客户操作", row);
    await click(button(page.locator(".ant-popover:visible"), action));
  };
  await open(name, "编辑");
  await checkModalSelects(dialog, partner ? 2 : 7, "inspect");
  await dialog.getByLabel(field, { exact: true }).fill(name + "修订");
  await send("编辑" + label, /保\s*存/, path + "/" + id);
  await expect(dialog).toBeHidden();
  expect((await call(path + "/" + id)).display_name).toBe(name + "修订");
  await open(name + "修订", "合并");
  await choose(targetName);
  const reason = dialog.getByLabel("合并原因");
  await click(reason);
  await reason.fill("同一档案重复登记");
  await expect(reason).toHaveValue("同一档案重复登记");
  await send("合并" + label, "确认合并", path + "/" + id + "/merge");
  const after = await call(path + "/" + id);
  expect(after.status).toBe("MERGED");
  expect(after.merged_into_id).toBe(partner ? target.id : target.customer.id);
}

test.describe("H5", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 客户新建编辑与合并回读目标档案", { tag: "@h5-select" }, ({ page, request }, info) => parties(page, request, info, false));
});
