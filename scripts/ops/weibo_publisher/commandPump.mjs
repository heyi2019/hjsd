// 命令泵：轮询 ERP 命令 API，领取动作 → 投递面板页执行 → 回报进度/结果。
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function createCommandPump({ stateApi, panel, intervalMs = 3000 }) {
  if (!stateApi) return { start() {}, stop() {} };
  const base = stateApi.baseUrl.replace(/\/$/, "") + "/api/workbench/weibo/commands";
  let running = false;
  let timer = null;
  let activeId = null;

  const headers = () => {
    const h = { "Content-Type": "application/json" };
    if (stateApi.token) h.Authorization = `Bearer ${stateApi.token}`;
    else h["X-Dev-User"] = stateApi.devUser || "admin";
    return h;
  };

  async function api(path, options = {}) {
    const res = await fetch(base + path, { ...options, headers: { ...headers(), ...(options.headers || {}) } });
    if (!res.ok) throw new Error(`命令 API ${path} HTTP ${res.status}`);
    return res.json();
  }

  // 面板页通过 __yyxReport 回报进度，这里转成 progress API 调用。
  async function installReporter() {
    await panel.exposeFunction("__yyxReportNode", async (id, progress) => {
      if (id !== activeId) return;
      try { await api(`/${id}/progress`, { method: "POST", body: JSON.stringify({ progress }) }); }
      catch { /* 进度回报失败不影响执行 */ }
    });
    await panel.evaluate(() => {
      window.__yyxReport = (id, progress) => window.__yyxReportNode?.(id, progress);
    });
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      const { command, lease } = await api("/claim", { method: "POST", body: JSON.stringify({ version: "0.8.1" }) });
      if (!command || !lease) return;
      activeId = command.id;
      console.log(`[weibo-runner] 执行命令 ${command.id} ${command.action}`);
      const outcome = await panel.evaluate(cmd => window.__yyxCommand(cmd),
        { id: command.id, action: command.action, payload: command.payload });
      const res = outcome?.ok
        ? { result: outcome.result || {}, error: "" }
        : { result: {}, error: outcome?.error || "执行失败" };
      await api(`/${command.id}/finish`, {
        method: "POST",
        headers: { "X-Weibo-Lease": lease },
        body: JSON.stringify(res),
      });
      console.log(`[weibo-runner] 命令 ${command.id} ${res.error ? "失败: " + res.error : "完成"}`);
    } catch (err) {
      console.log(`[weibo-runner] 命令泵异常：${err?.message || err}`);
    } finally {
      activeId = null;
      running = false;
    }
  }

  return {
    async start() {
      await installReporter();
      await tick();
      timer = setInterval(tick, intervalMs);
    },
    stop() { if (timer) clearInterval(timer); },
  };
}
