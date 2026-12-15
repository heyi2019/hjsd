import { EyeInvisibleOutlined, EyeOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ConfigProvider, Form, Input, Typography, Upload } from "antd";
import type { UploadFile } from "antd/es/upload/interface";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { BusinessRegistrationSection, Select } from "../../../../shared/ui";
import type { GameTypeOption } from "../../../../shared/api/types/org";
import type { EmployeeOption } from "../../../../shared/api/types/org";
import { CfgItem } from "../../../../shared/forms/configurable-field/items";
import { sectionLabel } from "../../../../shared/forms/configurable-field/context";
import { DeliveryInfoSection } from "../../forms/DeliveryInfoSection";
import { ResponsibleEmployeeSelect } from "../../../../shared/forms/ResponsibleEmployeeSelect";
import { useLatestRequest } from "../../../../shared/hooks/useLatestRequest";
import { evidenceAccept, isEvidenceVideo, readEvidence } from "../../forms/accountEvidence";
import { AccountEvidenceVideo } from "../../forms/AccountEvidenceVideo";
import "./RecoveryAccountSection.css";

/** 凭证上传：受控值即 data URL 数组，最多 3 个文件。二次验证、钱包实名注销与业务凭证共用。 */
function EvidenceUpload({ value, onChange, namePrefix, onReadStatus }: {
  namePrefix: string;
  value?: string[];
  onChange?: (next: string[]) => void;
  onReadStatus: (message: string) => void;
}) {
  const [video, setVideo] = useState("");
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [readError, setReadError] = useState("");
  const readRequest = useLatestRequest();
  useEffect(() => {
    setFileList((current) => {
      const currentUrls = current.map((file) => file.url).filter((url): url is string => Boolean(url));
      const nextUrls = value ?? [];
      if (currentUrls.length === nextUrls.length && currentUrls.every((url, index) => url === nextUrls[index])) {
        return current;
      }
      return nextUrls.map((url, index) => ({ uid: `${namePrefix}-${index}`, name: `${namePrefix}${index + 1}`, status: "done" as const, url }));
    });
  }, [namePrefix, value]);
  const handleChange = (next: { fileList: UploadFile[] }) => {
    const request = readRequest.start();
    const sliced = next.fileList.slice(0, 3);
    setFileList(sliced);
    setReadError("");
    onReadStatus(sliced.length ? "图片正在读取，请稍后提交" : "");
    void Promise.all(sliced.map(async (file) => (
      file.url ?? (file.originFileObj ? readEvidence(file.originFileObj) : null)
    ))).then((urls) => {
      if (!readRequest.isCurrent(request)) return;
      onReadStatus("");
      setFileList(sliced.map((file, i) => ({ ...file, url: urls[i] ?? undefined })));
      onChange?.(urls.filter((url): url is string => Boolean(url)));
    }).catch((error) => {
      if (!readRequest.isCurrent(request)) return;
      const message = error instanceof RangeError ? error.message
        : sliced.some(file => file.type?.startsWith("video/")) ? "视频读取失败，请移除或重新选择" : "图片读取失败，请移除或重新选择";
      onReadStatus(message);
      setReadError(message);
    });
  };
  return (
    <>
    <Upload
      listType="picture-card"
      accept={evidenceAccept}
      multiple
      itemRender={(node, file, _, actions) => file.url && isEvidenceVideo(file.url)
        ? <div><button type="button" onClick={() => setVideo(file.url!)}>播放视频</button>
            <button type="button" onClick={actions.remove}>移除视频</button></div> : node}
      maxCount={3}
      fileList={fileList}
      beforeUpload={() => {
        onReadStatus("图片正在读取，请稍后提交");
        return false;
      }}
      onChange={handleChange}
    >
      {fileList.length < 3 ? <div><span aria-hidden="true">＋</span>
        <div>图片或录屏</div></div> : null}
    </Upload>
    <Typography.Text type="secondary">最多 3 个文件，支持 MP4、MOV、WebM，单个视频不超过 14 MB</Typography.Text>
    {video && <AccountEvidenceVideo src={video} onClose={() => setVideo("")} />}
    {readError ? <div role="alert"><Typography.Text type="danger">{readError}</Typography.Text></div> : null}
    </>
  );
}

export function EvidenceImagesField({ name, title }: { name: string; title: string }) {
  const status = useRef("");
  return (
    <CfgItem name={name} label={name === "business_proof_images" ? title : title + "（选填）"} className={name === "business_proof_images" ? "account-secondary-images" : "account-secondary-images ui-wrap-form-labels"}
      rules={[{ validator: async () => { if (status.current) throw new Error(status.current); } }]}>
      <EvidenceUpload namePrefix={title} onReadStatus={(message) => { status.current = message; }} />
    </CfgItem>
  );
}

/** 新建业务（回收/提号/代挂）的游戏账号资料区。只负责字段，不处理提交和接口。
 *  库存编号由库存中心创建账号时自动生成，业务单内联填写游戏账号信息，不再关联已有库存账号。 */
export function RecoveryAccountSection(props: {
  children?: ReactNode;
  fieldNames?: Partial<{
    gameType: string;
    gameAccount: string;
    gamePassword: string;
    campAccount: string;
    channelRegion: string;
    boundPhone: string;
    boundPhoneOwner: string;
    hasSecondary: string;
    secondaryImages: string;
    walletRealname: string;
    walletRealnameImages: string;
    accountNote: string;
  }>;
  accountExtras?: ReactNode;
  gameTypes?: GameTypeOption[];
  employees?: EmployeeOption[];
  businessResponsibleLabel?: string;
  showIntermediaryDelivery?: boolean;
  active?: boolean;
  onDeliveryDefault?: (name: string, value: string) => void;
}) {
  const fieldNames = {
    gameType: "game_type",
    gameAccount: "game_account",
    gamePassword: "game_password",
    campAccount: "camp_account",
    channelRegion: "channel_region",
    boundPhone: "bound_phone",
    boundPhoneOwner: "bound_phone_owner",
    hasSecondary: "has_secondary",
    secondaryImages: "secondary_images",
    walletRealname: "wallet_realname",
    walletRealnameImages: "wallet_realname_images",
    accountNote: "game_account_note",
    ...props.fieldNames,
  };
  const form = Form.useFormInstance();
  const mobile = useH5Viewport();
  const { componentDisabled } = ConfigProvider.useConfig();
  const accountTitle = sectionLabel("ACCOUNT_PRODUCT", "游戏账号信息");
  const selectedGameType = Form.useWatch(fieldNames.gameType, form);
  const selectedSecondary = Form.useWatch(fieldNames.hasSecondary, form);
  const selectedWalletRealname = Form.useWatch(fieldNames.walletRealname, form);
  // 「有无二次」选 Y/true 时才展示佐证图。
  const showSecondaryImages = selectedSecondary === "Y" || selectedSecondary === true;
  // 钱包实名选「已注销」时才留注销佐证图。
  const showWalletRealnameImages = selectedWalletRealname === "Y";
  const channelRegions = props.gameTypes?.find((item) => item.value === selectedGameType)?.channel_regions ?? [];
  const selectedChannelRegion = Form.useWatch(fieldNames.channelRegion, form);
  const filterLibraryOption = (input: string, option?: { label?: ReactNode }) =>
    String(option?.label ?? "").toLocaleLowerCase().includes(input.trim().toLocaleLowerCase());
  useEffect(() => {
    if (selectedChannelRegion && !channelRegions.some((item) => item.value === selectedChannelRegion)) {
      form.setFieldValue(fieldNames.channelRegion, undefined);
    }
  }, [channelRegions, fieldNames.channelRegion, form, selectedChannelRegion]);
  const details = <>
    {props.children}
    <DeliveryInfoSection showIntermediary={props.showIntermediaryDelivery} employees={props.employees} active={props.active} onDefault={props.onDeliveryDefault} />
  </>;
  const account = (
    <BusinessRegistrationSection className="account-section" title={accountTitle}>
      <CfgItem name={fieldNames.gameType} label="游戏类型" rules={[{ required: true, message: "游戏类型必填" }]}>
        <Select
          showSearch
          optionFilterProp="label"
          filterOption={filterLibraryOption}
          defaultActiveFirstOption
          options={(props.gameTypes ?? []).map((item) => ({ value: item.value, label: item.name }))}
          disabled={componentDisabled || !props.gameTypes?.length}
          placeholder={props.gameTypes?.length ? "请选择或搜索游戏类型" : "请先配置游戏类型"}
          notFoundContent="没有匹配的库内选项"
        />
      </CfgItem>
      <CfgItem name={fieldNames.gameAccount} label="游戏账号" rules={[{ required: true, whitespace: true, message: "游戏账号必填" }]}>
        <Input maxLength={128} placeholder="请输入游戏账号" />
      </CfgItem>
      <CfgItem name={fieldNames.gamePassword} label="账号密码" rules={[{ required: true, message: "账号密码必填" }]}>
        {!mobile ? (
          <Input.Password maxLength={256} placeholder="请输入账号密码" autoComplete="new-password"
            iconRender={(visible) => (
              <button type="button" aria-label={visible ? "隐藏密码" : "显示密码"} disabled={componentDisabled}>
                {visible ? <EyeOutlined /> : <EyeInvisibleOutlined />}
              </button>
            )} />
        ) : <Input maxLength={256} placeholder="请输入账号密码" />}
      </CfgItem>
      <CfgItem name={fieldNames.campAccount} label="营地账号">
        <Input maxLength={128} placeholder="可选填，如绑定营地的账号" autoComplete="off" />
      </CfgItem>
      <CfgItem name={fieldNames.channelRegion} label="渠道／区服" rules={channelRegions.length ? [{ required: true, message: "渠道／区服必填" }] : []}>
        <Select
          showSearch
          optionFilterProp="label"
          filterOption={filterLibraryOption}
          defaultActiveFirstOption
          options={channelRegions}
          disabled={componentDisabled || !channelRegions.length}
          placeholder={channelRegions.length ? "请选择或搜索渠道／区服" : "请先配置渠道／区服"}
          notFoundContent="没有匹配的库内选项"
        />
      </CfgItem>
      <CfgItem name={fieldNames.hasSecondary} label="有无二次">
        <Select />
      </CfgItem>
      {showSecondaryImages ? (
        <EvidenceImagesField name={fieldNames.secondaryImages} title="二次图片或录屏" />
      ) : null}
      <CfgItem name={fieldNames.walletRealname} label="钱包实名">
        <Select
          allowClear
          placeholder="请选择"
          options={[
            { value: "N", label: "未注销" },
            { value: "Y", label: "已注销" },
          ]}
        />
      </CfgItem>
      {showWalletRealnameImages ? (
        <EvidenceImagesField name={fieldNames.walletRealnameImages} title="钱包实名图片或录屏" />
      ) : null}
      {props.businessResponsibleLabel ? <ResponsibleEmployeeSelect name="business_responsible_ids" label={props.businessResponsibleLabel} employees={props.employees ?? []} /> : null}
      <CfgItem name={fieldNames.accountNote} label="账号备注" className="business-registration-section__field--full">
        <Input placeholder="可选填" />
      </CfgItem>
      {props.accountExtras}
      {mobile && details}
    </BusinessRegistrationSection>
  );
  return mobile ? account : <>{account}{details}</>;
}
