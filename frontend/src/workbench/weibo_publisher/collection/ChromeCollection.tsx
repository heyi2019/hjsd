import { Alert, Space, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { collectionPlan, collectionDefaults, type CollectionForm } from "./collectionPlan";
import { weiboWorkbenchApi } from "@/shared/api/weiboWorkbench.api";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { useSession } from "@/shared/state/session";
import { StatusTag } from "@/shared/ui/StatusTag";

import { chromeRuntime, extension, readChrome, type Merchant } from "./chromeReader";

function useChromeStatus() {
  const session = useRequestSession("chrome-status");
  const [state, setState] = useState<Merchant | "checking" | "offline">("checking");
  const [checking, setChecking] = useState(false);
  const check = useCallback(async () => {
    const token = session.start();
    setChecking(true);
    let timer: number | undefined;
    try {
      const reply = await Promise.race([
        chromeRuntime()?.sendMessage(extension, "connection-status"),
        new Promise<undefined>(resolve => { timer = window.setTimeout(resolve, 3500); }),
      ]);
      if (!session.isCurrent(token)) return;
      setState(reply?.connected === true ? reply.merchant ?? "unknown" : "offline");
    } catch {
      if (session.isCurrent(token)) setState("offline");
    } finally {
      window.clearTimeout(timer);
      if (session.isCurrent(token)) setChecking(false);
    }
  }, [session]);
  useEffect(() => {
    const refresh = () => { if (!document.hidden) void check(); };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, 30000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [check]);
  return { state, checking, check };
}

type Props = { form: CollectionForm; revision: string; reload: () => Promise<void>; disabled: boolean; onBusy: (value: boolean) => void };

export function ChromeCollection({ form, revision, reload, disabled, onBusy }: Props) {
  const connection = useChromeStatus();
  const offline = connection.state === "offline";
  const checking = connection.state === "checking";
  const request = useRequestSession("chrome-page");
  const locked = useRef(false);
  const [phase, setPhase] = useState<"idle" | "waiting" | "reading">("idle");
  const { dataOwnerKey } = useSession();
  const reportKey = "weibo.chrome.report." + dataOwnerKey;
  const [notice, setNotice] = useState<{ type: "error" | "success" | "info" | "warning"; message: string } | undefined>(() => {
    try {
      const report = JSON.parse(sessionStorage.getItem(reportKey) || "null");
      if (report?.revision === revision && typeof report.message === "string") {
        return { type: report.warning ? "warning" : "info", message: "上次采集 · " + report.message };
      }
    } catch { /* 浏览器禁用存储时只显示本次回执。 */ }
  });
  const busy = phase !== "idle";
  useEffect(() => onBusy(busy), [onBusy, busy]);
  function cancel() {
    request.invalidate();
    locked.current = false;
    setPhase("idle");
  }
  async function run(delay: number) {
    if (locked.current || disabled) return;
    locked.current = true;
    const { token, signal } = request.startRead();
    setNotice(undefined);
    let saved = 0, shots = 0, incomplete = 0, failed = 0, empty = 0;
    try {
      const { minCost, maxCost, system, within, from, until, pages } = form;
      const plan = collectionPlan({ ...collectionDefaults, minCost, maxCost, system, within, from, until, pages });
      if (delay) {
        setPhase("waiting");
        const deadline = Date.now() + delay;
        await new Promise<void>(resolve => {
          const timer = window.setTimeout(resolve, delay);
          signal.addEventListener("abort", () => { window.clearTimeout(timer); resolve(); }, { once: true });
        });
        if (!request.isCurrent(token)) return;
        if (Date.now() > deadline + 60000) throw new Error("浏览器休眠，已跳过本次采集。");
      }
      setPhase("reading");
      let current = revision;
      const seen = new Set<string>();
      const at = Date.now();
      for (let page = 1; page <= plan.pages; page++) {
        setNotice({ type: "info", message: `正在读取第 ${page} 页商品详情…` });
        const list = await readChrome({ action: "wangzhe-page", page, filters: plan.filters, at });
        if (!request.isCurrent(token)) return;
        if (!list.batch || !list.items) throw new Error("未收到号库商品清单。");
        incomplete += list.skipped || 0;
        for (const [index, row] of list.items.entries()) {
          if (seen.has(row.goods)) continue;
          seen.add(row.goods);
          setNotice({ type: "info", message: `第 ${page} 页 · 正在读取游戏截图 ${index + 1}/${list.items.length}，已保存 ${saved} 件。` });
          const result = await readChrome({ action: "wangzhe-photos", batch: list.batch, goods: row.goods });
          if (!request.isCurrent(token)) return;
          if (result.error === "photo") { failed++; continue; }
          if (!result.images?.length) { empty++; continue; }
          const { goods, cost, game, title, camp, original, display, listedAt } = row;
          const imported = await weiboWorkbenchApi.importChromePage(current, [{
            goods, cost, game, title, camp, original, display, listedAt, images: result.images, filtered: result.filtered ?? 0,
          }], signal);
          if (!request.isCurrent(token)) return;
          current = imported.revision;
          saved += imported.count;
          shots += result.images.length;
        }
        if (!list.next) break;
      }
      const reasons = [
        incomplete && `详情不完整 ${incomplete} 件`,
        failed && `截图读取失败 ${failed} 件`,
        empty && `无可用游戏截图 ${empty} 件`,
      ].filter(Boolean).join("，");
      const message = saved || reasons
        ? `已同步 ${saved} 件王者荣耀商品、${shots} 张游戏截图，未入队。` + (reasons ? `已跳过商品中，${reasons}。` : "")
        : "没有符合当前筛选条件的在售商品。";
      setNotice({ type: reasons ? "warning" : saved ? "success" : "info", message });
      try {
        sessionStorage.setItem(reportKey, JSON.stringify({ revision: current, message, warning: !!reasons }));
      } catch { /* 不因会话存储不可用影响已保存的结果。 */ }
    } catch (error) {
      if (request.isCurrent(token)) setNotice({ type: "error", message:
        (saved ? `已保存 ${saved} 件，后续采集中止。` : "") + (error instanceof Error ? error.message : "采集失败") });
    } finally {
      if (saved && request.isCurrent(token)) await reload();
      if (request.isCurrent(token)) { locked.current = false; setPhase("idle"); }
    }
  }
  return <ListPanelCard className="ui-list-card--actions weibo-chrome" title="本机 Chrome 采集"
    titleExtra={<span aria-live="polite"><Space wrap>
      <StatusTag status={connection.state} label={checking ? "扩展检测中" : offline ? "扩展未连接" : "扩展已连接"}
        color={checking ? "processing" : offline ? "error" : "success"} />
      {!offline && !checking && <StatusTag status={connection.state}
        label={connection.state === "panel" ? "氪金联盟已登录" : connection.state === "login" ? "氪金联盟需登录" : "氪金联盟登录待确认"}
        color={connection.state === "panel" ? "success" : connection.state === "login" ? "warning" : "default"} />}
    </Space></span>}
    createAction={<PermissionButton permission="weibo.collect" loading={connection.checking}
      onClick={() => void connection.check()}>检测连接</PermissionButton>}
    help="连接状态来自当前 Chrome 的只读扩展。登录状态根据已打开的氪金联盟官网页面判断，实际权限以采集时为准。按下方折后价、系统、上架时间和页数筛选王者荣耀。定时任务使用点击时的条件，不保存每日计划。">
    <Space direction="vertical">
      <Space wrap>
        <a href="https://kejinlianmeng.com/panel" target="_blank" rel="noopener noreferrer">登录氪金联盟官网 ↗</a>
        <PermissionButton permission="weibo.collect" disabled={disabled || busy} loading={phase === "reading"}
          onClick={() => void run(0)}>{form.pages === "1" ? "采集第一页" : "按条件采集"}</PermissionButton>
        {phase === "waiting" ? <PermissionButton permission="weibo.collect" onClick={cancel}>取消本次定时</PermissionButton>
          : <PermissionButton permission="weibo.collect" disabled={disabled || busy} onClick={() => void run(60000)}>1 分钟后采集一次</PermissionButton>}
      </Space>
      <Typography.Text type="secondary">{phase === "waiting" ? "等待采集，请保持此页打开。离开会取消本次定时。" :
        offline ? "请在当前 Chrome 启用或重新加载号库只读采集扩展，再刷新 ERP。" :
        "按下方条件采集王者荣耀在售商品、描述和游戏截图，不入队、不发布。"}</Typography.Text>
      {notice && <Alert showIcon {...notice} />}
    </Space>
  </ListPanelCard>;
}
