import useModalStyle from "antd/es/modal/style";
import useFormStyle from "antd/es/form/style";
import useInputStyle, { useSharedStyle as useSharedInputStyle } from "antd/es/input/style";
import useSelectStyle from "antd/es/select/style";
import useUploadStyle from "antd/es/upload/style";
import { useColStyle, useRowStyle } from "antd/es/grid/style";
import useCSSVarCls from "antd/es/config-provider/hooks/useCSSVarCls";
import { H5TransferPreview } from "@h5/finance/transfers/H5TransferPreview";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { SwapOutlined } from "@ant-design/icons";
import { ConfigProvider, Form, Input } from "antd";
import { PermissionButton, MoneyInput, Select } from "../../shared/ui";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { today, money } from "../../shared/lib/format";
import { requiredPositiveMoneyRules } from "../../shared/lib/validators";
import type { FinancePageController } from "../controller/useFinancePageController";
import { TransferAccountPreview } from "./TransferAccountPreview";
import { useContext, useMemo } from "react";
import { FundsActionModal } from "../shared/FundsActionModal";
import { distinguishPools } from "../shared/poolOptions";
import { FundEvidenceField } from "../../business/shared/forms/EvidenceImagesField";

// 使用与实际控件相同的主题、前缀和样式缓存。未赶上空闲阶段时仍由控件自行注册。
export function TransferStyles() {
  const { getPrefixCls } = useContext(ConfigProvider.ConfigContext);
  const modal = getPrefixCls("modal");
  const form = getPrefixCls("form");
  const input = getPrefixCls("input");
  const select = getPrefixCls("select");
  const upload = getPrefixCls("upload");
  useModalStyle(modal, useCSSVarCls(modal));
  useFormStyle(form, useCSSVarCls(form));
  // 与 Input 的注册顺序一致，避免首次测量操作人搜索框时再解析输入框共享样式。
  useSharedInputStyle(input);
  useInputStyle(input, useCSSVarCls(input));
  useSelectStyle(select, useCSSVarCls(select));
  useUploadStyle(upload, `${upload}-wrapper`);
  useRowStyle(getPrefixCls("row"));
  useColStyle(getPrefixCls("col"));
  return null;
}

function excludePool(options: { value: number; label: string; disabled: boolean }[], other?: number) {
  return other == null ? options : options.map(option => option.value === other ? { ...option, disabled: true } : option);
}

export function TransferModal({ ctrl }: { ctrl: Pick<FinancePageController["transfer"], "transferOpen" | "closeTransfer" | "transferForm" | "submitTransfer" | "write" | "pools" | "employees" | "employeesReady" | "employeeError" | "reloadEmployees" | "fundsReady" | "balances"> }) {
  const mobile = useH5Viewport();
  const { transferOpen, closeTransfer, transferForm, submitTransfer, write, pools, employees } = ctrl;
  const rows = useMemo(() => distinguishPools(pools), [pools]);
  const source = Form.useWatch<number>("source_pool_id", transferForm);
  const target = Form.useWatch<number>("target_pool_id", transferForm);
  const amount = Form.useWatch<string>("amount", transferForm);
  const options = useMemo(() => {
    const ordered = mobile ? rows : [...rows].sort((a, b) => Number(b.status === "ACTIVE") - Number(a.status === "ACTIVE"));
    return ordered.map(pool => ({
      value: pool.id, label: !mobile && pool.status !== "ACTIVE" ? `${pool.name}（已停用）` : pool.name, disabled: pool.status !== "ACTIVE",
    }));
  }, [rows, mobile]);
  const sourceOptions = useMemo(() => excludePool(options, target), [options, target]);
  const targetOptions = useMemo(() => excludePool(options, source), [options, source]);
  const search = mobile ? {} : { showSearch: true, optionFilterProp: "label" };
  const sourceField = <CfgItem name="source_pool_id" fixedLabel="转出资金账户" rules={[{ required: true }]}><Select {...search} placeholder="选择转出账户" options={sourceOptions} /></CfgItem>;
  const targetField = <CfgItem name="target_pool_id" fixedLabel="转入资金账户" rules={[{ required: true }]}><Select {...search} placeholder="选择转入账户" options={targetOptions} /></CfgItem>;
  const canSwap = source !== target && [source, target].every(id => rows.some(pool => pool.id === id && pool.status === "ACTIVE"));
  const noteField = <CfgItem name="note" label="说明">
    <Input placeholder={mobile ? "填写划转说明" : "填写划转用途或备注"} />
  </CfgItem>;
  return (
    <FundsActionModal h5FormCards
      proofField={<FundEvidenceField title="划转凭证" amountField="amount" />}
      title={mobile ? "划转" : "资金账户划转"} fieldCount={6}
      desktopPolish={{ hint: "划出与划入金额相同，资金总额不变。" }}
      afterOperator={!mobile && noteField}
      open={transferOpen} onCancel={closeTransfer}
      scope="FUNDTRANSFER" form={transferForm} onFinish={values => {
        const from = rows.find(pool => pool.id === values.source_pool_id);
        const to = rows.find(pool => pool.id === values.target_pool_id);
        return submitTransfer(values, !mobile && from && to
          ? `资金账户划转已登记：${from.name} → ${to.name}，¥${money(String(values.amount))}` : undefined);
      }}
      accounts={{ ready: ctrl.fundsReady, pools, fields: ["source_pool_id", "target_pool_id"] }}
      initialValues={{ occurred_on: today() }}
      intro={transferOpen && (mobile
        ? ctrl.fundsReady && (source != null || target != null) &&
          <H5TransferPreview source={source} target={target} pools={rows} balances={ctrl.balances} />
        : <TransferAccountPreview amount={amount} source={source} target={target} pools={rows}
            balances={ctrl.fundsReady ? ctrl.balances : undefined} />)}
      write={write} permission="finance.transfer" submitLabel="确认划转" employees={employees} employeesReady={ctrl.employeesReady} employeeError={ctrl.employeeError} reloadEmployees={ctrl.reloadEmployees} showOperator
    >
      {mobile ? <>{sourceField}{targetField}</> : <div className="transfer-account-fields">
        {sourceField}
        <PermissionButton permission="finance.transfer" aria-label="互换转出和转入账户" title="互换账户" icon={<SwapOutlined />}
          disabled={write.pending || !ctrl.fundsReady || !canSwap}
          onClick={() => transferForm.setFieldsValue({ source_pool_id: target, target_pool_id: source })} />
        {targetField}
      </div>}
      <CfgItem name="amount" label="划转金额" rules={requiredPositiveMoneyRules("划转金额")}><MoneyInput prefix={mobile ? undefined : "¥"} suffix={mobile ? undefined : ""}
        placeholder={mobile ? "填写划转金额" : "请输入划转金额，最多两位小数"} /></CfgItem>
      <CfgItem hidden name="occurred_on" label="划转日期" rules={[{ required: true }]}><input type="hidden" /></CfgItem>
      {mobile && noteField}
    </FundsActionModal>
  );
}
