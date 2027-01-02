import sections from "../../fixtures/shared/ui/sections.json";
import { writeFile } from "node:fs/promises";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { measureBoundaries, waitForStableLayout } from "../../../frontend/scripts/ui/ux-boundaries.mjs";

// 加载指示器延迟显示，不能只凭它消失判断内容就绪。
export async function waitForPanels(page:Page) {
  // 手机配置子页没有 tabpanel。空数组的 every 会在业务组件挂载前就通过。
  const route = new URL(page.url()).hash.split("?")[0];
  if (route === "#/settings/config-center/master/order-types") {
    const panel = page.locator("#main-content .order-types-panel");
    await expect(panel.locator("tr[data-row-key]:visible").or(panel.getByText("暂无业务类型", { exact: true })).first()).toBeVisible();
  } else if (route === "#/settings/config-center/field/list-columns") {
    await expect(page.getByTestId("list-columns-master").getByRole("combobox", { name: "选择列表" })).toBeVisible();
  }
  await expect.poll(()=>page.locator("#main-content .ant-tabs-tabpane-active:visible").evaluateAll(panels=>
    panels.every(panel=>!panel.querySelector(".page-loading") &&
      Array.from(panel.querySelectorAll("*")).some(node=>node.getClientRects().length &&
        (node.matches("input,textarea,button,table,svg,canvas") || node.childElementCount===0 && node.textContent?.trim())))),
    {message:"当前页签应实际挂载内容",timeout:10000}).toBe(true);
}

export async function auditSections(page: Page, info: TestInfo, width: 390 | 1440) {
  const rows: {path:string; actions:number; violations:unknown[]}[] = [];
  const errors = new Set<string>();
  page.on("pageerror", error => errors.add(error.message));
  page.on("response", response => {
    if (response.status() >= 400) errors.add(new URL(response.url()).pathname);
  });
  const main = page.locator("#main-content");
  async function visit(path:string) {
    await waitForPanels(page);
    await waitForStableLayout(page);
    const {counts, violations} = await measureBoundaries(page);
    rows.push({path, actions:counts.actions, violations});
    if (violations.length || !counts.actions) console.log(width,path,JSON.stringify(violations).slice(0,480));
    expect.soft(counts.actions,path).toBeGreaterThan(0);
    expect.soft(violations,path).toEqual([]);
  }
  async function tabs(path:string,depth:number) {
    const group = main.getByRole("tablist").nth(depth);
    const buttons = group.getByRole("tab");
    const labels = await buttons.allTextContents();
    if (!labels.length) return;
    if (depth >= 5) throw Error("页签层级过深 "+path);
    for (const [i,label] of labels.entries()) {
      const button = buttons.nth(i);
      await expect(button).toHaveText(label);
      await button.press("Enter",{timeout:8000});
      await expect(button).toHaveAttribute("aria-selected","true",{timeout:3000});
      await page.mouse.move(0,0);
      await main.locator(".ant-spin-spinning:visible,.page-loading:visible").first().waitFor({state:"hidden"});
      const key=path+"/"+label;
      await visit(key);
      const navigation=button.locator('xpath=ancestor::*[@role="tablist"][1]/..').locator("nav:visible button[aria-pressed]:visible");
      const entries=await navigation.evaluateAll(ns=>ns.map(n=>n.getAttribute("aria-label") || n.textContent || ""));
      if (!entries.length) await tabs(key,depth+1);
      for (const [index,name] of entries.entries()) {
        const item=navigation.nth(index);
        await item.click({timeout:8000});
        await expect(item).toHaveAttribute("aria-pressed","true");
        await page.mouse.move(0,0);
        await main.locator(".ant-spin-spinning:visible,.page-loading:visible").first().waitFor({state:"hidden"});
        await visit(key+"/"+name);
        await tabs(key+"/"+name,depth+1);
      }
    }
  }
  await page.setViewportSize({width,height:900});
  const todo = new Set(["workbench"]);
  try {
    for (const route of todo) {
      if(todo.size>100) throw Error("导航发现未收敛");
      await page.goto("about:blank");
      await page.goto("/#/"+route);
      await expect(main).toBeVisible();
      await waitForStableLayout(page);
      const links = await page.locator("[data-nav-key]:visible,.h5-page-menu__link:visible")
        .evaluateAll(nodes=>nodes.map(n=>n.getAttribute("data-nav-key") || n.getAttribute("href")?.split("#/")[1]));
      for(const link of links) if(link) todo.add(link);
      await visit(route);
      if (route === "workbench") {
        // 待办从消息页签移至待处理事项，双端都需展开验收，再收起以免影响页签遍历。
        const messages = main.getByRole("button", {name:"我的待办"});
        await messages.click();
        await expect(messages).toHaveAttribute("aria-expanded","true");
        await visit("workbench/待办");
        await messages.click();
        await expect(messages).toHaveAttribute("aria-expanded","false");
      }
      await tabs(route,0);
    }
    const expected=[...new Set([...(width===390?sections.mobile:sections.desktop),"workbench/待办"])];
    const measured=new Set(rows.map(row=>row.path));
    expect(measured.size,"重复路径").toBe(rows.length);
    expect(expected.filter(path=>!measured.has(path)),"缺少界面验收").toEqual([]);
    expect([...measured].filter(path=>!expected.includes(path)),"新增界面须登记").toEqual([]);
    expect([...errors]).toEqual([]);
  } finally {
    await writeFile(info.outputPath("sections.json"),JSON.stringify(rows));
    console.log(width,rows.length,"个界面",todo.size,"个路由",[...errors]);
    await info.attach("sections-"+width,{body:JSON.stringify({rows,errors:[...errors]}),contentType:"application/json"});
  }
}

// 以实际收到焦点的节点识别闭环，索引仅在本次弹窗内有效。
export async function auditDialogCycle(page:Page) {
  const dialog=page.getByRole("dialog").last();
  await expect(dialog).toBeVisible();
  await waitForStableLayout(page);
  const nodes=await dialog.evaluateHandle(root=>Array.from(root.querySelectorAll("*")));
  const sequence:number[]=[];
  try {
    const step=async (reverse:boolean)=>{
      await page.keyboard.press(reverse?"Shift+Tab":"Tab");
      await waitForStableLayout(page);
      const index=await nodes.evaluate(all=>all.indexOf(document.activeElement!));
      expect(index,"焦点必须留在当前浮层").toBeGreaterThanOrEqual(0);
      return index;
    };
    for(let i=0;i<128;i++) {
      const index=await step(false);
      if(index===sequence[0]) break;
      expect(sequence,"中途不得陷入局部循环").not.toContain(index);
      sequence.push(index);
    }
    expect(sequence.length).toBeGreaterThan(1);
    expect(sequence.length).toBeLessThan(128);
    for(const index of sequence.reverse()) expect(await step(true)).toBe(index);
  } finally { await nodes.dispose(); }
}
