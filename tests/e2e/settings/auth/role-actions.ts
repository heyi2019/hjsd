import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { importWorkbook } from "../../support/import-workbook";
import { orderParticipant } from "../../support/order-participant";
import { preset, type Fixture } from "./role-fixtures";

type Result = { code: string; expected: boolean; ok: boolean; path: string; status: number; detail: string };

export async function verifyRequests(page: Page, f: Fixture, surfaces: Record<string, string[]>) {
  const projectVersion = readFileSync(resolve(__dirname, "../../../../VERSION"), "utf8").trim();
  const expected = (code: string) => preset[f.role].includes(code);
  const rows: Result[] = [];
  const check = (code: string, value: boolean, path: string) => {
    rows.push({ code, expected: expected(code), ok: value === expected(code), path, status: 0, detail: value ? "可见" : "隐藏" });
  };
  for (const [key, label] of Object.entries({ recover: "登记回收", default: "登记违约", waive: "减免", extend: "延期", pay: "登记收款", settle: "提前结清" })) {
    check("installment." + key, surfaces.permissions?.includes(label) ?? false, "用户中心");
  }
  for (const [code, label] of Object.entries({"deposit.post.studio": "工作室押金 · 登记", "deposit.update.studio": "工作室押金 · 编辑", "deposit.release.studio": "工作室押金 · 释放", "deposit.loss.studio": "工作室押金 · 登记损失", "deposit.link.studio": "工作室押金 · 补关联合作方", "weibo.collect": "采集商品", "weibo.edit": "编辑商品", "weibo.publish": "提交发布", "weibo.settings": "维护铺货设置", "option-set.customer": "维护客户建档选项", "option-set.studio": "维护工作室收支科目", "option-set.reminders": "维护业务提醒配置"})) {
    check(code, surfaces.permissions?.includes(label) ?? false, "用户中心");
  }
  check("option-set.manage", surfaces.permissions?.includes("管理选项词典") ?? false, "用户中心");
  check("account.self", !!surfaces.permissions, "用户中心");
  check("finance.center", !!surfaces.funds?.includes("资金明细") && surfaces.funds.includes("押金"), "资金中心 → 明细、押金");
  check("ai-finder.use", surfaces.workbench.includes("AI 找号"), "工作台 → AI 找号");
  check("weibo.use", surfaces.permissions?.includes("使用微博铺货") ?? false, "用户中心 → 使用微博铺货");
  const { id, day, pool: pool_id, tag, order, customer, party } = f;
  const operator_user_ids = [id];
  // 只在前置操作被拒绝时使用占位编号。未授权请求必须返回明确的权限错误。
  const absent = 2_100_000_000;
  const send = async (code: string, path: string, method = "GET", data?: object) => {
    const r = await page.evaluate(async ({ path, method, data, upload }) => {
      const headers: Record<string, string> = { "Idempotency-Key": crypto.randomUUID() };
      let body: string | FormData | undefined;
      if (upload) {
        body = new FormData();
        body.append("file", new Blob([Uint8Array.from(atob(upload), c => c.charCodeAt(0))]), "example.xlsx");
        body.append("edits", JSON.stringify({ 0: { 入库时间: "2026-11-13" } }));
        body.append("existing", "skip");
        if (path.endsWith("/preview")) body.append("editable", "true");
        else for (const [key, value] of Object.entries(data ?? {})) {
          if (value) body.append(key, String(value));
        }
      } else if (data) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(data);
      }
      const response = await fetch("/api" + path, { method, headers, body });
      const json = response.status !== 204 && response.headers.get("Content-Type")?.includes("json") ? await response.json() : null;
      return { status: response.status, json };
    }, { path, method, data, upload: code === "order.import.edit" ? importWorkbook({
      主订单信息: [["业务类型", "入库操作人", "入库时间", "回收价", "提号价"], ["代挂", f.username, day, "", ""]],
    }).toString("base64") : "" });
    const allowed = expected(code);
    const found = r.status >= 200 && r.status < 300;
    const denied = r.status === 403 && r.json?.code === "PERMISSION_DENIED";
    rows.push({ code, expected: allowed, path: method + " " + path, status: r.status,
      ok: allowed ? found : denied,
      detail: found ? "成功" : denied ? "权限拒绝" :
        JSON.stringify(r.json ?? {}).slice(0, 250) });
    return r.json;
  };
  const post = (code: string, path: string, body: object) => send(code, path, "POST", body);
  const put = (code: string, path: string, body: object) => send(code, path, "PUT", body);
  const patch = (code: string, path: string, body: object) => send(code, path, "PATCH", body);
  for (const [code, path] of Object.entries({
    "artwork.use": "/artwork/runtime", "artwork.configure": "/artwork-settings/configuration",
    "artwork.usage.read": "/artwork-settings/usage", "order.read": "/orders", "inventory.read": "/stocks/inventory/ledger",
    "installment.read": "/installments", "order.export": "/orders/export.csv?mode=full",
    "inventory.export": "/stocks/inventory/ledger/export.csv?mode=full", "installment.export": "/installments/export.csv",
    "order.allocation.read": "/orders/" + order + "/profit-allocations",
    "customer.read": "/customers", "customer.export": "/customers/export.csv", "counterparty.read": "/counterparties/page",
    "wechat.read": "/wechat/conversations", "wechat.export": "/wechat/conversations/" + f.own + "/export",
    "finance.read": "/reports/business-pnl", "finance.overview.read": "/finance/overview",
    "cashflow.read": "/cashflows?ledger_type=BUSINESS", "cashflow.read.studio": "/cashflows?ledger_type=STUDIO",
    "cashflow.export": "/cashflows/export.csv?ledger_type=BUSINESS", "rebate.read": "/rebates",
    "studio.read": "/cashflows/studio-summary", "reconciliation.read": "/reconciliations/page",
    "finance.detail.read": "/orders/" + order + "/cashflow-details?scope=all",
    "payroll.read": "/payroll/periods/" + f.period, "payroll.read.all": f.employee,
    "notification.read": "/notifications/inbox", "notification.profit": "/notifications/profit-details?ids=1",
    "release.read": "/auth/release-acknowledgement?version=" + encodeURIComponent(projectVersion) + "&platform=" + (f.mobile ? "h5" : "pc"),
    "lead.read": "/leads/page", "report.pnl.read": "/reports/monthly-pnl", "report.pnl.export": "/reports/monthly-pnl/export.csv",
    "report.profit.read": "/reports/order-profit", "report.profit.export": "/reports/order-profit/export.csv",
    "report.performance.read": "/reports/analysis?dimension=ranking", "report.performance.export": "/reports/analysis/ranking/export.csv",
    "investment.read": "/reports/investment",
    "report.read": "/reports/commission", "report.export": "/reports/commission/export.csv", "order.import": "/order-imports/history",
    "policy.read": "/profit-allocation/rules", "audit.read": "/audit-logs", "option-set.ai": "/ai-configuration",
  })) await send(code, path);
  const pending = await page.evaluate(async () => {
    const r = await fetch("/api/notifications/pending-order");
    return { status: r.status, code: (await r.json()).code };
  });
  const notice = rows.find(row => row.code === "notification.profit")!;
  notice.ok &&= expected("order.allocation.read") ? pending.status === 200 :
    pending.status === 403 && pending.code === "PERMISSION_DENIED";
  notice.detail += "，跳转整单分润 " + pending.status;
  const other = await send("wechat.read.all", "/wechat/conversations?conversation_id=" + f.other);
  rows.at(-1)!.ok &&= other?.items?.some((item: { id: number }) => item.id === f.other);
  // 预设均已授权全部会话，团队范围受其覆盖。团队独立生效另由真实成员关系的集成用例验证。
  check("wechat.read.team", surfaces.permissions?.includes("查看团队微信会话") ?? false, "团队微信开关（全员范围优先）");
  const deposits = await send("deposit.read", "/deposits/page?limit=100&pool_id=" + pool_id);
  const contains = (index: number) => !!deposits?.items?.some((d: { id: number }) => d.id === f.deposits[index].id);
  const one = 80 + id;
  const total = (expected("deposit.read.studio") ? 2 : 1) * one;
  rows.at(-1)!.ok &&= contains(0) && deposits?.totals?.paid === total + ".00" && deposits?.totals?.held === total + ".00";
  rows.at(-1)!.detail = "在押 " + deposits?.totals?.held + "，预期 " + total + ".00";
  check("deposit.read.studio", contains(1), "GET /deposits/page · 工作室记录");
  await put("artwork.value.manage", "/artwork/skin-values", { name: tag, quality: "史诗", source: "E2E", priority: 3, expected_revision: 0 });
  await post("order.create", "/orders", { order_type: "HS", ...orderParticipant("HS"), owner_id: id, trade_date: day,
    account_snapshot: { game_type: "王者荣耀", channel_region: "测试区", game_account: "act_" + tag, game_password: "E2E-pass" },
    form_extra: { business_responsible_ids: [id], sell_delivery_responsible_ids: [id] } });
  await patch("order.update", "/orders/" + order + "/execution-edit", {
    events: [], orders: [{ order_id: order, note: tag, expected: { note: null } }],
  });
  await post("inventory.sale", "/orders/" + f.stock.id + "/stock-sale", { amount: "200", occurred_on: day, pool_id, operator_user_ids });
  await post("installment.cancel", "/installments/" + f.contract.id + "/cancel", { cancelled_on: day, refund_amount: "0", reason: tag, operator_user_ids });
  await post("order.link.customer", "/orders/" + order + "/customer-roles", { customer_id: customer.id, role: "BUYER" });
  await post("order.link.counterparty", "/orders/" + f.th.id + "/counterparty-roles", { counterparty_id: party.id, role: "PEER" });
  const money = { pool_id, occurred_on: day, direction: "IN", amount: String(100 + id), operator_user_ids, category: "OTHER" };
  await post("order.event.post", "/orders/" + order + "/cashflows/confirmation", money);
  await post("finance.order.event.post", "/cashflows/confirmation", money);
  await post("inventory.cancel", "/orders/" + order + "/cancel", { reason: "验收" });
  const events = "/orders/" + f.sale.id + "/events";
  const sale = await post("order.sale", events, { event_type: "SELL", pool_id, amount: "200", occurred_on: day, operator_user_ids });
  await post("order.allocation.manage", "/orders/" + f.sale.id + "/profit-allocations/convert",
    { direction: "RATE_TO_AMOUNT", value: "10" });
  const cancellation = await post("order.cancel", events, { event_type: "CANCEL", pool_id, amount: "25", occurred_on: day, operator_user_ids,
    offset_event_id: sale.event?.id ?? absent, finalize_sale_cancel: true, reason: tag });
  if (expected("order.cancel") && !expected("order.event.post")) {
    const refund = rows.at(-1)!;
    refund.ok = refund.status === 403 && cancellation.code === "PERMISSION_DENIED"
      && cancellation.message === "财务只能登记买号或售出事件";
    refund.detail = "已勾选，但缺少登记订单事件。接口返回 " + cancellation.message;
  }
  const chat = "/wechat/conversations/" + f.own;
  await put("wechat.manage", chat + "/customers", { customer_ids: [customer.id], expected_customer_ids: [] });
  await post("wechat.followup", chat + "/followups", { customer_id: customer.id, expected_latest_id: null, change_status: false, note: tag });
  const created = await post("customer.create", "/customers", { display_name: tag + "新增", source: "E2E" });
  const updated = await patch("customer.update", "/customers/" + customer.id, { note: tag, expected_revision: customer.revision });
  const contacted = await patch("customer.contact.write", "/customers/" + customer.id, { contact_name: tag, expected_revision: updated.revision || customer.revision });
  await post("customer.merge", "/customers/" + (created.customer?.id ?? absent) + "/merge", {
    target_customer_id: customer.id, reason: tag, expected_source_revision: created.customer?.revision ?? "missing",
    expected_target_revision: contacted.revision ?? updated.revision ?? customer.revision,
  });
  const newParty = await post("counterparty.create", "/counterparties", { display_name: tag + "新增", type: "PEER", source: "E2E" });
  const updatedParty = await patch("counterparty.update", "/counterparties/" + party.id, { note: tag, expected_revision: party.revision });
  await post("counterparty.merge", "/counterparties/" + (newParty.id ?? absent) + "/merge", {
    target_counterparty_id: party.id, reason: tag, expected_source_revision: newParty.revision ?? "missing",
    expected_target_revision: updatedParty.revision ?? party.revision,
  });
  const lead = await post("lead.create", "/leads", { customer_id: customer.id, target: tag, request_type: "FIND_ACCOUNT", operator_user_ids });
  const leadPath = "/leads/" + (lead.id ?? absent);
  const updatedLead = await patch("lead.update", leadPath, { target: tag + "改", expected_revision: lead.revision });
  await send("lead.convert", leadPath + "/order-options");
  await post("lead.close", leadPath + "/close", { reason: tag, operator_user_ids, expected_revision: updatedLead.revision ?? lead.revision ?? "missing" });
  await post("finance.transfer", "/transfers", { source_pool_id: f.primary, target_pool_id: pool_id, occurred_on: day,
    operator_user_ids, amount: "20", note: tag });
  const studio = { ...money, ledger_type: "STUDIO", category: "OPERATING", note: tag };
  await post("studio.create", "/cashflows", studio);
  const editPath = "/cashflows/" + f.existing.id;
  const editedStudio = await put("studio.update", editPath, { ...studio, amount: "49", expected_revision: f.existing.revision });
  await send("studio.delete", editPath, "DELETE", { expected_revision: editedStudio.revision ?? f.existing.revision,
    expected: { pool_id, occurred_on: day, direction: "IN", amount: editedStudio.amount ?? f.existing.amount } });
  const deposit = { paid_on: day, amount: String(id + 300), pool_id, operator_user_ids, counterparty_id: party.id };
  await post("deposit.post", "/deposits", deposit);
  const dep = "/deposits/" + f.deposits[0].id;
  const d = await put("deposit.update", dep, { ...deposit, amount: "64", expected_revision: f.deposits[0].revision });
  const part = await post("deposit.release", dep + "/returns", { released_on: day, amount: "1", operator_user_ids, expected_revision: d.revision });
  await post("deposit.loss", dep + "/losses", { lost_on: day, amount: "2", operator_user_ids, expected_revision: part.revision, category: "OPERATING_COST", reason: tag });
  await patch("deposit.link", "/deposits/" + f.unlinked + "/counterparty", { counterparty_id: party.id });
  await patch("counterparty.manage", "/counterparties/" + party.id + "/status?active=false", { expected_revision: updatedParty.revision ?? party.revision });
  await post("reconciliation.resolve", "/reconciliations/" + f.pending.id + "/resolve", { reason: tag, operator_user_ids });
  const reconciled_on = "2026-11-13";
  const expected_system_balance = expected("reconciliation.create") ? await page.evaluate(async params => {
    const response = await fetch("/api/reconciliations/preview?" + new URLSearchParams(params));
    if (!response.ok) throw new Error("对账预览失败 " + response.status);
    return (await response.json()).system_balance;
  }, { pool_id: String(pool_id), reconciled_on }) : "0";
  const rec = { pool_id, reconciled_on, statement_balance: "500", reason: tag, operator_user_ids, expected_system_balance };
  const statement = await post("reconciliation.create", "/reconciliations", rec);
  const calibrated = await post("reconciliation.calibrate", "/reconciliations", { ...rec, reconciled_on: "2026-11-14", adjust_balance: true, expected_system_balance: statement.system_balance });
  await post("reconciliation.correct", "/reconciliations/" + (calibrated.id ?? absent) + "/corrections",
    { statement_balance: "501", expected_correction_id: null, reason: tag });
  await post("payroll.manage", "/payroll/projects", { name: tag + "项目", kind: "BONUS" });
  await post("payroll.confirm", f.settlement + "/settle", {});
  await post("payroll.pay", f.employee + "/payments", { pool_id, occurred_on: "2026-10-16", amount: "18" });
  const preview = await post("order.import.edit", "/order-imports/preview", {});
  let batchId = absent;
  if (expected("order.import.edit")) {
    const batch = await post("order.import.edit", "/order-imports/execute", {
      expected_revision: preview.revision, numbering_token: preview.numbering_token,
    });
    const executed = rows.pop()!;
    rows.at(-1)!.ok &&= executed.ok && batch.created === 1;
    rows.at(-1)!.detail += "，执行导入 " + executed.status + " " + executed.detail;
    batchId = batch.batch_id ?? absent;
  }
  await post("order.import.revert", "/order-imports/history/" + batchId + "/revert", {});
  if (f.rule) {
    const { id: ruleId, ...rule } = f.rule;
    await put("policy.manage", "/profit-allocation/rules/" + ruleId, { ...rule, expected: rule });
  } else {
    await post("policy.manage", "/profit-allocation/rules", { rule_type: "profit_allocation_rule_01", starts_on: "2099-01-01" });
  }
  await put("policy.start-date", "/profit-allocation/start-date", { start_date: f.start, expected_start_date: f.start });
  await put("schedule.manage", "/workbench/day-schedule", { schedule: f.schedule, expected_schedule: f.schedule });
  await put("dictionary.update", "/business-dictionary", { overrides: f.dictionary.overrides, expected_revision: f.dictionary.revision });
  await post("pool.manage", "/pools", { name: tag + "新账户" });
  await patch("order-type.manage", "/order-types/" + f.orderType.id, { name: f.orderType.name });
  const field_key = "check_" + f.username;
  await post("field-definition.manage", "/order-form-fields", { order_type_code: "HS", field_key, field_type: "TEXT", label: tag });
  await post("list-column.create", "/list-columns/LEDGER/custom", { field_key, source_scope: "HS", label: tag });
  await put("list-column.source", "/list-columns/LEDGER/custom/extra:" + field_key + "/source", { source_scope: "HS" });
  const newRole = await post("role.create", "/roles", { name: tag + "新角色", permissions: [] });
  const rolePath = "/roles/" + (newRole.code ?? "CUSTOM_MISSING");
  const updatedRole = await put("role.manage", rolePath, { name: tag + "新角色", permissions: [], expected_revision: newRole.revision });
  await patch("role.status", rolePath + "/status", { is_active: false, expected_revision: updatedRole.revision });
  await send("role.delete", rolePath, "DELETE");
  await post("team.create", "/teams", { name: tag + "新团队" });
  await patch("team.status", "/teams/" + f.team, { is_active: false });
  await post("user.manage", "/users", { username: "new_" + f.username, password: crypto.randomUUID(), display_name: tag, role: "VIEWER" });
  await patch("user.update", "/users/" + f.peer, { display_name: tag });
  await post("user.reset-password", "/users/" + f.peer + "/reset-password", { password: crypto.randomUUID() });
  await patch("user.status", "/users/" + f.peer, { is_active: false });
  return rows;
}
