import { execFileSync } from "node:child_process";
import type { APIRequestContext, Page, TestInfo } from "@playwright/test";
import { expect } from "@playwright/test";
import { api, workflow } from "../../support/modal-workflows";
import { fundingAccount } from "../../support/funding-account";
import { orderParticipant } from "../../support/order-participant";

// 按《接口与权限契约》§8.2 固定预期，不从运行中的 /roles 或 /auth/me 反推。
export const preset: Record<string, string[]> = {
  ADMIN: [
    "installment.recover", "installment.default", "installment.waive", "installment.extend", "installment.pay", "installment.settle",
    "artwork.use", "artwork.value.manage", "artwork.configure", "artwork.usage.read", "order.read",
    "inventory.read", "installment.read", "order.export", "inventory.export", "inventory.sale",
    "inventory.cancel", "installment.cancel", "order.link.customer", "order.link.counterparty", "order.create",
    "order.update", "order.event.post", "order.sale", "order.cancel", "order.allocation.read",
    "order.allocation.manage", "installment.export", "wechat.read.team", "wechat.read.all", "counterparty.create",
    "counterparty.update", "counterparty.merge", "lead.create", "lead.update", "lead.close",
    "lead.convert", "wechat.read", "wechat.manage", "wechat.followup", "wechat.export",
    "customer.read", "customer.export", "customer.create", "customer.update", "customer.contact.write",
    "customer.merge", "counterparty.read", "counterparty.manage", "finance.overview.read", "cashflow.read",
    "cashflow.read.studio", "deposit.read", "deposit.read.studio", "rebate.read", "studio.read",
    "reconciliation.read", "finance.detail.read", "finance.center", "deposit.link", "finance.read",
    "cashflow.export", "finance.order.event.post", "finance.transfer", "studio.create", "studio.update",
    "studio.delete", "deposit.post", "deposit.update", "deposit.release", "deposit.loss",
    "reconciliation.create", "reconciliation.resolve", "reconciliation.calibrate", "reconciliation.correct", "payroll.read",
    "payroll.read.all", "payroll.manage", "payroll.confirm", "payroll.pay", "notification.read",
    "notification.profit", "ai-finder.use", "weibo.use", "account.self", "release.read", "investment.read", "report.read",
    "report.export", "user.manage", "user.status", "role.manage", "team.create",
    "team.status", "policy.read", "policy.start-date", "schedule.manage", "dictionary.update",
    "list-column.create", "list-column.source", "order.import", "order.import.edit", "order.import.revert",
    "user.update", "user.reset-password", "policy.manage", "field-definition.manage", "audit.read",
    "pool.manage", "order-type.manage", "option-set.manage",
    "lead.read", "deposit.post.studio", "deposit.update.studio", "deposit.release.studio", "deposit.loss.studio", "deposit.link.studio", "weibo.collect", "weibo.edit", "weibo.publish", "weibo.settings", "report.pnl.read", "report.pnl.export", "report.profit.read", "report.profit.export", "report.performance.read", "report.performance.export", "option-set.ai", "option-set.customer", "option-set.studio", "option-set.reminders", "role.create", "role.status", "role.delete",
  ],
  OPERATOR: [
    "installment.recover", "installment.default", "installment.waive", "installment.extend", "installment.pay", "installment.settle",
    "order.read", "inventory.read", "installment.read", "order.export", "inventory.export",
    "inventory.sale", "inventory.cancel", "installment.cancel", "order.link.customer", "order.link.counterparty",
    "order.create", "order.update", "order.event.post", "order.sale", "order.cancel",
    "order.allocation.read", "installment.export", "wechat.read.all", "lead.create", "lead.update",
    "lead.close", "lead.convert", "wechat.read", "wechat.manage", "wechat.followup",
    "wechat.export", "customer.read", "customer.export", "customer.create", "customer.update",
    "customer.contact.write", "counterparty.read", "finance.overview.read", "cashflow.read", "cashflow.read.studio",
    "deposit.read", "deposit.read.studio", "rebate.read", "studio.read", "reconciliation.read",
    "finance.detail.read", "finance.center", "finance.read", "cashflow.export", "notification.read",
    "notification.profit", "ai-finder.use", "account.self", "release.read", "report.read",
    "report.export", "order.import", "order.import.edit", "order.import.revert",
    "lead.read", "report.pnl.read", "report.pnl.export", "report.profit.read", "report.profit.export", "report.performance.read", "report.performance.export",
  ],
  FINANCE: [
    "installment.pay", "installment.settle",
    "order.read", "inventory.read", "installment.read", "order.export", "inventory.export",
    "installment.cancel", "order.sale", "order.cancel", "installment.export", "wechat.read.all",
    "wechat.read", "wechat.export", "customer.read", "customer.export", "counterparty.read",
    "finance.overview.read", "cashflow.read", "cashflow.read.studio", "deposit.read", "deposit.read.studio",
    "rebate.read", "studio.read", "reconciliation.read", "finance.detail.read", "finance.center",
    "deposit.link", "finance.read", "cashflow.export", "finance.order.event.post", "finance.transfer",
    "studio.create", "studio.update", "studio.delete", "deposit.post", "deposit.update",
    "deposit.release", "deposit.loss", "reconciliation.create", "reconciliation.resolve", "reconciliation.calibrate",
    "reconciliation.correct", "notification.read", "notification.profit", "account.self", "release.read",
    "report.read", "report.export", "audit.read",
    "lead.read", "deposit.post.studio", "deposit.update.studio", "deposit.release.studio", "deposit.loss.studio", "deposit.link.studio", "report.pnl.read", "report.pnl.export", "report.profit.read", "report.profit.export", "report.performance.read", "report.performance.export",
  ],
  AUDITOR: [
    "order.read", "inventory.read", "installment.read", "order.export", "inventory.export",
    "installment.export", "wechat.read.all", "wechat.read", "wechat.export", "customer.read",
    "customer.export", "counterparty.read", "finance.overview.read", "cashflow.read", "cashflow.read.studio",
    "deposit.read", "deposit.read.studio", "rebate.read", "studio.read", "reconciliation.read",
    "finance.detail.read", "finance.center", "finance.read", "cashflow.export", "notification.read",
    "notification.profit", "account.self", "release.read", "report.read", "report.export",
    "policy.read", "policy.start-date", "policy.manage", "audit.read",
    "lead.read", "report.pnl.read", "report.pnl.export", "report.profit.read", "report.profit.export", "report.performance.read", "report.performance.export",
  ],
  VIEWER: [
    "order.read", "inventory.read", "installment.read", "installment.export", "wechat.read.all",
    "wechat.read", "wechat.export", "finance.overview.read", "cashflow.read", "cashflow.read.studio",
    "deposit.read", "deposit.read.studio", "rebate.read", "studio.read", "reconciliation.read",
    "finance.detail.read", "finance.center", "finance.read", "cashflow.export", "notification.read",
    "notification.profit", "account.self", "release.read", "report.read",
    "report.pnl.read", "report.profit.read", "report.performance.read",
  ],
  EMPLOYEE: [
    "order.read", "inventory.read", "installment.read", "order.create", "order.allocation.read",
    "installment.export", "wechat.read.all", "wechat.read", "wechat.manage", "wechat.followup",
    "wechat.export", "customer.read", "counterparty.read", "cashflow.read", "deposit.read",
    "rebate.read", "cashflow.export", "notification.read", "notification.profit", "ai-finder.use",
    "account.self", "release.read", "order.import", "order.import.edit", "order.import.revert",
    "lead.read",
  ],
  SAVED: [
    "audit.read", "cashflow.export", "cashflow.read", "cashflow.read.studio", "counterparty.read",
    "customer.export", "customer.read", "deposit.read", "deposit.read.studio", "finance.center",
    "finance.detail.read", "finance.overview.read", "finance.read", "installment.export", "installment.read",
    "inventory.export", "inventory.read", "order.export", "order.read", "policy.manage",
    "policy.read", "policy.start-date", "rebate.read", "reconciliation.read", "report.export",
    "report.read", "studio.read", "wechat.export", "wechat.read", "wechat.read.all",
    "lead.read", "report.pnl.read", "report.pnl.export", "report.profit.read", "report.profit.export", "report.performance.read", "report.performance.export",
  ],
};

export async function roleFixture(page: Page, request: APIRequestContext, info: TestInfo, role: string) {
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const password = "E2e!" + crypto.randomUUID();
  const mobile = page.viewportSize()!.width <= 640;
  const { call, tag } = workflow(page, request, info);
  const teams = await call("/teams");
  const workspace = teams.find((item: { code: string }) => item.code === "team_01")
    ?? (!teams.length ? await call("/teams", { name: "权限验收工作室" }) : null);
  if (!workspace) throw new Error("权限矩阵需要默认工作室");
  const primary = await fundingAccount(request, api);
  const pool: number = (await call("/pools", { name: "权限" + suffix })).id;
  // 每个端、每个岗位独立账号。只向已校验所有权的临时 E2E 库插入合成数据。
  const seed: { id: number; username: string; code: string; unlinked: number; peer: number; team: number; own: number; other: number } =
    JSON.parse(execFileSync(process.env.ERP_E2E_PYTHON!, ["-c", `
import json, os, sys
from datetime import date
from app.domain import foundation, parties
from app.domain.trade_models.deposit_rebate import Deposit
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session
from scripts.ephemeral_test_db import MARKER, validate_owned_database
from app.core.tokens import hash_password
from app.domain.users import CustomRole, Team, User
from app.domain.wechat import WechatConversation
url = make_url(os.environ["E2E_DATABASE_URL"])
if (os.environ.get("HEIJIN_EPHEMERAL_E2E") != "1" or url.host not in {"127.0.0.1", "localhost", "::1"}
        or not validate_owned_database(url.database or "", "e2e")):
    raise RuntimeError("拒绝非隔离库")
role, pool, primary, suffix, password = json.load(sys.stdin)
with Session(create_engine(url)) as db:
    if db.scalar(text("SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname=current_database()")) != MARKER:
        raise RuntimeError("隔离库标记不匹配")
    default_team = db.scalar(text("SELECT id FROM teams WHERE code='team_01' AND is_active"))
    if default_team is None:
        raise RuntimeError("权限矩阵需要先建立默认工作室")
    if role == "SAVED":
        role = "CUSTOM_SAVED_" + suffix.upper()
        db.add(CustomRole(code=role, name="旧审核岗" + suffix, permissions=["audit.read","cashflow.export","counterparty.read","customer.export","customer.read","finance.read","installment.export","policy.manage","report.export","report.read","wechat.export","wechat.read"]))
    team = Team(code="M" + suffix, name="验收组" + suffix)
    db.add(team)
    db.flush()
    actor = User(username="matrix_" + suffix, display_name="验收" + suffix[:5], role=role,
                 owner_scope="ALL", team_ids=[default_team], pool_ids=[pool, primary], password_hash=hash_password(password))
    peer = User(username="peer_" + suffix, display_name="对象" + suffix[:5], role="VIEWER",
                team_ids=[default_team, team.id], password_hash=hash_password(password))
    db.add_all([actor, peer])
    db.flush()
    def chat(person):
        return WechatConversation(owner_id=person.id, account=person.username, source_id=suffix, name=person.username,
                                  team_id=default_team, kind="GROUP", created_by="e2e", updated_by="e2e")
    own, other = chat(actor), chat(peer)
    unlinked = Deposit(team_id=default_team, pool_id=primary, paid_amount=23, paid_on=date(2026, 11, 12), created_by="e2e", updated_by="e2e")
    db.add_all([own, other, unlinked])
    db.flush()
    result = dict(id=actor.id, username=actor.username, code=role, unlinked=unlinked.id, team=team.id, peer=peer.id, own=own.id, other=other.id)
    db.commit()
    print(json.dumps(result))
`], { input: JSON.stringify([role, pool, primary, suffix, password]), encoding: "utf8", timeout: 30000 }));
  const session = await call("/auth/login", { username: seed.username, password });
  expect(session.user.role).toBe(seed.code);
  expect([...session.user.permissions].sort()).toEqual([...preset[role]].sort());
  await page.addInitScript(alias => {
    if (location.protocol === "http:") localStorage.setItem("hj.dev-user", alias);
  }, role === "SAVED" ? "auditor" : role.toLowerCase());
  await page.route("**/api/**", route => {
    const headers = { ...route.request().headers() };
    delete headers["x-dev-user"];
    return route.continue({ headers: { ...headers, authorization: "Bearer " + session.access_token } });
  });
  const day = "2026-11-12";
  const newOrder = (ref: string, type: "HS" | "TH" = "HS") => call("/orders", { order_type: type, ...orderParticipant(type), owner_id: seed.id, trade_date: day,
    account_snapshot: { game_type: "王者荣耀", channel_region: "测试区", game_account: ref + suffix, game_password: "E2E-pass" },
    form_extra: { business_responsible_ids: [seed.id], sell_delivery_responsible_ids: [seed.id] } });
  const order = await newOrder("matrix_");
  const th = await newOrder("th_", "TH");
  const sale = await newOrder("sale_");
  const stock = await newOrder("stock_");
  const instal = await newOrder("instal_");
  for (const item of [sale, stock, instal]) {
    await call("/orders/" + item.id + "/events", { event_type: "BUY", amount: "100", pool_id: pool,
      occurred_on: day, operator_user_ids: [seed.id] });
  }
  const contract = await call("/installments/stock-sale", { order_id: instal.id, principal: "200", down_payment: "0",
    periods: 1, per_period: "200", first_due_on: day, paid_on: day });
  const orderType = (await call("/order-types")).find((item: { code: string }) => item.code === "HS");
  const [rule] = await call("/profit-allocation/rules");
  const { customer } = await call("/customers", { display_name: tag + "客户", source: "E2E", owner_id: seed.id });
  const party = await call("/counterparties", { display_name: tag + "伙伴", type: "PEER", source: "E2E" });
  const deposits = await Promise.all(["BUSINESS", "STUDIO"].map(ledger_type => call("/deposits", {
    ledger_type, pool_id: pool, amount: String(80 + seed.id), paid_on: day, note: tag,
    counterparty_id: party.id, operator_user_ids: [seed.id],
  })));
  const period = (await call("/payroll/period?on=2026-09-20")).start;
  const employee = "/payroll/periods/" + period + "/employees/" + seed.peer;
  const project = await call("/payroll/projects", { name: tag + "验收奖金", kind: "BONUS" });
  await call(employee + "/items", { project_id: project.id, amount: "18" });
  const settlement = "/payroll/periods/" + period + "/employees/" + seed.id;
  const deduction = await call("/payroll/projects", { name: tag + "扣款", kind: "DEDUCTION" });
  await call(settlement + "/items", { project_id: deduction.id, amount: "10" });
  const existing = await call("/cashflows", { ledger_type: "STUDIO", direction: "IN", pool_id: pool, occurred_on: day,
    amount: "48", category: "OPERATING", operator_user_ids: [seed.id] });
  const preview = await call("/reconciliations/preview?pool_id=" + pool + "&reconciled_on=" + day);
  const pending = await call("/reconciliations", { pool_id: pool, reconciled_on: day, statement_balance: "399",
    expected_system_balance: preview.system_balance,
    reason: tag, operator_user_ids: [seed.id] });
  return { ...seed, workspaceName: workspace.name as string, settlement, th, sale, stock, contract, orderType, rule, primary, existing, pending, employee, period, deposits, pool, day, mobile, tag, role, order: order.id as number, customer, party,
    start: (await call("/profit-allocation/start-date")).start_date,
    schedule: (await call("/workbench/day-schedule")).schedule, dictionary: await call("/business-dictionary") };
}

export type Fixture = Awaited<ReturnType<typeof roleFixture>>;
