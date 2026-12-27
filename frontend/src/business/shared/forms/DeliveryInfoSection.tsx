import { H5DeliveryIcon } from "@h5/business/shared/H5OrderIcons";
import { ConfigProvider, Form, Input } from "antd";
import type { Rule } from "antd/es/form";
import { useEffect, useRef } from "react";
import { AdaptiveFormGrid, BusinessRegistrationGroup, BusinessRegistrationSection, ErrorBanner, Select } from "../../../shared/ui";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { sectionLabel, useFieldConfig } from "../../../shared/forms/configurable-field/context";
import { hasOptionBehavior, useOptionSetResource } from "@/shared/lib/options/optionSets";
import type { OptionItem } from "../../../shared/api/types/common";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import "./DeliveryInfoSection.css";

function deliveryOptionRule(label: string, options: OptionItem[] | null): Rule {
  return {
    async validator(_rule, value) {
      if (value == null || value === "") return;
      if (!options) throw new Error(`${label}字典不可用，请重新加载`);
      if (!options.some(item => item.value === value && !item.disabled)) {
        throw new Error(`${label}已失效，请重新选择`);
      }
    },
  };
}

/** 建单时已知的账号交接条件；实际交付完成仍在订单详情中登记。 */
export function DeliveryInfoSection(props: {
  standalone?: boolean;
  showIntermediary?: boolean;
  employees?: EmployeeOption[];
  sale?: boolean;
  active?: boolean;
  onDefault?: (name: string, value: string) => void;
}) {
  const form = Form.useFormInstance();
  const { componentDisabled } = ConfigProvider.useConfig();
  const deliveryTitle = sectionLabel("DELIVER", "交付信息");
  const intermediaryType = Form.useWatch("intermediary_type", form);
  const platform = Form.useWatch("intermediary_platform", form);
  const platformResource = useOptionSetResource("INTERMEDIARY_PLATFORM", Boolean(props.showIntermediary));
  const platformOptions = platformResource.options ?? [];
  const intermediaryTypeResource = useOptionSetResource("INTERMEDIARY_TYPE", Boolean(props.showIntermediary));
  const compensationTypeResource = useOptionSetResource("COMPENSATION_TYPE", Boolean(props.showIntermediary));
  const intermediaryTypeOptions = intermediaryTypeResource.options ?? [];
  const compensationTypeOptions = compensationTypeResource.options ?? [];
  const optionError = platformResource.error ?? intermediaryTypeResource.error ?? compensationTypeResource.error;
  const compensationEnabled = hasOptionBehavior(intermediaryTypeOptions, intermediaryType, "COMPENSATION");
  const compensationField = useFieldConfig().compensation_type;
  // 非包赔时控件仅作提示，不能由旧的必填配置阻塞提交。
  const compensationConfig = !compensationEnabled && compensationField
    ? { compensation_type: { ...compensationField, required: false, required_when: null } }
    : undefined;
  const isOtherPlatform = hasOptionBehavior(platformOptions, platform, "OTHER");
  const initializedDefaults = useRef(new Set<string>());
  useEffect(() => {
    if (props.active === false || !props.showIntermediary) { initializedDefaults.current.clear(); return; }
    const fields = [
      { name: "intermediary_platform", options: platformResource.options },
      { name: "intermediary_type", options: intermediaryTypeResource.options },
      ...(compensationEnabled ? [{ name: "compensation_type", options: compensationTypeResource.options }] : []),
    ];
    for (const field of fields) {
      if (!field.options || initializedDefaults.current.has(field.name)) continue;
      initializedDefaults.current.add(field.name);
      const choice = field.options.find((item) => item.is_default && !item.disabled);
      if (!choice || form.isFieldTouched(field.name) || form.getFieldValue(field.name) != null) continue;
      form.setFieldValue(field.name, choice.value);
      props.onDefault?.(field.name, choice.value);
    }
  }, [form, props.active, props.showIntermediary, props.onDefault, platformResource.options, intermediaryTypeResource.options, compensationTypeResource.options, compensationEnabled]);

  // L254：交易平台选「其他」时显示「其他平台」输入框（与客户来源「其他」联动保持一致）；
  // 切换离开「其他」时清空自定义值，避免脏数据残留。
  const onPlatformChange = (value: string) => {
    if (!hasOptionBehavior(platformOptions, value, "OTHER")) form.setFieldValue("intermediary_platform_other", undefined);
  };

  const Container = props.standalone ? BusinessRegistrationSection : BusinessRegistrationGroup;
  return (
    <Container className="delivery-info-section" title={deliveryTitle} h5Icon={<H5DeliveryIcon />}>
      <ErrorBanner error={optionError} onRetry={platformResource.retry} retrying={platformResource.loading || intermediaryTypeResource.loading || compensationTypeResource.loading} />
      <AdaptiveFormGrid>
        <CfgItem name="bound_phone" label="换绑手机号"><Input placeholder="可选填" /></CfgItem>
        <CfgItem name="bound_phone_owner" label="手机号绑定人"><Input placeholder="可选填" /></CfgItem>
        {props.showIntermediary ? <>
          <CfgItem name="intermediary_platform" label="交易平台" fixedLabel="交易平台" rules={[deliveryOptionRule("交易平台", platformResource.options)]}>
            <Select allowClear options={platformOptions} disabled={componentDisabled || platformResource.options === null} placeholder="可选填" onChange={onPlatformChange} />
          </CfgItem>
          {isOtherPlatform ? (
            <CfgItem
              className="delivery-info-section__platform-other"
              name="intermediary_platform_other"
              label="其他平台"
              rules={[{ required: true, whitespace: true, message: "请输入交易平台名称" }]}
            >
              <Input placeholder="请输入交易平台名称" />
            </CfgItem>
          ) : null}
          <CfgItem name="intermediary_type" label="中介类型" rules={[deliveryOptionRule("中介类型", intermediaryTypeResource.options)]}>
            <Select allowClear options={intermediaryTypeOptions} disabled={componentDisabled || intermediaryTypeResource.options === null}
              placeholder="可选填" onChange={(value) => {
                if (!hasOptionBehavior(intermediaryTypeOptions, value, "COMPENSATION")) form.setFieldValue("compensation_type", undefined);
              }} />
          </CfgItem>
          {(!props.sale || compensationEnabled) && (
            <CfgItem name="compensation_type" label="包赔类型" cfg={compensationConfig}
              alwaysActive={compensationEnabled} alwaysRequired={compensationEnabled}
              rules={compensationEnabled ? [
                { required: true, message: "请选择包赔类型" },
                deliveryOptionRule("包赔类型", compensationTypeResource.options),
              ] : []}>
              <Select options={compensationTypeOptions} disabled={componentDisabled || !compensationEnabled || compensationTypeResource.options === null}
                placeholder={compensationEnabled ? "请选择" : "选择包赔后可选"} />
            </CfgItem>
          )}
        </> : null}
        <ResponsibleEmployeeSelect className="delivery-info-section__responsibles" name="delivery_responsible_ids" label="交付操作人" employees={props.employees ?? []} />
        {props.sale ? (
          <ResponsibleEmployeeSelect name="operator_user_ids" label="售出操作人" employees={props.employees ?? []} />
        ) : null}
      </AdaptiveFormGrid>
    </Container>
  );
}
