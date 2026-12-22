/** 建单外侧确认弹窗：复核、复购回流与放弃未保存内容（拆分自 CreateBusinessModal）。 */
import type { FormInstance } from "antd";
import type { MutableRefObject } from "react";
import type { FieldConfigMap } from "../../../../shared/forms/configurable-field/context";
import type { NormalizedError } from "../../../../shared/api/client";
import { ConfirmDialog } from "../../../../shared/ui";
import type { useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import type { RepurchaseState, ReviewState } from "./useCreateOrderSubmit";

export function CreateConfirmDialogs({
  review, repurchasePrompt, abandonConfirmOpen, config, configReady, configError,
  session, form, setReview, setRepurchasePrompt, setAbandonConfirmOpen, setLoadError,
  repurchaseSession, submitErrorVisible, submit, close,
}: {
  review: ReviewState | null;
  repurchasePrompt: RepurchaseState | null;
  abandonConfirmOpen: boolean;
  config: FieldConfigMap;
  configReady: boolean;
  configError: NormalizedError | null;
  session: ReturnType<typeof useRequestSession>;
  form: FormInstance;
  setReview: (value: ReviewState | null) => void;
  setRepurchasePrompt: (value: RepurchaseState | null) => void;
  setAbandonConfirmOpen: (value: boolean) => void;
  setLoadError: (error: NormalizedError | null) => void;
  repurchaseSession: MutableRefObject<number | null>;
  submitErrorVisible: MutableRefObject<boolean>;
  submit: (
    values: Record<string, unknown>,
    confirmedPayload?: Parameters<typeof import("../../../../shared/api/orders-api/orders").ordersApi.create>[0],
    reviewed?: boolean,
  ) => Promise<void>;
  close: () => void;
}) {
  return <>
    <ConfirmDialog
      open={Boolean(review && session.isCurrent(review.token))}
      title="请复核建单信息"
      description={review?.lines.map((line, index) => <div key={index}>{line}</div>)}
      okText="确认建单"
      cancelText="返回修改"
      onCancel={() => setReview(null)}
      onConfirm={async () => {
        setReview(null);
        if (!review || !session.isCurrent(review.token)) return;
        if (!configReady || review.config !== config) {
          setLoadError({ code: "FORM_VALIDATION", message: "字段配置已更新，请检查后重新提交" });
          return;
        }
        await submit(review.values, undefined, true);
      }}
    />
    <ConfirmDialog
      open={Boolean(repurchasePrompt)}
      title="检测到重复游戏账号"
      description={<><div>{`历史账号「${repurchasePrompt?.gameAccount ?? ""}」已售出，可作为复购回流重新入库。请确认是否继续建单。`}</div>{!configReady ? <div>{configError ? "字段配置加载失败，请返回后重试。" : "字段配置正在加载，请稍后确认。"}</div> : null}</>}
      okText="是，继续建单"
      cancelText="否，返回修改"
      onConfirm={async () => {
        const prompt = repurchasePrompt;
        if (!prompt || !configReady) return;
        form.setFields([{ name: "game_account", errors: [] }]);
        const sortedConfig = (value: FieldConfigMap) => Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
        if (JSON.stringify(sortedConfig(config)) !== JSON.stringify(sortedConfig(prompt.config))) {
          setRepurchasePrompt(null);
          submitErrorVisible.current = true;
          setLoadError({ code: "FORM_VALIDATION", message: "字段配置已更新，请检查后重新提交" });
          return;
        }
        setLoadError(null);
        setRepurchasePrompt(null);
        repurchaseSession.current = session.current();
        await submit(prompt.values, { ...prompt.payload, confirm_repurchase: true });
      }}
      onCancel={() => setRepurchasePrompt(null)}
    />
    <ConfirmDialog
      open={abandonConfirmOpen}
      title="放弃未保存的建单内容？"
      description="选择「放弃」将关闭表单，本次填写的内容不会保存。"
      okText="放弃"
      cancelText="继续编辑"
      danger
      onConfirm={async () => { setAbandonConfirmOpen(false); close(); }}
      onCancel={() => setAbandonConfirmOpen(false)}
    />
  </>;
}
