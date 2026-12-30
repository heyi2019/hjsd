import { expect, type Page } from "@playwright/test";
import { measureFocusPath } from "../../../frontend/scripts/ui/ux-accessibility.mjs";
import { waitForStableLayout } from "../../../frontend/scripts/ui/ux-boundaries.mjs";
import { uiResponse } from "./ui-data";

const desktop = ["workbench","business","customers","funds","operations","settings"];
const mobile = ["business","customers","workbench","funds","me"];

async function open(page:Page, theme:string, width:number, route:string) {
  await page.setViewportSize({width,height:844});
  await page.goto("about:blank");
  await page.goto("/#/"+route);
  await expect(page.locator("#main-content")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme",theme==="black"?"dark":theme);
  if(theme==="black") await expect(page.locator("html")).toHaveAttribute("data-dark-surface","black");
}

export async function verifyFocus(page:Page, theme:string) {
  const counts=[];
  for(const width of [390,1440]) {
    for(const key of ["settings","customers","create","validation",width===390?"expanded":"drawer"]) {
      await open(page,theme,width,key==="settings"?"settings":"customers");
      const dialog=page.getByRole("dialog").first();
      const modal=["create","validation","drawer"].includes(key);
      if(key==="drawer") await page.getByRole("button",{name:"详情",exact:true}).first().click();
      if(key==="expanded") await page.getByRole("button",{name:"筛选",exact:true}).click();
      if(key==="create" || key==="validation") {
        await page.getByRole("button",{name:width===390?"新建":"新建客户",exact:true}).click();
        await expect(dialog.locator("#display_name")).toBeVisible();
        if(width===1440) await expect(dialog.locator("#display_name")).toBeFocused();
        else await expect.poll(()=>dialog.evaluate(n=>n.contains(document.activeElement))).toBe(true);
        await waitForStableLayout(page);
        if(key==="validation") {
          await dialog.getByRole("button",{name:"建档"}).click();
          await expect(dialog.getByText("请输入客户名字",{exact:true}).first()).toBeVisible();
        }
      }
      if(modal) await expect(dialog).toBeVisible();
      if(key==="settings") await expect(page.locator(".h5-page-menu__link:visible,[role=tab]:visible").first()).toBeVisible();
      if(key==="customers") await expect(page.getByText("示例游戏").first()).toBeVisible();
      await waitForStableLayout(page);
      const {sampled,failures}=await measureFocusPath(page,{modal});
      counts.push({theme,width,key,sampled,failures});
      expect.soft(sampled,theme+" "+width+" "+key).toBeGreaterThan(0);
      expect.soft(failures,theme+" "+width+" "+key).toEqual([]);
    }
  }
  return counts;
}

export async function verifyNavigation(page:Page,theme:string) {
  const user=uiResponse("auth/me",new URLSearchParams()) as {permissions:string[]};
  for(const role of ["all","basic","finance","report"]) {
    const permissions=role==="all"?user.permissions:["account.self","inventory.read","order.read","customer.read",
      ...(role==="finance"?["finance.overview.read"]:role==="report"?["report.read"]:[])];
    await page.unroute("**/api/auth/me*");
    await page.route("**/api/auth/me*",r=>r.fulfill({json:{...user,role:"CUSTOM_"+role.toUpperCase(),permissions}}));
    await open(page,theme,1440,"workbench");
    for (const width of role==="all"?[1440,641,640,320,844,390,1440]:[1440,640,641,390,1440]) {
      await page.setViewportSize({width,height:844});
      const keys=(width>640?desktop:mobile).filter(k=>role==="all" || (k==="funds"?role==="finance":k==="operations"?role==="report":true));
      const nav=page.locator("[data-nav-key]:visible");
      await expect.poll(()=>nav.evaluateAll(ns=>ns.map(n=>n.getAttribute("data-nav-key"))),{message:role+" "+width}).toEqual(keys);
      for(const key of [...keys,"workbench"]) {
        const button=page.locator('[data-nav-key="'+key+'"]');
        await button.click();
        await expect(button).toHaveAttribute("aria-current","page");
        await expect(nav.and(page.locator('[aria-current="page"]'))).toHaveCount(1);
        await expect.poll(()=>new URL(page.url()).hash.split(/[/?]/)[1]).toBe(key);
      }
    }
  }
}

export async function verifyRecovery(page:Page, width:number, key:string, status:number|"offline") {
  let failed=0, restored=0, released=false;
  await page.setViewportSize({width,height:844});
  await page.route("**/api/**", route=>{
    if(new URL(route.request().url()).pathname!=="/api/"+key) return route.fallback();
    if(released) {
      restored++;
      return route.fallback();
    }
    failed++;
    return status==="offline" ? route.abort("internetdisconnected")
      : route.fulfill({status,json:{code:"INTERNAL",message:"验收异常"}});
  });
  await page.goto("/#/"+(key==="finance/overview"?"funds":"customers"));
  const retry=page.getByRole("button",{name:/重试|重新加载|再试/}).first();
  await expect(retry).toBeVisible({timeout:12000});
  if(status==="offline") await page.waitForTimeout(3500);
  expect(failed).toBeGreaterThan(0);
  expect(failed).toBeLessThanOrEqual(3);
  await expect(page.locator("body")).not.toContainText(/CORS|端口|后端日志|\/api\/|验收异常/);
  released=true;
  await retry.click();
  await expect(page.locator("body")).toContainText(key==="finance/overview"?/2,?025/:/示例游戏/);
  expect(restored).toBeGreaterThan(0);
  await expect(retry).toBeHidden();
}
