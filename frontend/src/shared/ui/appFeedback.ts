import { useEffect } from "react";
import { adaptiveConfirm } from "@h5/shared/ui/modals/H5ConfirmPanel";
import { registerDuplicatePrompt } from "../api/writeDraft";
import { App } from "antd";
import { message as staticMessage } from "antd";

type Msg = typeof staticMessage;

let ctx: ReturnType<typeof App.useApp> | null = null;

/**
 * 在 <App> 内渲染一次，把 App.useApp() 的反馈实例（继承 ConfigProvider 的
 * locale/theme）绑定到模块级单例。此后全站 message/modal 统一走 App 上下文，
 * 静态方法不再脱离 React 树、丢失中文 locale。
 */
export function AppFeedbackBridge(): null {
  ctx = App.useApp();
  useEffect(() => registerDuplicatePrompt(confirmDuplicatePayment), []);
  return null;
}

function resolveMsg(): Msg {
  return (ctx?.message ?? staticMessage) as Msg;
}

interface MsgFacade {
  success: Msg["success"];
  error: Msg["error"];
  warning: Msg["warning"];
  info: Msg["info"];
  open: Msg["open"];
  destroy: Msg["destroy"];
}

export const appMessage: MsgFacade = {
  success: (...args: Parameters<Msg["success"]>) => resolveMsg().success(...args),
  error: (...args: Parameters<Msg["error"]>) => resolveMsg().error(...args),
  warning: (...args: Parameters<Msg["warning"]>) => resolveMsg().warning(...args),
  info: (...args: Parameters<Msg["info"]>) => resolveMsg().info(...args),
  open: (...args: Parameters<Msg["open"]>) => resolveMsg().open(...args),
  destroy: (...args: Parameters<Msg["destroy"]>) => resolveMsg().destroy(...args),
};

/** 项目标准命令式确认框，复用 App 上下文的 locale/theme；业务代码勿直接用 Modal.confirm。 */
export function appConfirm(options: Parameters<NonNullable<typeof ctx>["modal"]["confirm"]>[0]): Promise<boolean> {
  if (!ctx) return Promise.resolve(false);
  return Promise.resolve(ctx.modal.confirm(adaptiveConfirm(options)));
}


/** 只有主动确认另一笔，才能用原草稿继续本次提交。 */
async function confirmDuplicatePayment(message: string): Promise<boolean> {
  return appConfirm({
    title: "可能重复登记",
    content: message,
    okText: "确认是另一笔",
    cancelText: "返回核对",
    autoFocusButton: "cancel",
  });
}
