import { appMessage } from "../../../shared/ui/appFeedback";
import { Form, Input, Space, Upload } from "antd";
import type { UploadFile } from "antd/es/upload/interface";
import dayjs from "dayjs";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { normalizeError } from "../../../shared/api/client";
import type { Account } from "../../../shared/api/types/accounts";
import { BusinessActionModal, BusinessRegistrationForm, BusinessRegistrationSection, ErrorBanner, InlineError } from "../../../shared/ui";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useEmployeeOptions } from "../../../shared/hooks/useEmployeeOptions";
import { useGameReferences } from "../../../shared/hooks/useGameReferences";
import { readImageDataUrl } from "../../../shared/lib/readImageDataUrl";
import "./profile-modal.css";
import "@h5/business/shared/operations/MobileProfileImages.css";

export type OrderProfileTarget = {
  account: Account;
  mode: "description" | "images";
  /** 订单台账入口明确指定的业务订单；库存入口使用账号绑定的来源订单。 */
  orderId?: number;
};

function ProfileContext({ account }: { account: Account }) {
  const { gameLabel } = useGameReferences();
  return (
    <div className="order-profile-context" aria-label="账号上下文">
      <div className="order-profile-context__item"><span>订单编号</span><strong>{account.source_order_no ?? "-"}</strong></div>
      <div className="order-profile-context__item"><span>游戏类型</span><strong>{account.game_type ? gameLabel(account.game_type) : "-"}</strong></div>
      <div className="order-profile-context__item"><span>游戏账号</span><strong>{account.game_account ?? "-"}</strong></div>
    </div>
  );
}

export function OrderProfileModal({
  target,
  onClose,
  onSaved,
  operationSource = "业务中心",
}: {
  target: OrderProfileTarget | null;
  onClose: () => void;
  onSaved: (account: Account, target: OrderProfileTarget) => void;
  operationSource?: string;
}) {
  const descriptionId = useId();
  const [description, setDescription] = useState("");
  const [images, setImages] = useState<UploadFile[]>([]);
  const targetKey = `${target?.account.id ?? "closed"}:${target?.orderId ?? target?.account.source_order_id ?? "none"}:${target?.mode ?? "none"}`;
  const write = useKeyedAsyncAction("profile", targetKey);
  const saving = write.pending;
  const session = useRequestSession(targetKey);
  const initialProfile = useRef<{ description: string | null; images: string[] | null }>({ description: null, images: null });
  const [validationError, setValidationError] = useState<{ message: string } | null>(null);
  const { activeEmployees: employees, error: employeeError, settled, loading: employeesLoading, reloadFresh } = useEmployeeOptions(Boolean(target));
  const employeesReady = settled && !employeesLoading && !employeeError;
  const employeesReadyRef = useRef(employeesReady);
  employeesReadyRef.current = employeesReady;
  const [form] = Form.useForm();

  useLayoutEffect(() => {
    if (!target) return;
    const { account } = target;
    initialProfile.current = {
      description: account.account_description ?? null,
      images: account.account_images ? [...account.account_images] : null,
    };
    setDescription(account.account_description ?? "");
    setImages((account.account_images ?? []).slice(0, 9).map((url, index) => ({
      uid: `${account.id}-${index}`,
      name: `作图${index + 1}`,
      status: "done",
      url,
    })));
    setValidationError(null);
    form.resetFields();
  }, [form, targetKey]);

  async function imageValues(): Promise<string[]> {
    return (await Promise.all(images.slice(0, 9).map(async (file) => {
      if (file.url) return file.url;
      return file.originFileObj ? readImageDataUrl(file.originFileObj) : null;
    }))).filter((item): item is string => Boolean(item));
  }

  async function save() {
    const submittedTarget = target;
    if (!submittedTarget || !employeesReadyRef.current) return;
    const submittedSession = session.current();
    await write.run(async () => {
      setValidationError(null);
      try {
        const values = await form.validateFields();
        if (!session.isCurrent(submittedSession) || !employeesReadyRef.current) return;
        const imagePayload = submittedTarget.mode === "images" ? await imageValues() : null;
        if (!session.isCurrent(submittedSession) || !employeesReadyRef.current) return;
        if (submittedTarget.mode === "images" && !imagePayload?.length) {
          if (session.isCurrent(submittedSession)) setValidationError({ message: "请至少添加一张图片" });
          return;
        }
        const payload = submittedTarget.mode === "description"
          ? { account_description: description }
          : { account_images: imagePayload ?? [] };
        const expectedProfile = submittedTarget.mode === "description"
          ? { account_description: initialProfile.current.description }
          : { account_images: initialProfile.current.images };
        const orderId = submittedTarget.orderId ?? submittedTarget.account.source_order_id;
        if (!orderId) {
          if (session.isCurrent(submittedSession)) setValidationError({ message: "当前账号没有来源订单，无法保存运营资料" });
          return;
        }
        await ordersApi.updateExecution(orderId, {
          profile: payload,
          expected_profile: expectedProfile,
          events: [],
          new_events: [{
            operation_type: submittedTarget.mode === "images" ? "IMAGE" : "DESCRIPTION",
            occurred_at: dayjs().format("YYYY-MM-DDTHH:mm:ss"),
            operator_user_ids: values.operator_user_ids ?? [],
            note: `${operationSource}登记${submittedTarget.mode === "images" ? "作图" : "描述"}`,
          }],
        });
        onSaved({ ...submittedTarget.account, ...payload }, submittedTarget);
        if (session.isCurrent(submittedSession)) close();
        appMessage.success("账号资料已保存");
      } catch (error) {
        if (session.isCurrent(submittedSession)) {
          if (!(error && typeof error === "object" && "errorFields" in error)) setValidationError(normalizeError(error));
        }
        else appMessage.error(`${submittedTarget.account.source_order_no ?? `账号 ${submittedTarget.account.id}`}：保存失败`);
      }
    });
  }

  function close() {
    session.invalidate();
    onClose();
  }

  if (!target) return null;

  return (
    <BusinessActionModal
      fieldCount={target.mode === "images" ? 1 : 2}
      mobileCard
      open={Boolean(target)}
      title={target.mode === "images" ? "作图" : "描述"}
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      okButtonProps={{ disabled: !employeesReady }}
      onCancel={close}
      onOk={() => void save()}
    >
      <InlineError error={validationError} />
      {employeeError ? <ErrorBanner error={{ ...normalizeError(employeeError), message: `员工目录加载失败：${normalizeError(employeeError).message}` }} retrying={employeesLoading} onRetry={() => { void reloadFresh().catch(() => undefined); }} /> : null}
      <BusinessRegistrationForm layout="horizontal" labelAlign="left" labelCol={{ flex: "108px" }} wrapperCol={{ flex: "auto" }} form={form} disabled={saving}>
        <BusinessRegistrationSection title={target.mode === "images" ? "作图信息" : "描述信息"}>
        <ResponsibleEmployeeSelect key={targetKey} name="operator_user_ids" label="操作人" employees={employees} />
      {target.mode === "images" ? (
        <Space className="order-profile-description-editor" direction="vertical" size="middle">
          <ProfileContext account={target.account} />
          <Upload
            disabled={saving}
            listType="picture-card"
            accept="image/*"
            maxCount={9}
            fileList={images}
            beforeUpload={() => false}
            onChange={({ fileList }) => setImages(fileList.slice(0, 9))}
          >
            <span aria-hidden="true">＋</span>
            <div>添加图片</div>
          </Upload>
        </Space>
      ) : (
        <Space className="order-profile-description-editor" direction="vertical" size="middle">
          <ProfileContext account={target.account} />
          <div className="order-profile-description-field">
            <label htmlFor={descriptionId}>账号描述</label>
            <Input.TextArea
              id={descriptionId}
              disabled={saving}
              rows={8}
              maxLength={400}
              showCount
              value={description}
              placeholder="补充账号等级、资源、限制等信息"
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
        </Space>
      )}
        </BusinessRegistrationSection>
      </BusinessRegistrationForm>
    </BusinessActionModal>
  );
}
