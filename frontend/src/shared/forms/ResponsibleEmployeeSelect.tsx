import { activeEmployeeList, currentActiveEmployeeId } from "@/shared/lib/referenceOptions";
import { useLatestRequest } from "../hooks/useLatestRequest";
import { Form } from "antd";
import type { SelectProps } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import type { EmployeeOption } from "../api/types/org";
import { currentDevUser } from "../api/client";
import { employeesApi } from "../api/org.api";
import { notifyReferenceDataRefreshed, subscribeReferenceDataChanged } from "../state/referenceDataEvents";
import { useSession } from "../state/session";
import { Select } from "../ui";
import { appMessage } from "../ui/appFeedback";
import { CfgItem } from "./configurable-field/items";
import { useFieldConfig } from "./configurable-field/context";
import { isFieldActive } from "./configurable-field/rules";
import "./ResponsibleEmployeeSelect.css";

type EmployeeSelectControlProps = Omit<SelectProps, "options"> & {
  employees?: EmployeeOption[];
  options?: SelectProps["options"];
};

/** 统一人员选项与下拉控件；建单操作人、交付操作人、分润配置共用此入口。 */
export function EmployeeSelectControl({ employees, options, onOpenChange, ...props }: EmployeeSelectControlProps) {
  // employees 引用不变时签名不变，避免每次渲染都序列化整个员工数组。
  // 注意 signatureRef 仍须在渲染期同步更新：handleOpen 的异步回调靠它做竞态检查。
  const signature = useMemo(() => employees ? JSON.stringify(employees) : "", [employees]);
  const signatureRef = useRef(signature);
  signatureRef.current = signature;
  const sequence = useLatestRequest();
  const [fresh, setFresh] = useState<{ signature: string; employees: EmployeeOption[] } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    const unsubscribe = subscribeReferenceDataChanged("employees", (origin) => {
      if (origin === "refresh") return;
      sequence.invalidate();
      setFresh(null);
      setRefreshing(false);
    });
    return () => { sequence.invalidate(); unsubscribe(); };
  }, []);
  const currentEmployees = fresh?.signature === signature ? fresh.employees : employees;
  const employeeOptions = useMemo(() => options ?? activeEmployeeList(currentEmployees ?? []).map((employee) => ({
    value: employee.id,
    label: employee.display_name,
  })), [options, currentEmployees]);
  const handleOpen = (open: boolean) => {
    onOpenChange?.(open);
    if (!open || !employees || options) return;
    const request = sequence.start();
    setRefreshing(true);
    void employeesApi.list({ fresh: true }).then((items) => {
      if (!sequence.isCurrent(request) || signature !== signatureRef.current) return;
      if (!Array.isArray(items)) throw new Error("员工列表数据不可用");
      setFresh({ signature, employees: items });
      notifyReferenceDataRefreshed("employees");
    }).catch(() => {
      if (sequence.isCurrent(request)) appMessage.warning("员工列表刷新失败，请稍后重试");
    }).finally(() => {
      if (sequence.isCurrent(request)) setRefreshing(false);
    });
  };
  return (
    <Select
      {...props}
      loading={Boolean(props.loading || refreshing)}
      onOpenChange={handleOpen}
      showSearch={props.showSearch ?? true}
      optionFilterProp={props.optionFilterProp ?? "label"}
      options={employeeOptions}
    />
  );
}

/** 多人操作人：优先用当前会话员工默认值，仍允许补充其他在职员工。 */
export function ResponsibleEmployeeSelect(props: { name: string; label: string; employees: EmployeeOption[]; className?: string; initializeOnCreate?: boolean }) {
  const form = Form.useFormInstance();
  const active = isFieldActive(useFieldConfig(), props.name);
  // 按人匹配必须用 username（users.username），不能用 role（ADMIN/OPERATOR 这类系统角色）：
  // 拿角色去比 username 在生产环境恒不命中，默认值只能靠 /auth/me 那一路兜。
  const { username } = useSession();
  const defaultEmployeeId = useMemo(() => {
    return currentActiveEmployeeId(props.employees, username, import.meta.env.DEV ? currentDevUser() : undefined);
  }, [props.employees, username]);
  useEffect(() => {
    if (!active) return;
    const currentValue = form.getFieldValue(props.name);
    const isEmpty = currentValue == null || (Array.isArray(currentValue) && currentValue.length === 0);
    if (defaultEmployeeId !== undefined && isEmpty) {
      form.setFieldValue(props.name, [defaultEmployeeId]);
    }
  }, [active, defaultEmployeeId, form, props.name]);

  return (
    <CfgItem
      className={["responsible-employee-select", props.className].filter(Boolean).join(" ")}
      name={props.name}
      initialValue={props.initializeOnCreate && active && defaultEmployeeId !== undefined ? [defaultEmployeeId] : undefined}
      label={props.label}
      rules={[{ required: true, message: `${props.label}必填` }]}
    >
      <EmployeeSelectControl className="ui-select-wrap-values" mode="multiple" placeholder="默认当前员工，可多选" employees={props.employees} />
    </CfgItem>
  );
}
