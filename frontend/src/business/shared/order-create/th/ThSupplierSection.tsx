import { PartyDuplicateNotice } from "../../../../shared/forms/party-input/PartyDuplicateNotice";
import { TeamOutlined } from "@ant-design/icons";
import { Form, Input } from "antd";
import { useEffect, useRef, useState } from "react";
import { counterpartiesApi } from "../../../../shared/api/counterparties.api";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import { CounterpartyField } from "../../../../shared/forms/party-input/CounterpartyField";
import type { ReactNode } from "react";
import { BusinessRegistrationGroup, BusinessRegistrationSection, ErrorBanner } from "../../../../shared/ui";
import { CfgItem, CfgNestedItem } from "../../../../shared/forms/configurable-field/items";
import { sectionLabel, useFieldConfig } from "../../../../shared/forms/configurable-field/context";
import { isConditionActive, useConditionValues } from "../../../../shared/forms/configurable-field/rules";

/** 提号复用回收页客户信息的结构，只将业务主体替换为供货方。 */
export function ThSupplierSection(props: { desktopCreate?: boolean; participantExtras?: ReactNode; onPartyInteraction?: () => void } = {}) {
  const form = Form.useFormInstance();
  const mode = Form.useWatch("counterparty_mode", form);
  const id = Form.useWatch("counterparty_id", form) as number | undefined;
  const source = Form.useWatch(["counterparty_input", "source"], form);
  const name = Form.useWatch(["counterparty_input", "display_name"], form);
  const session = useRequestSession(mode !== "new" ? id : null);
  const [lookup, setLookup] = useState<{ id: number; error: NormalizedError | null } | null>(null);
  const [retry, setRetry] = useState(0);
  const selectedBefore = useRef(false);
  const config = useFieldConfig();
  const supplierCondition = useConditionValues(config, "supplier_nickname");
  const supplierField = config.supplier_nickname;
  const supplierRequired = Boolean(supplierField?.is_active && (supplierField.required || isConditionActive(supplierField.required_when, supplierCondition)));
  useEffect(() => {
    if (mode === "new") {
      if (selectedBefore.current) {
        form.setFieldsValue({ supplier_contact_name: undefined, supplier_phone: undefined, supplier_wechat: undefined, supplier_qq: undefined });
        selectedBefore.current = false;
      }
      form.setFieldsValue({ supplier_source: source, supplier_nickname: name }); return;
    }
    form.setFieldsValue({ supplier_source: undefined, supplier_nickname: undefined, supplier_contact_name: undefined, supplier_phone: undefined, supplier_wechat: undefined, supplier_qq: undefined });
    if (!id) return;
    selectedBefore.current = true;
    const token = session.start();
    setLookup(null);
    void counterpartiesApi.get(id, true).then((party) => {
      if (!session.isCurrent(token)) return;
      form.setFieldsValue({ supplier_source: party.source, supplier_nickname: party.display_name, supplier_contact_name: party.contact_name, supplier_phone: party.phone, supplier_wechat: party.wechat, supplier_qq: party.qq });
      setLookup({ id, error: null });
    }).catch((cause) => { if (session.isCurrent(token)) setLookup({ id, error: normalizeError(cause) }); });
  }, [mode, id, source, name, session, retry, form]);
  const ready = mode === "new" || !id || (lookup?.id === id && !lookup.error);
  const participantTitle = sectionLabel("PARTICIPANT", "供货方信息");
  return (
    <BusinessRegistrationSection className="th-supplier-section" title={participantTitle} h5Icon={<TeamOutlined />}>
      <div hidden><CfgItem name="supplier_nickname" label="供货方昵称"><Input /></CfgItem></div>
      <Form.Item name="supplier_source" hidden><Input /></Form.Item>
      <Form.Item name="__supplier_profile_ready" hidden initialValue="ready" rules={[{ validator: () => ready ? Promise.resolve() : Promise.reject(new Error("请先加载合作方资料")) }]}><Input /></Form.Item>
      <ErrorBanner error={lookup && lookup.id === id ? lookup.error : null} onRetry={() => setRetry((value) => value + 1)} />
      {mode !== "new" && ["contact_name", "phone", "wechat", "qq"].map((key) => <Form.Item key={key} name={`supplier_${key}`} hidden><Input /></Form.Item>)}
      <PartyDuplicateNotice kind="counterparty" permission="order.create" />
      <CounterpartyField placeholder={props.desktopCreate ? "搜索或选择供货方" : undefined} permission="order.create" required={supplierRequired} fixedType="PEER" onInteraction={props.onPartyInteraction} sourceFieldKey="supplier_source" />
      {mode === "new" && <BusinessRegistrationGroup className="supplier-contacts" title="联系方式">
        <CfgNestedItem name="supplier_contact_name" label="公司名"><Input placeholder="可选填" /></CfgNestedItem>
        <CfgNestedItem name="supplier_phone" label="手机号"><Input placeholder="可选填" /></CfgNestedItem>
        <CfgNestedItem name="supplier_wechat" label="微信号"><Input placeholder="可选填" /></CfgNestedItem>
        <CfgNestedItem name="supplier_qq" label="QQ"><Input placeholder="可选填" /></CfgNestedItem>
      </BusinessRegistrationGroup>}
      <CfgItem className="business-registration-section__field--full" name="supplier_note" label="供货方备注">
        <Input placeholder={props.desktopCreate ? "填写供货方备注（选填）" : "可选填"} />
      </CfgItem>
      {props.participantExtras}
    </BusinessRegistrationSection>
  );
}
