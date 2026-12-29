import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { enterGuest, type DemoSnapshot } from "../../shared/api/guest.api";
import { IdentityCodeForm } from "@/shared/ui/IdentityCodeForm";
import { GUEST_ORIGIN } from "@/shared/lib/guestOrigin";

import { ErrorBoundary } from "@/shared/ui/ErrorBoundary";
import { PageLoading } from "@/shared/ui/PageLoading";
import "@/shared/styles/tokens.css";
import "./GuestPage.css";
import "../../../H5/settings/auth/GuestPage.css";

const Workspace = import.meta.env.MODE === "guest" ? lazy(() => import("./guest/GuestWorkspace")) : null;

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
    const restore = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener("pageshow", restore);
    window.addEventListener("pagehide", clear);
    return () => {
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("pagehide", clear);
      active.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!demo) return;
    const expiry = Date.now() + demo.seconds * 1000;
    const expire = () => {
      if (Date.now() < expiry) return;
      window.location.reload();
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
  if (demo && Workspace) return <ErrorBoundary name="guest">
    <Suspense fallback={<PageLoading area="screen" message="正在准备模拟工作室…" />}>
      <Workspace orders={demo.orders} />
    </Suspense>
  </ErrorBoundary>;
  return <div className="guest">
    <header><div className="guest-brand"><b>宜</b> 宜游轩 ERP <small>游客版</small></div>

    </header>
    <main className="guest-welcome">
      <section><strong>宜游轩 · 工作室经营管理</strong>
        <h1>从账号入库<br />到成交回款</h1>
        <p>跟着一笔订单，看看库存、客户和资金如何同步变化。</p>
      </section>
      <IdentityCodeForm onSubmit={submit} pending={pending} label="邀请码" placeholder="请输入邀请人提供的邀请码" error={error}
        submitLabel="进入演示工作室 →" buttonClassName="guest-primary"
        footer={<small>单次体验最长 30 分钟</small>}>
        <h2>游客体验</h2><p>可体验模拟建单、入库和售出。退出后重置，请勿输入真实资料。</p>
      </IdentityCodeForm>
    </main>
  </div>;
}

if (!Workspace) window.location.replace(new URL("/experience/", GUEST_ORIGIN));
else createRoot(document.getElementById("root")!).render(<GuestPage />);
