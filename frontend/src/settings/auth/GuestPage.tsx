import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { enterGuest, type DemoSnapshot } from "../../shared/api/guest.api";
import { GuestShowcase } from "./GuestShowcase";
import "./GuestPage.css";
import "../../../H5/settings/auth/GuestPage.css";

function GuestPage() {
  const [demo, setDemo] = useState<DemoSnapshot>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    const clear = () => {
      active.current?.abort();
      active.current = null;
      setPending(false);
      setDemo(undefined);
    };
    window.addEventListener("pagehide", clear);
    return () => { window.removeEventListener("pagehide", clear); active.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!demo) return;
    const expiry = Date.now() + demo.seconds * 1000;
    const expire = () => {
      if (Date.now() < expiry) return;
      setDemo(undefined);
      setError("本次体验已结束，请重新输入邀请码");
    };
    const timer = window.setTimeout(expire, demo.seconds * 1000);
    document.addEventListener("visibilitychange", expire);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", expire); };
  }, [demo]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) return;
    const form = event.currentTarget;
    const code = String(new FormData(form).get("code") ?? "").trim();
    if (!code) { setError("请输入邀请码"); return; }
    const controller = new AbortController();
    active.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    setPending(true);
    setError("");
    try {
      const data = await enterGuest(code, controller.signal);
      if (active.current !== controller) return;
      form.reset();
      setDemo(data);
    } catch (err) {
      if (active.current === controller) setError(err instanceof Error && err.constructor === Error
        ? err.message : "连接失败，请检查网络后重试");
    } finally {
      window.clearTimeout(timeout);
      if (active.current === controller) { active.current = null; setPending(false); }
    }
  }
  return <div className="guest">
    <header><div className="guest-brand"><b>宜</b> 宜游轩 ERP <small>游客版</small></div>
      {demo && <button onClick={() => setDemo(undefined)}>退出体验</button>}
    </header>
    {demo ? <GuestShowcase orders={demo.orders} /> : <main className="guest-welcome">
      <section><strong>宜游轩 · 工作室经营管理</strong>
        <h1>从账号入库<br />到成交回款</h1>
        <p>跟着一笔订单，看看库存、客户和资金如何同步变化。</p>
      </section>
      <form onSubmit={submit} autoComplete="off">
        <h2>游客体验</h2><p>仅展示模拟数据，不会产生真实交易。</p>
        <label htmlFor="invite">邀请码</label>
        <input id="invite" name="code" autoCapitalize="characters" placeholder="请输入邀请人提供的邀请码" maxLength={32} required />
        {error && <p role="alert">{error}</p>}
        <button className="guest-primary" disabled={pending}>{pending ? "验证中…" : "进入演示工作室 →"}</button>
        <small>单次体验最长 30 分钟</small>
      </form>
    </main>}
  </div>;
}

createRoot(document.getElementById("root")!).render(<GuestPage />);
