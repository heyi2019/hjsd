import { DetailLoading } from "@/shared/ui/PageLoading";
import { useSession } from "@/shared/state/session";
import { UserOutlined } from "@ant-design/icons";
import { Form, Input } from "antd";
import { CfgItem, CfgNestedItem } from "../../../shared/forms/configurable-field/items";
import { sectionLabel } from "../../../shared/forms/configurable-field/context";
import { CustomerField } from "../../../shared/forms/party-input/CustomerField";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { customersApi } from "../../../shared/api/customers.api";
import { normalizeError, type NormalizedError } from "../../../shared/api/client";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { BusinessRegistrationGroup, BusinessRegistrationSection, ErrorBanner, PermissionButton } from "../../../shared/ui";

export function CustomerSection(props: { desktopCreate?: boolean; createPermission: React.ComponentProps<typeof PermissionButton>["permission"]; customerExtras?: ReactNode; title?: string; customerOptional?: boolean; onPartyInteraction?: () => void; consignment?: boolean }) {
  const { can } = useSession();
  const form = Form.useFormInstance();
  const prefix = props.consignment ? "dg_customer_" : "customer_";
  const customerMode = Form.useWatch("customer_mode", form);
  const customerId = Form.useWatch("customer_id", form) as number | undefined;
  const newSource = Form.useWatch(["customer_input", "source"], form);
  const newName = Form.useWatch(["customer_input", "display_name"], form);
  const session = useRequestSession(customerMode !== "new" ? customerId : null);
  const [lookup, setLookup] = useState<{ id: number; error: NormalizedError | null } | null>(null);
  const [retry, setRetry] = useState(0);
  const selectedBefore = useRef(false);
  const contactName = props.consignment ? "dg_customer_contact" : "customer_contact_name";
  useEffect(() => {
    if (customerMode === "new") {
      if (selectedBefore.current) {
        form.setFieldsValue({ [contactName]: undefined, [`${prefix}phone`]: undefined, [`${prefix}wechat`]: undefined, [`${prefix}qq`]: undefined });
        selectedBefore.current = false;
      }
      form.setFieldsValue({ [`${prefix}source`]: newSource, [`${prefix}nickname`]: newName });
      return;
    }
    form.setFieldsValue({ [`${prefix}source`]: undefined, [`${prefix}nickname`]: undefined, [contactName]: undefined, [`${prefix}phone`]: undefined, [`${prefix}wechat`]: undefined, [`${prefix}qq`]: undefined });
    if (!customerId) return;
    selectedBefore.current = true;
    const token = session.start();
    setLookup(null);
    void customersApi.get(customerId).then((customer) => {
      if (!session.isCurrent(token)) return;
      form.setFieldsValue({ [`${prefix}source`]: customer.source, [`${prefix}nickname`]: customer.display_name, [contactName]: customer.contact_name, [`${prefix}phone`]: customer.phone, [`${prefix}wechat`]: customer.wechat, [`${prefix}qq`]: customer.qq });
      setLookup({ id: customerId, error: null });
    }).catch((cause) => { if (session.isCurrent(token)) setLookup({ id: customerId, error: normalizeError(cause) }); });
  }, [customerMode, customerId, newSource, newName, form, session, retry, prefix, contactName]);
  const customerReady = customerMode === "new" || !customerId || (lookup?.id === customerId && !lookup.error);

  const configuredTitle = sectionLabel("PARTICIPANT", "客户信息");
  const title = props.title ?? configuredTitle;
  return (
    <BusinessRegistrationSection className={props.consignment ? "dg-customer-section" : "customer-section"} title={title} h5Icon={<UserOutlined />}>
      <>
        <Form.Item name={`${prefix}source`} hidden><Input /></Form.Item>
        <Form.Item name={`${prefix}nickname`} hidden><Input /></Form.Item>
        <Form.Item name="__customer_profile_ready" hidden initialValue="ready" rules={[{ validator: () => customerReady ? Promise.resolve() : Promise.reject(new Error("请先加载客户资料")) }]}><Input /></Form.Item>
        {!customerReady && !(lookup?.id === customerId && lookup.error) && <DetailLoading compact message="正在加载客户资料" />}
        <ErrorBanner error={lookup && lookup.id === customerId ? lookup.error : null} onRetry={() => setRetry((value) => value + 1)} />
      </>
      {customerMode !== "new" && <>
        <Form.Item name={contactName} hidden><Input /></Form.Item>
        {["phone", "wechat", "qq"].map((key) => <Form.Item key={key} name={`${prefix}${key}`} hidden><Input /></Form.Item>)}
      </>}
      <CustomerField placeholder={props.desktopCreate ? "搜索或选择客户" : undefined} permission={props.createPermission} required={!props.customerOptional} onInteraction={props.onPartyInteraction} sourceFieldKey={`${prefix}source`} />
      {customerMode === "new" && can("customer.contact.read") && can("customer.contact.write") && <BusinessRegistrationGroup className="customer-contacts" title="联系方式">
        <CfgNestedItem name={props.consignment ? "dg_customer_contact" : "customer_contact_name"} label="姓名"><Input placeholder="可选填" /></CfgNestedItem>
        <CfgNestedItem name={`${prefix}phone`} label="手机号"><Input placeholder="可选填" /></CfgNestedItem>
        <CfgNestedItem name={`${prefix}wechat`} label="微信号"><Input placeholder="可选填" /></CfgNestedItem>
        <CfgNestedItem name={`${prefix}qq`} label="QQ"><Input placeholder="可选填" /></CfgNestedItem>
      </BusinessRegistrationGroup>}
      <CfgItem className="business-registration-section__field--full" name={props.consignment ? "dg_note" : "note"} label={props.consignment ? "代挂备注" : "客户备注"}>
        <Input placeholder={props.desktopCreate ? (props.consignment ? "填写代挂备注（选填）" : "填写客户备注（选填）") : "可选填"} />
      </CfgItem>
      {props.customerExtras}
    </BusinessRegistrationSection>
  );
}
