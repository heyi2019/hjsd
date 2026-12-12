import { execFileSync } from "node:child_process";
import { expect, type Locator, type Page, type Route } from "@playwright/test";

/** 真实提交，丢弃回执。验证前端只核对原请求，且临时库有对应的已提交记录。 */
export async function submitWithoutReceipt(
  page: Page, path: string, button: Locator, status = 201, authHeaders?: Record<string, string>,
) {
  let writes = 0;
  let key = "";
  let payload: string | null = null;
  let committed: { id?: number; transfer_id?: string } | undefined;
  const origin = new URL(page.url()).origin;
  const target = (url: URL) => url.origin === origin && url.pathname === path;
  const intercept = async (route: Route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    writes++;
    if (writes > 1) return route.abort();
    key = request.headers()["idempotency-key"];
    payload = request.postData();
    // route.fetch 不经过先前注册的凭证注入处理器。受限角色必须沿用其真实凭证。
    const response = await route.fetch({ headers: { ...request.headers(), ...authHeaders }, maxRedirects: 0 });
    expect(response.status()).toBe(status);
    committed = await response.json();
    await route.abort("connectionreset");
  };
  await page.route(target, intercept);
  try {
    const confirmation = page.waitForResponse(r => new URL(r.url()).pathname === path + "/confirmation"
      && r.request().method() === "POST");
    await button.click();
    const result = await confirmation;
    expect(result.status()).toBe(200);
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(result.request().headers()["idempotency-key"]).toBe(key);
    expect(result.request().postData()).toBe(payload);
    const body = await result.json();
    const id = committed?.transfer_id ?? committed?.id;
    expect(id).toBeTruthy();
    expect(body.transfer_id ?? body.id).toBe(id);
    expect(writes).toBe(1);
    verifyCommittedWrite(key, path, id!);
    return body;
  } finally {
    if (!page.isClosed()) await page.unroute(target, intercept);
  }
}

function verifyCommittedWrite(key: string, path: string, id: number | string) {
  execFileSync(process.env.ERP_E2E_PYTHON ?? "python3", ["-c", `
import os, sys
from decimal import Decimal
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from scripts.ephemeral_test_db import MARKER, validate_owned_database
url = make_url(os.environ["E2E_DATABASE_URL"])
if (os.environ.get("HEIJIN_EPHEMERAL_E2E") != "1" or url.host not in {"127.0.0.1", "localhost", "::1"}
        or not validate_owned_database(url.database or "", "e2e")):
    raise RuntimeError("仅允许读取本轮临时 E2E 库")
key, path, expected = sys.argv[1:]
scope = "order.create" if path == "/api/orders" else path.removeprefix("/api/")
with create_engine(url).connect() as db:
    db.execute(text("SET TRANSACTION READ ONLY"))
    marker = db.scalar(text("SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname=current_database()"))
    if marker != MARKER:
        raise RuntimeError("临时库归属校验失败")
    saved = db.execute(text("SELECT response FROM idempotency_records WHERE key=:key AND scope=:scope"),
                       {"key": key, "scope": scope}).scalar_one()
    assert str(saved.get("transfer_id") or saved.get("id")) == expected
    if scope == "transfers":
        rows = db.execute(text("SELECT direction, amount FROM cashflow WHERE source_type='TRANSFER' AND source_id=:ref ORDER BY direction"), {"ref": expected})
        assert list(rows) == [("IN", Decimal(saved["amount"])), ("OUT", Decimal(saved["amount"]))]
    elif scope == "order.create":
        assert db.scalar(text("SELECT order_no FROM orders WHERE id=:id"), {"id": int(expected)})
    elif scope == "rebates":
        row = db.execute(text("SELECT source_order_id, amount FROM rebate_records WHERE id=:id"), {"id": int(expected)}).one()
        assert (row.source_order_id, row.amount) == (saved["source_order_id"], Decimal(saved["amount"]))
    elif scope == "deposits" or scope.endswith("/returns"):
        row = db.execute(text("SELECT paid_amount, returned_amount FROM deposits WHERE id=:id"), {"id": int(expected)}).one()
        assert (row.paid_amount, row.returned_amount) == (Decimal(saved["paid_amount"]), Decimal(saved["returned_amount"]))
    else:
        row = db.execute(text("SELECT flow_no, direction, amount FROM cashflow WHERE id=:id"), {"id": int(expected)}).one()
        assert (row.flow_no, row.direction, row.amount) == (saved["flow_no"], saved["direction"], Decimal(saved["amount"]))
`, key, path, String(id)], { timeout: 10000 });
}
