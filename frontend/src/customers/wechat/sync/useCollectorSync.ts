import { type CollectorSession } from "../../../shared/api/wechatCollector.api";

import { useCollectorSession } from "./useCollectorSession";

export function useCollectorSync(collector: ReturnType<typeof useCollectorSession>) {
  const {
    session, account, setHasRead, setSessions, setUnsupportedGroups, selected, setSelected,
    sessionLimit, since, incremental, job, setJob, autoEnabled, setAutoEnabled, autoMinutes,
    setPollError, setScopeMessage, action, generation, notified, command
  } = collector;
  const read = async () => {
    const version = generation.current();
    await action.run(async () => {
      let result: { sessions: CollectorSession[]; unsupported_count?: number };
      try {
        result = await command(session, "sessions", sessionLimit === "all" ? { account } : { account, limit: Number(sessionLimit) });
      } catch (error) {
        if (sessionLimit !== "all" && error instanceof Error && error.message === "不支持的操作") throw new Error("当前助手版本不支持按数量读取，请更新微信助手后重试。");
        throw error;
      }
      if (!generation.isCurrent(version)) return;
      setHasRead(true);
      setSessions(result.sessions.filter((item) => {
        const id = item.username.toLowerCase();
        return !id.startsWith("gh_") && !["brandsessionholder", "brandservicesessionholder", "@placeholder_foldgroup", "filehelper", "weixin", "fmessage", "newsapp", "medianote", "floatbottle", "qmessage", "tmessage", "qqmail", "mphelper", "cmb4008205555"].includes(id);
      })); setUnsupportedGroups(result.unsupported_count ?? 0); setSelected([]); setScopeMessage("");
    });
  };
  const restoreScope = async () => {
    const version = generation.current();
    await action.run(async () => {
      const result = await command<{ chats: string[]; remaining: number }>(session, "restore_scope");
      if (!generation.isCurrent(version)) return;
      const chats = result.chats.filter((chat) => !chat.startsWith("gh_"));
      setSelected(chats); setScopeMessage(chats.length === result.chats.length ? `已恢复 ${chats.length} 个会话，其中 ${result.remaining} 个未完成；请核对后同步。` : `已恢复 ${chats.length} 个业务会话，公众号已排除；请核对后同步。`);
    });
  };
  const initialize = async () => {
    const version = generation.current();
    await action.run(async () => {
      await command(session, "init_keys", { account });
      if (generation.isCurrent(version)) { notified.current = false; setPollError(""); setJob({ status: "RUNNING", message: "正在初始化微信连接" }); }
    });
  };
  const start = async () => {
    const version = generation.current();
    await action.run(async () => {
      await command(session, "sync", { account, chats: selected, since, incremental });
      if (generation.isCurrent(version)) { notified.current = false; setPollError(""); setJob({ status: "RUNNING", message: "正在同步" }); }
    });
  };
  const toggleAuto = async () => {
    const version = generation.current();
    await action.run(async () => {
      if (autoEnabled) {
        await command(session, "auto_stop");
        if (generation.isCurrent(version)) setAutoEnabled(false);
      } else {
        await command(session, "auto_start", { account, chats: selected, since, incremental, minutes: autoMinutes });
        if (generation.isCurrent(version)) { setAutoEnabled(true); setJob({ status: "IDLE", message: "自动同步已开启，首次同步将在一个间隔后执行" }); }
      }
    });
  };
  const respond = async (confirmed: boolean) => {
    const confirmation = job?.confirmation;
    if (!confirmation) return;
    const version = generation.current();
    await action.run(async () => { await command(session, "confirm_attachment", { id: confirmation.id, confirmed }); if (generation.isCurrent(version)) setJob({ status: "RUNNING", message: "正在同步" }); });
  };
  return { read, restoreScope, initialize, start, toggleAuto, respond };
}
