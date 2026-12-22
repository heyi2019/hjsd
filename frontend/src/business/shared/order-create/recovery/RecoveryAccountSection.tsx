import { H5GameAccountIcon } from "@h5/business/shared/H5OrderIcons";
import { EyeInvisibleOutlined, EyeOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ConfigProvider, Form, Input } from "antd";
import type { ReactNode } from "react";
import { useContext, useEffect, useMemo } from "react";
import { createOptionLabelFilter } from "../../forms/createOptionLabelFilter";
import { BusinessRegistrationSection, Select } from "../../../../shared/ui";
import { H5FormCardsContext } from "../../../../shared/ui/modals/BusinessRegistrationForm";
import type { GameTypeOption } from "../../../../shared/api/types/org";
import type { EmployeeOption } from "../../../../shared/api/types/org";
import { CfgItem } from "../../../../shared/forms/configurable-field/items";
import { sectionLabel } from "../../../../shared/forms/configurable-field/context";
import { DeliveryInfoSection } from "../../forms/DeliveryInfoSection";
import { ResponsibleEmployeeSelect } from "../../../../shared/forms/ResponsibleEmployeeSelect";
import { EvidenceImagesField } from "../../forms/EvidenceImagesField";
import "./RecoveryAccountSection.css";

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
  desktopCreate?: boolean;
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
  const cards = useContext(H5FormCardsContext);
  const { componentDisabled } = ConfigProvider.useConfig();
  const accountTitle = sectionLabel("ACCOUNT_PRODUCT", "游戏账号信息");
  const selectedGameType = Form.useWatch(fieldNames.gameType, form);
  const selectedSecondary = Form.useWatch(fieldNames.hasSecondary, form);
  const selectedWalletRealname = Form.useWatch(fieldNames.walletRealname, form);
  // 「有无二次」选 Y/true 时才展示佐证图。
  const showSecondaryImages = selectedSecondary === "Y" || selectedSecondary === true;
  // 钱包实名选「已注销」时才留注销佐证图。
  const showWalletRealnameImages = selectedWalletRealname === "Y";
  const secondaryProof = showSecondaryImages && (
    <EvidenceImagesField name={fieldNames.secondaryImages} title="二次凭证" compactUpload={!mobile && !cards} />
  );
  const walletProof = showWalletRealnameImages && (
    <EvidenceImagesField name={fieldNames.walletRealnameImages} title="钱包凭证" compactUpload={!mobile && !cards} />
  );
  const gameOptions = useMemo(
    () => (props.gameTypes ?? []).map(item => ({ value: item.value, label: item.name })),
    [props.gameTypes],
  );
  const channelRegions = useMemo(
    () => props.gameTypes?.find(item => item.value === selectedGameType)?.channel_regions ?? [],
    [props.gameTypes, selectedGameType],
  );
  const selectedChannelRegion = Form.useWatch(fieldNames.channelRegion, form);
  const filterGame = useMemo(createOptionLabelFilter, [gameOptions]);
  const filterChannel = useMemo(createOptionLabelFilter, [channelRegions]);
  useEffect(() => {
    if (selectedChannelRegion && !channelRegions.some((item) => item.value === selectedChannelRegion)) {
      form.setFieldValue(fieldNames.channelRegion, undefined);
    }
  }, [channelRegions, fieldNames.channelRegion, form, selectedChannelRegion]);
  return <>
    <BusinessRegistrationSection className="account-section" title={accountTitle} h5Icon={<H5GameAccountIcon />}>
      <CfgItem name={fieldNames.gameType} label="游戏类型" rules={[{ required: true, message: "游戏类型必填" }]}>
        <Select
          showSearch
          optionFilterProp="label"
          filterOption={filterGame}
          defaultActiveFirstOption
          options={gameOptions}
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
        <Input maxLength={128} placeholder={props.desktopCreate ? "可选填" : "可选填，如绑定营地的账号"} autoComplete="off" />
      </CfgItem>
      <CfgItem name={fieldNames.channelRegion} label="渠道／区服" rules={channelRegions.length ? [{ required: true, message: "渠道／区服必填" }] : []}>
        <Select
          showSearch
          optionFilterProp="label"
          filterOption={filterChannel}
          defaultActiveFirstOption
          options={channelRegions}
          disabled={componentDisabled || !channelRegions.length}
          placeholder={channelRegions.length ? (props.desktopCreate ? "搜索渠道／区服" : "请选择或搜索渠道／区服") : "请先配置渠道／区服"}
          notFoundContent="没有匹配的库内选项"
        />
      </CfgItem>
      <CfgItem name={fieldNames.hasSecondary} label="有无二次">
        <Select placeholder={cards || props.desktopCreate ? "请选择" : undefined} />
      </CfgItem>
      {!cards && secondaryProof}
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
      {!cards && walletProof}
      {props.businessResponsibleLabel ? <ResponsibleEmployeeSelect name="business_responsible_ids" label={props.businessResponsibleLabel} employees={props.employees ?? []} /> : null}
      <CfgItem name={fieldNames.accountNote} label="账号备注" className="business-registration-section__field--full">
        <Input placeholder={props.desktopCreate ? "填写账号备注（选填）" : "可选填"} />
      </CfgItem>
      {props.accountExtras}
    </BusinessRegistrationSection>
    {cards && secondaryProof}
    {cards && walletProof}
    {props.children}
    <DeliveryInfoSection standalone={cards} showIntermediary={props.showIntermediaryDelivery} employees={props.employees} active={props.active} onDefault={props.onDeliveryDefault} />
  </>;
}
