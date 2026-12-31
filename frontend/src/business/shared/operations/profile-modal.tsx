import { EvidencePreview } from "@/shared/forms/evidence/EvidencePreview";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { FileTextOutlined, PictureOutlined, EditOutlined, PlusOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { appMessage } from "../../../shared/ui/appFeedback";
import { Form, Input, Space, Upload } from "antd";
import type { UploadFile } from "antd/es/upload/interface";
import dayjs from "dayjs";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { normalizeError } from "../../../shared/api/client";
import type { Account } from "../../../shared/api/types/accounts";
import { BusinessRegistrationModal, BusinessRegistrationSection, ErrorBanner, InlineError, PermissionButton } from "../../../shared/ui";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import { useSession } from "../../../shared/state/session";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { useModalDiscard } from "../../../shared/ui/modals/useModalDiscard";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useEmployeeOptions } from "../../../shared/hooks/useEmployeeOptions";
import { useFileReadSignal } from "../../../shared/hooks/useFileReadSignal";
import { readImageDataUrl } from "../../../shared/lib/readImageDataUrl";
import { InventoryAccountSummary } from "../inventory/InventoryAccountSummary";
import "./profile-modal.css";
import "@h5/business/shared/operations/H5ProfileModal.css";
import "@h5/business/shared/operations/H5ProfileImages.css";

export type OrderProfileTarget = {
  account: Account;
  mode: "description" | "images";
  /** 订单台账入口明确指定的业务订单；库存入口使用账号绑定的来源订单。 */
  orderId?: number;
};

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
  const mobile = useH5Viewport();
  const descriptionId = useId();
  const [description, setDescription] = useState("");
  const [preview, setPreview] = useState<UploadFile>();
  const [images, setImages] = useState<UploadFile[]>([]);
  const [hasExisting, setHasExisting] = useState(false);
  const [editing, setEditing] = useState(false);
  const targetKey = `${target?.account.id ?? "closed"}:${target?.orderId ?? target?.account.source_order_id ?? "none"}:${target?.mode ?? "none"}`;
  const write = useKeyedAsyncAction("profile", targetKey);
  const saving = write.pending;
  const session = useRequestSession(targetKey);
  const beginRead = useFileReadSignal(targetKey);
  const initialProfile = useRef<{ description: string | null; images: string[] | null }>({ description: null, images: null });
  const [validationError, setValidationError] = useState<{ message: string } | null>(null);
  const { activeEmployees: employees, error: employeeError, settled, loading: employeesLoading, reloadFresh } = useEmployeeOptions(Boolean(target));
  const { can } = useSession();
  const authorized = can("order.update") && can("order.event.post");
  // 客户端按完整请求体找回未确认的请求键，原样重试不能重新生成运营时间。
  const operationTime = useRef<string | null>(null);
  const readyToSave = authorized && settled && !employeesLoading && !employeeError;
  const readyToSaveRef = useRef(readyToSave);
  readyToSaveRef.current = readyToSave;
  const [form] = Form.useForm();
  const operators: number[] = Form.useWatch("operator_user_ids", form) ?? [];
  const initialOperators = useRef<number[] | undefined>(undefined);
  const operatorsChanged = initialOperators.current !== undefined && (
    operators.length !== initialOperators.current.length || operators.some(id => !initialOperators.current?.includes(id))
  );
  const originalImages = (initialProfile.current.images ?? []).slice(0, 9);
  const contentChanged = target?.mode === "description"
    ? description.trim() !== (initialProfile.current.description ?? "").trim()
    : images.length !== originalImages.length || images.some((image, index) => image.url !== originalImages[index]);
  const dirty = editing && (contentChanged || operatorsChanged);
  const canSave = dirty && (target?.mode === "description" ? hasExisting || Boolean(description.trim()) : images.length > 0);
  const { requestClose, confirmation } = useModalDiscard(Boolean(target), saving, close, () => dirty, targetKey);
  const cancelEditing = useModalDiscard(editing, saving, cancelEdit, () => dirty, targetKey);

  useLayoutEffect(() => {
    setPreview(undefined);
    if (!target) return;
    operationTime.current = null;
    initialOperators.current = undefined;
    const { account } = target;
    const existing = target.mode === "images" ? Boolean(account.account_images?.length) : Boolean(account.account_description?.trim());
    setHasExisting(existing);
    setEditing(!existing);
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

  function cancelEdit() {
    operationTime.current = null;
    initialOperators.current = undefined;
    setDescription(initialProfile.current.description ?? "");
    setImages((initialProfile.current.images ?? []).slice(0, 9).map((url, index) => ({
      uid: `${target?.account.id}-${index}`, name: `作图${index + 1}`, status: "done", url,
    })));
    setValidationError(null);
    form.resetFields();
    setEditing(false);
  }

  async function imageValues(): Promise<string[]> {
    const signal = beginRead();
    return (await Promise.all(images.slice(0, 9).map(async (file) => {
      if (file.url) return file.url;
      return file.originFileObj ? readImageDataUrl(file.originFileObj, signal) : null;
    }))).filter((item): item is string => Boolean(item));
  }

  async function save() {
    const submittedTarget = target;
    if (!canSave || !submittedTarget || !readyToSaveRef.current) return;
    const submittedSession = session.current();
    await write.run(async () => {
      setValidationError(null);
      try {
        const values = await form.validateFields();
        if (!session.isCurrent(submittedSession) || !readyToSaveRef.current) return;
        const imagePayload = submittedTarget.mode === "images" ? await imageValues() : null;
        if (!session.isCurrent(submittedSession) || !readyToSaveRef.current) return;
        if (submittedTarget.mode === "images" && !imagePayload?.length) {
          if (session.isCurrent(submittedSession)) setValidationError({ message: "请至少添加一张图片" });
          return;
        }
        const payload = submittedTarget.mode === "description"
          ? { account_description: contentChanged ? description.trim() : initialProfile.current.description }
          : { account_images: imagePayload ?? [] };
        const expectedProfile = submittedTarget.mode === "description"
          ? { account_description: initialProfile.current.description }
          : { account_images: initialProfile.current.images };
        const orderId = submittedTarget.orderId ?? submittedTarget.account.source_order_id;
        if (!orderId) {
          if (session.isCurrent(submittedSession)) setValidationError({ message: "当前账号没有来源订单，无法保存运营资料" });
          return;
        }
        operationTime.current ??= dayjs().format("YYYY-MM-DDTHH:mm:ss");
        await ordersApi.updateExecution(orderId, {
          profile: payload,
          expected_profile: expectedProfile,
          events: [],
          new_events: [{
            operation_type: submittedTarget.mode === "images" ? "IMAGE" : "DESCRIPTION",
            occurred_at: operationTime.current,
            operator_user_ids: values.operator_user_ids ?? [],
            form_extra: { operation_source: operationSource },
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

  const isImages = target.mode === "images";
  const icon = isImages ? <PictureOutlined aria-hidden /> : <FileTextOutlined aria-hidden />;
  const viewOnly = hasExisting && !editing;
  const title = isImages ? "作图" : "描述";
  const orderNo = target.account.source_order_no;
  const actionLabel = viewOnly ? "编辑" : mobile ? "保存" : isImages ? "保存图片" : "保存描述";
  const actionDisabled = saving || !authorized || (editing && (!readyToSave || !canSave));
  const handleAction = () => { if (viewOnly) setEditing(true); else void save(); };
  const cancelButton = hasExisting && editing ? <LocalActionButton disabled={saving} onDismiss={cancelEditing.requestClose}>取消</LocalActionButton> : null;
  const submitButton = mobile && (
    <PermissionButton permission="order.update" type="primary" className="h5-form-submit"
      disabled={actionDisabled} loading={saving} onClick={handleAction}>
      {actionLabel}
    </PermissionButton>
  );
  const dialog = (
    <BusinessRegistrationModal
      ownDiscardCheck
      wrapClassName="inventory-operation-modal order-profile-modal"
      fieldCount={target.mode === "images" ? 1 : 2}
      desktopMinWidth={isImages ? 900 : 720} layoutScope="INVEDIT"
      h5FormCards
      open={Boolean(target)}
      title={!mobile && orderNo ? `${title} · ${orderNo}` : title}
      desktopPresentation={{
        icon,
        hint: editing ? "保存后同步更新订单和库存中的账号资料" : undefined,
        addCancel: !(hasExisting && editing),
      }}
      cancelText={hasExisting ? "关闭" : "取消"}
      cancelButtonProps={{ disabled: saving }}
      okText={actionLabel}
      footer={mobile ? null : (_, { OkBtn }) => <>{cancelButton}<OkBtn /></>}
      confirmLoading={saving}
      okButtonProps={{ disabled: actionDisabled }}
      onCancel={requestClose}
      onOk={handleAction}
      formProps={{
        form,
        onValuesChange: () => { operationTime.current = null; initialOperators.current ??= [...operators]; },
        disabled: saving || !editing,
      }}
      renderContent={(registrationForm) => (
        <>
          {!authorized && <InlineError error={{ message: "当前没有保存运营资料的权限" }} />}
          {!mobile && <InlineError error={validationError} />}
          {employeeError ? <ErrorBanner error={{ ...normalizeError(employeeError), message: `员工目录加载失败：${normalizeError(employeeError).message}` }} retrying={employeesLoading} onRetry={() => { void reloadFresh().catch(() => undefined); }} /> : null}
          <InventoryAccountSummary account={target.account} showYuan={!mobile} />
          {registrationForm}
        </>
      )}
    >
      <BusinessRegistrationSection
        className="order-profile-content"
        title={mobile ? (isImages ? "作图信息" : "描述信息") : <>
          {isImages ? <PictureOutlined aria-hidden /> : <EditOutlined aria-hidden />}
          <span>{isImages ? "账号图片" : "描述信息"}</span>
        </>}
        action={!mobile && isImages ? <span className="order-profile-image-count">{images.length} / 9 张</span> : undefined}
        h5Icon={icon} h5Submit={!viewOnly && <>
          <InlineError error={validationError} />
          {cancelButton ? <div className="h5-profile-actions">{cancelButton}{submitButton}</div> : submitButton}
        </>}>
        {target.mode === "images" ? (
          <Space className="order-profile-description-editor" direction="vertical" size="middle">
            <Upload
              disabled={saving || !editing}
              showUploadList={{ showRemoveIcon: editing && !saving }}
              listType="picture-card"
              accept="image/*"
              maxCount={9}
              fileList={images}
              onPreview={file => setPreview(file)}
              beforeUpload={() => false}
              onChange={({ fileList }) => { operationTime.current = null; setImages(fileList.slice(0, 9)); }}
            >
              {editing && (mobile || images.length < 9) && <>
                {mobile ? <span aria-hidden="true">＋</span> : <PlusOutlined aria-hidden />}
                <div>添加图片</div>
              </>}
            </Upload>
            {preview && <ProfileImagePreview file={preview} onClose={() => setPreview(undefined)} />}
            {!mobile && editing && <div className="order-profile-upload-hint">支持 JPG、PNG 等格式，点击缩略图可预览。</div>}
            {mobile && !images.length && <div className="h5-profile-upload-hint">最多 9 张图片<br />支持 JPG、PNG 等格式</div>}
          </Space>
        ) : (
          <Space className="order-profile-description-editor" direction="vertical" size="middle">
            <div className="order-profile-description-field">
              <label htmlFor={descriptionId}>账号描述</label>
              <Input.TextArea
                id={descriptionId}
                disabled={saving || !editing}
                rows={mobile ? 8 : 5}
                maxLength={400}
                showCount
                value={description}
                placeholder="补充账号等级、资源、限制等信息"
                onChange={(event) => { operationTime.current = null; setDescription(event.target.value); }}
              />
            </div>
          </Space>
        )}
        <ResponsibleEmployeeSelect key={targetKey} name="operator_user_ids" label="操作人" employees={employees} />
        {viewOnly && submitButton}
      </BusinessRegistrationSection>
    </BusinessRegistrationModal>
  );
  return <>{dialog}{confirmation}{cancelEditing.confirmation}</>;
}

function ProfileImagePreview({ file, onClose }: { file: UploadFile; onClose: () => void }) {
  const [localUrl, setLocalUrl] = useState("");
  useLayoutEffect(() => {
    if (!file.originFileObj) return;
    const url = URL.createObjectURL(file.originFileObj);
    setLocalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <EvidencePreview source={file.url || localUrl || file.thumbUrl || ""} onClose={onClose} />;
}
