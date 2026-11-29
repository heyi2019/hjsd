import { Alert, Button, Form, Input } from "antd";
import { useEffect, useRef, useState } from "react";
import { OrderDetailDialog } from "../shared/order_detail/OrderDetailDialog";
import "./OrderAllocationModal.css";
import type { FormInstance } from "antd";
import { CustomFieldSections } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigScope } from "../../shared/forms/configurable-field/context";
import {
  AdaptiveFormGrid,
  BusinessActionModal,
  BusinessRegistrationForm,
  MoneyInput,
  MoneyText,
} from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import { normalizeError } from "../../shared/api/client";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { profitAllocationApi } from "../../shared/api/profitAllocation.api";
import { moneyRules, percentRules } from "../../shared/lib/validators";
import { formExtraOrUndefined } from "../../shared/lib/formExtra";
import { EmployeeSelectControl } from "../../shared/forms/ResponsibleEmployeeSelect";
import type { Order } from "../../shared/api/types/orders";
import type { RemainderRecipient } from "../../shared/api/types/profitAllocation";
import type { useProfitAllocation } from "./useProfitAllocation";
import {
  ALLOCATION_TYPE_LABEL,
  buildAllocationOptionGroups,
  convertAllocationValue,
  type ActionAllocationCandidates,
  type AllocationFormRow,
  type AllocationType,
} from "./allocationHelpers";

type AllocationController = ReturnType<typeof useProfitAllocation> & {
  load: () => Promise<void>;
  loadLedgerDetail: (order: Pick<Order, "id" | "account_id">, force?: boolean) => Promise<void>;
};

type AllocationFormValues = {
  allocations: AllocationFormRow[];
  form_extra?: Record<string, unknown>;
};

type AllocationEmployeeOption = AllocationController["employeeOptions"][number];

function AllocationFields({
  allocationCandidates,
  allocationForm,
  companyRateEditable,
  employeeOptions,
  orderProfit,
  onEdited,
  onPeopleChanged,
  watchedRows,
}: {
  allocationCandidates: ActionAllocationCandidates;
  allocationForm: FormInstance;
  companyRateEditable: boolean;
  employeeOptions: AllocationEmployeeOption[];
  orderProfit: string;
  onEdited: (row: number, input: "rate" | "amount") => void;
  onPeopleChanged: (row: number, employeeIds: number[]) => void;
  watchedRows: AllocationFormRow[];
}) {
  const optionGroups = buildAllocationOptionGroups(allocationCandidates, employeeOptions);
  const convertValue = (row: number, direction: "RATE_TO_AMOUNT" | "AMOUNT_TO_RATE", value: string, target: "allocation_rate" | "allocation_amount") => {
    allocationForm.setFieldValue(["allocations", row, target], convertAllocationValue(orderProfit, direction, value) ?? "");
  };
  return (
    <Form.List name="allocations">
      {(fields) => (
        <>
          {fields.map((field) => {
            const row = watchedRows[field.name] ?? {};
            const kind = (row.allocation_type || undefined) as AllocationType | undefined;
            const company = kind === "COMPANY";
            const employeeRequired = !company && Boolean(kind && allocationCandidates[kind].length);
            const kindLabel = kind ? ALLOCATION_TYPE_LABEL[kind] : "姓名";

            if (company && !companyRateEditable) {
              return (
                <div key={field.key} hidden>
                  <Form.Item name={[field.name, "allocation_type"]} hidden><Input /></Form.Item>
                  <Form.Item name={[field.name, "employee_ids"]} hidden><Input /></Form.Item>
                  <Form.Item name={[field.name, "allocation_rate"]} hidden><Input /></Form.Item>
                  <Form.Item name={[field.name, "allocation_amount"]} hidden><Input /></Form.Item>
                </div>
              );
            }

            if (company) {
              return (
                <div key={field.key}>
                  <Form.Item name={[field.name, "allocation_type"]} hidden><Input /></Form.Item>
                  <Form.Item name={[field.name, "employee_ids"]} hidden><Input /></Form.Item>
                  <Form.Item name={[field.name, "allocation_amount"]} hidden><Input /></Form.Item>
                  <Form.Item name={[field.name, "allocation_rate"]} label="公司分润比例"
                    rules={[{ required: true, message: "请填写公司分润比例" }, ...percentRules()]}>
                    <Input suffix="%" className="ui-control-width-120" inputMode="decimal" placeholder="请填写"
                      onChange={() => onEdited(field.name, "rate")} />
                  </Form.Item>
                </div>
              );
            }

            return (
              <AdaptiveFormGrid key={field.key} className="orders-allocation-row is-action">
                <Form.Item name={[field.name, "allocation_type"]} hidden><Input /></Form.Item>
                {company ? (
                  <Form.Item
                    className="responsible-employee-select"
                    name={[field.name, "employee"]}
                    label={kindLabel}
                  >
                    <EmployeeSelectControl
                      placeholder="公司归属"
                      options={[{ value: "COMPANY", label: "公司（不绑定人员）" }]}
                      disabled
                    />
                  </Form.Item>
                ) : (
                  <Form.Item
                    className="responsible-employee-select"
                    name={[field.name, "employee_ids"]}
                    label={kindLabel}
                    rules={employeeRequired ? [{ required: true, message: "请选择姓名" }] : []}
                  >
                    <EmployeeSelectControl
                      mode="multiple"
                      placeholder="选择动作操作人"
                      options={kind === "BUY" || kind === "SELL" ? optionGroups[kind] : optionGroups.other}
                      onChange={(value) => onPeopleChanged(field.name, Array.isArray(value) ? value : [])}
                    />
                  </Form.Item>
                )}
                <Form.Item
                  name={[field.name, "allocation_rate"]}
                  label="比例"
                  rules={percentRules()}
                >
                  <Input
                    suffix="%"
                    className="ui-control-width-120"
                    inputMode="decimal"
                    onChange={(event) => { onEdited(field.name, "rate"); convertValue(field.name, "RATE_TO_AMOUNT", event.target.value, "allocation_amount"); }}
                  />
                </Form.Item>
                <Form.Item
                  name={[field.name, "allocation_amount"]}
                  label="金额"
                  rules={moneyRules("金额", { allowNegative: true })}
                >
                  <MoneyInput
                    prefix="¥"
                    suffix=""
                    className="ui-control-width-140"
                    onChange={(event) => { onEdited(field.name, "amount"); convertValue(field.name, "AMOUNT_TO_RATE", event.target.value, "allocation_rate"); }}
                  />
                </Form.Item>
              </AdaptiveFormGrid>
            );
          })}
        </>
      )}
    </Form.List>
  );
}

export function AllocationModal({ controller, onNavigate }: { controller: AllocationController; onNavigate?: (key: string) => void }) {
  const {
    actionOrder,
    allocationCandidates,
    allocationForm,
    allocationIsLoss,
    allocationOpen,
    allocationProfit,
    allocationOrderProfit,
    companyRateEditable,
    companyRateConfigured,
    ruleConfigured,
    needsAdjustment,
    allocationBlockReason,
    savedRemainderRecipient,
    employeeOptions,
    load,
    loadLedgerDetail,
    closeAllocations,
    getAllocationSession,
  } = controller;
  const watchedRows = Form.useWatch<AllocationFormRow[]>("allocations", allocationForm) ?? [];
  const write = useAsyncAction();
  const [showOrderDetail, setShowOrderDetail] = useState(false);
  const editedInputs = useRef<Record<number, "rate" | "amount">>({});
  const configuredPeople = useRef<RemainderRecipient[]>([]);
  useEffect(() => {
    setShowOrderDetail(false);
    editedInputs.current = {};
    const rows = allocationForm.getFieldValue("allocations") as AllocationFormRow[] | undefined;
    const people = (rows ?? []).flatMap((row): RemainderRecipient[] => {
      const kind = row.allocation_type;
      return kind && kind !== "COMPANY" ? (row.employee_ids ?? []).map((id) => ({ allocation_type: kind, user_id: id })) : [];
    });
    const saved = savedRemainderRecipient && people.find((person) => person.allocation_type === savedRemainderRecipient.allocation_type && person.user_id === savedRemainderRecipient.user_id);
    configuredPeople.current = saved ? [...people.filter((person) => person !== saved), saved] : people;
  }, [allocationOpen, actionOrder?.id, allocationForm, savedRemainderRecipient]);

  const rememberPerson = (person: RemainderRecipient) => {
    configuredPeople.current = [
      ...configuredPeople.current.filter((item) => item.allocation_type !== person.allocation_type || item.user_id !== person.user_id),
      person,
    ];
  };
  const handleEdited = (rowIndex: number, input: "rate" | "amount") => {
    editedInputs.current[rowIndex] = input;
    const row = allocationForm.getFieldValue(["allocations", rowIndex]) as AllocationFormRow | undefined;
    const lastId = row?.employee_ids?.[row.employee_ids.length - 1];
    if (row?.allocation_type && row.allocation_type !== "COMPANY" && lastId != null) {
      rememberPerson({ allocation_type: row.allocation_type, user_id: lastId });
    }
  };
  const handlePeopleChanged = (rowIndex: number, employeeIds: number[]) => {
    const row = watchedRows[rowIndex];
    const kind = row?.allocation_type;
    if (!kind || kind === "COMPANY") return;
    const previous = row.employee_ids ?? [];
    configuredPeople.current = configuredPeople.current.filter((item) => item.allocation_type !== kind || employeeIds.includes(item.user_id));
    for (const userId of employeeIds.filter((id) => !previous.includes(id))) {
      rememberPerson({ allocation_type: kind, user_id: userId });
    }
  };

  const submitAllocations = async (values: AllocationFormValues) => {
    if (!actionOrder) return;
    const rows = values.allocations ?? [];
    if (rows.length === 0) {
      appMessage.error("请先在员工花名册里选择分润对象");
      return;
    }
    const session = getAllocationSession();
    await write.run(async () => {
      try {
        const amountsChanged = Object.values(editedInputs.current).some((input) => input === "amount");
        const ratesChanged = Object.values(editedInputs.current).some((input) => input === "rate");
        const payloadRows = rows.map((item) => ({
          allocation_type: item.allocation_type,
          employee_ids: item.employee_ids ?? [],
          role: item.role ?? "OWNER",
          allocation_rate: item.allocation_rate?.trim() || null,
          allocation_amount: item.allocation_amount?.trim() || null,
        }));
        const last = [...configuredPeople.current].reverse().find((person) => rows.some((row) =>
          row.allocation_type === person.allocation_type && row.employee_ids?.includes(person.user_id)));
        if (last) {
          await profitAllocationApi.set(actionOrder.id, payloadRows, formExtraOrUndefined(values.form_extra), amountsChanged, allocationOrderProfit, ratesChanged, last);
        } else {
          await profitAllocationApi.set(actionOrder.id, payloadRows, formExtraOrUndefined(values.form_extra), amountsChanged, allocationOrderProfit, ratesChanged);
        }
        appMessage.success("分润已保存");
        const savedOrder = actionOrder;
        if (getAllocationSession() === session) closeAllocations();
        // 保存成功后先关闭弹窗，台账和详情在后台刷新；刷新失败不应误报保存失败。
        void (async () => {
          await load();
          if (savedOrder.account_id != null) await loadLedgerDetail(savedOrder, true);
        })().catch(() => appMessage.warning("分润已保存，台账刷新失败，请手动刷新"));
      } catch (error) {
        appMessage.error(normalizeError(error).message);
      }
    });
  };

  return (
    <>
    <BusinessActionModal
      title={actionOrder ? `分润 · ${actionOrder.order_no}` : "分润"}
      fieldCount={21}
      open={allocationOpen}
      confirmLoading={write.pending}
      okButtonProps={{ disabled: !ruleConfigured || Boolean(allocationBlockReason) }}
      wrapClassName="allocation-modal"
      onCancel={closeAllocations}
      onOk={() => void allocationForm.submit()}
    >
      <BusinessRegistrationForm
        layout="horizontal"
        labelAlign="left"
        labelCol={{ flex: "108px" }}
        wrapperCol={{ flex: "auto" }}
        scope="ALLOCATION"
        form={allocationForm}
        onFinish={(values) => void submitAllocations(values as AllocationFormValues)}
      >
        <Alert
          className="ui-form-spaced"
          type={allocationIsLoss || needsAdjustment ? "warning" : "info"}
          showIcon
          description={allocationBlockReason ?? (needsAdjustment ? "待调整：订单利润变化，原人员份额超出可分配范围，请重新配置分润。" : !ruleConfigured ? "该订单售出日期未配置分润规则，请先在设置中配置有效期。" : companyRateEditable
            ? (!companyRateConfigured ? "公司比例未配置，请填写；未分配的份额自动分给最后配置的人员。" : "公司比例按本单填写，未分配的份额自动分给最后配置的人员。")
            : "公司比例按设置执行，未分配的份额自动分给最后一位已选分润人员。")}
          message={(
            <span className="allocation-profit-summary">
              <span>{companyRateEditable || !ruleConfigured ? "订单利润：" : "可分配利润："}<MoneyText value={companyRateEditable || !ruleConfigured ? allocationOrderProfit : allocationProfit} tone="auto" strong />
                {allocationIsLoss ? "（亏损）金额分润请填负数，表示该人分担的亏损额" : null}
              </span>
              <Button htmlType="button" onClick={() => setShowOrderDetail(true)}>查看订单详情</Button>
            </span>
          )}
        />
        {ruleConfigured && !allocationBlockReason ? <AllocationFields
          allocationCandidates={allocationCandidates}
          allocationForm={allocationForm}
          companyRateEditable={companyRateEditable}
          employeeOptions={employeeOptions}
          orderProfit={allocationOrderProfit}
          onEdited={handleEdited}
          onPeopleChanged={handlePeopleChanged}
          watchedRows={watchedRows}
        /> : null}
        <FieldConfigScope scope="ALLOCATION" active={allocationOpen}>
          <CustomFieldSections testIdSuffix="order-allocation" />
        </FieldConfigScope>
      </BusinessRegistrationForm>
    </BusinessActionModal>
    {allocationOpen && actionOrder && showOrderDetail && <OrderDetailDialog orderId={actionOrder.id} onClose={() => setShowOrderDetail(false)} onPartyNavigate={onNavigate ? (path) => { closeAllocations(); onNavigate(path.replace(/^\//, "")); } : undefined} />}
    </>
  );
}
