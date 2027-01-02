import { OrderDetailDescriptions } from "../OrderDetailDescriptions";
import { Descriptions } from "antd";
import { useContext, useMemo } from "react";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import type { Account } from "@/shared/api/types/accounts";
import { useSession } from "@/shared/state/session";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import type { OrderDraft } from "../editing/editor-types";
import {
  OrderDetailSection,
  type OrderEmployeeOption,
  type OrderDetailMeta,
} from "../OrderDetail.shared";
import { OrderDetailImageGallery } from "../images/OrderDetailImageGallery";
import { OrderDetailCustomFieldInput } from "../OrderDetailCustomFieldInput";
import { EditableProfileField, type AccountProfileKey } from "./OrderDetailProfileInput";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "@/shared/forms/configurable-field/display";
import { fieldLabel, isFieldActive } from "@/shared/forms/configurable-field/rules";
import { useOrderFormConfig, useOrderFormSectionLabels, FieldConfigStatus } from "@/shared/forms/configurable-field/context";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { customIcon } from "@/shared/ui/game_icon/GameIcon";
import { H5OrderProfile } from "@h5/business/shared/order_detail/H5OrderProfile";
import type { H5DetailField } from "@h5/shared/ui/H5Detail/H5DetailFields";
import { ErrorBanner } from "@/shared/ui";
import { indexEmployeeNames, operatorNamesById } from "@/shared/lib/operatorDisplay";
import { DesktopDetailFields, type DesktopDetailField } from "@/shared/ui/details/DesktopDetailFields";
import { DesktopOrderDetailContext } from "../DesktopOrderDetail";

type AccountProfileField = {
  key: AccountProfileKey;
  cfgKey: string;
  fallback: string;
  value: string;
};

type AccountProfileValueSource = {
  account: Account;
};

type AccountProfileFieldDefinition = Omit<AccountProfileField, "value"> & {
  getValue: (source: AccountProfileValueSource) => string;
};

function fallbackValue(value: string | null | undefined, fallback = "-") {
  return value || fallback;
}

function channelRegionValue({ account }: AccountProfileValueSource) {
  return account.channel_region || "-";
}

const COPYABLE_PROFILE_KEYS = new Set<AccountProfileKey>(["gameAccount", "campAccount", "password"]);
const DESKTOP_PROFILE_FIELDS: AccountProfileKey[] = [
  "gameType", "gameAccount", "channelRegion", "campAccount", "password", "secondary", "walletRealname",
];

const BUSINESS_OPERATOR_LABELS: Record<string, string> = {
  HS: "回收操作人",
  TH: "提号操作人",
  DG: "代挂操作人",
};

const ACCOUNT_PROFILE_FIELD_DEFINITIONS: AccountProfileFieldDefinition[] = [
  { key: "gameType", cfgKey: "game_type", fallback: "游戏 / 产品类型", getValue: ({ account }) => fallbackValue(account.game_type) },
  { key: "gameAccount", cfgKey: "game_account", fallback: "游戏账号 / 产品", getValue: ({ account }) => fallbackValue(account.game_account) },
  { key: "campAccount", cfgKey: "camp_account", fallback: "营地账号", getValue: ({ account }) => fallbackValue(account.camp_account) },
  {
    key: "password",
    cfgKey: "game_password",
    fallback: "账号密码",
    getValue: ({ account }) => fallbackValue(account.game_password),
  },
  { key: "channelRegion", cfgKey: "channel_region", fallback: "渠道 / 区服", getValue: channelRegionValue },
  {
    key: "secondary",
    cfgKey: "has_secondary",
    fallback: "有无二次",
    getValue: ({ account }) => account.has_secondary == null ? "-" : account.has_secondary ? "有" : "无",
  },
  { key: "walletRealname", cfgKey: "wallet_realname", fallback: "钱包实名", getValue: ({ account }) => account.wallet_realname === "Y" ? "已注销" : account.wallet_realname === "N" ? "未注销" : fallbackValue(account.wallet_realname) },
  { key: "note", cfgKey: "game_account_note", fallback: "账号备注", getValue: ({ account }) => fallbackValue(account.note) },
];

function buildAccountProfileFields(source: AccountProfileValueSource): AccountProfileField[] {
  return ACCOUNT_PROFILE_FIELD_DEFINITIONS.map(({ getValue, ...definition }) => ({
    ...definition,
    value: getValue(source),
  }));
}

function accountImages(account: Account) {
  return {
    secondary: account.secondary_images ?? [],
    walletRealname: account.wallet_realname_images ?? [],
  };
}

/** 板块1：游戏账号信息。基础字段、图片和账号自定义字段统一在此收口。 */
export function OrderDetailProfileSection({
  meta,
  account,
  detail,
  editing = false,
  onProfileChange,
  orderDrafts,
  employees = [],
}: {
  meta: OrderDetailMeta;
  account?: Account | null;
  detail?: AccountExecutionDetail | null;
  editing?: boolean;
  onProfileChange?: (changes: Partial<Account>) => void;
  orderDrafts?: Record<number, OrderDraft>;
  employees?: OrderEmployeeOption[];
}) {
  const { can } = useSession();
  const canReadPassword = can("order.read") && can("order.password.read");
  const mobile = useH5Viewport();
  const desktopExpanded = useContext(DesktopOrderDetailContext);
  const creationOrder = useMemo(
    () => detail?.orders.find((order) => order.order_no === meta.sourceOrderNo),
    [detail, meta.sourceOrderNo],
  );
  const creationOrderType = creationOrder?.order_type ?? undefined;
  const businessOperatorLabel = creationOrderType ? BUSINESS_OPERATOR_LABELS[creationOrderType] : undefined;
  const draftOperatorIds = creationOrder ? orderDrafts?.[creationOrder.order_id]?.form_extra?.business_responsible_ids : undefined;
  const employeeNames = useMemo(() => indexEmployeeNames(employees), [employees]);
  const businessOperator = Array.isArray(draftOperatorIds)
    ? operatorNamesById(draftOperatorIds, employeeNames, () => "未知员工") || "-"
    : creationOrder?.operator || "-";
  const { config: creationConfig, ready: configReady, error: configError, retry: retryConfig } = useOrderFormConfig(creationOrderType);
  const { labels: sectionLabels } = useOrderFormSectionLabels(creationOrderType);
  const { data: gameTypes, loading: gamesLoading, error: gamesError, reload: reloadGames, gameLabel, channelLabel } = useGameReferences();
  // 编辑态必须以本地草稿 account 为唯一受控源；详情快照只用于只读展示。
  // 否则每次输入都会被 detail.account 的旧值覆盖，表现为输入框无法编辑。
  const profileAccount = account;
  const hasOtherFields = Object.keys(profileAccount?.extra_values ?? {}).some((key) => !creationConfig[key]);
  const inventoryFields = useOrderFormConfig(configReady && hasOtherFields ? "INVEDIT" : undefined);
  const extraDefinitions = useMemo(
    () => ({ ...inventoryFields.config, ...creationConfig }),
    [creationConfig, inventoryFields.config],
  );
  const profileSource = useMemo(() => profileAccount ? ({ account: {
    ...profileAccount,
    game_type: (creationOrder?.game_type_snapshot === profileAccount.game_type ? creationOrder?.game_type_label : null) || (profileAccount.game_type ? gameLabel(profileAccount.game_type) : profileAccount.game_type),
    channel_region: (creationOrder?.channel_region_snapshot === profileAccount.channel_region ? creationOrder?.channel_region_label : null) || (profileAccount.channel_region ? channelLabel(profileAccount.channel_region) : profileAccount.channel_region),
  } }) : null, [profileAccount, creationOrder, gameLabel, channelLabel]);
  const accountProfileFields = useMemo(
    () => profileSource ? buildAccountProfileFields(profileSource) : [],
    [profileSource],
  );
  const visibleAccountProfileFields = useMemo(() => {
    // 是否允许补录以原始值为准，避免输入首字后字段被过滤。
    const original = editing && detail?.account ? buildAccountProfileFields({ account: detail.account }) : accountProfileFields;
    return accountProfileFields.filter((field) => {
      if (field.key === "password" && (!canReadPassword || !profileAccount || !("game_password" in profileAccount))) return false;
      return isFieldActive(creationConfig, field.cfgKey)
        || (editing && original.some(item => item.key === field.key && item.value === "-"));
    });
  }, [accountProfileFields, canReadPassword, creationConfig, detail?.account, editing, profileAccount]);
  const images = useMemo(() => profileAccount ? accountImages(profileAccount) : { secondary: [], walletRealname: [] }, [profileAccount]);

  const accountExtraItems = useMemo(() => {
    if (!configReady || (hasOtherFields && !inventoryFields.ready)) return [];
    const extraValues = profileAccount?.extra_values ?? {};
    const existing = buildFormExtraDisplay(extraValues, Object.values(extraDefinitions)).filter((item) => {
      const creationField = creationConfig[item.key];
      return creationField ? creationField.section === "ACCOUNT_PRODUCT"
        : !inventoryFields.config[item.key] || inventoryFields.config[item.key].is_custom;
    });
    const existingByKey = new Map(existing.map((item) => [item.key, item]));
    const configured = Object.values(creationConfig)
      .filter((field) => field.is_custom && field.is_active && field.section === "ACCOUNT_PRODUCT")
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((field) => existingByKey.get(field.field_key)
        ?? { key: field.field_key, label: field.label, value: "", status: "active" as const });
    const configuredKeys = new Set(configured.map((item) => item.key));
    return [...configured, ...existing.filter((item) => !configuredKeys.has(item.key))];
  }, [configReady, creationConfig, extraDefinitions, hasOtherFields, inventoryFields.config, inventoryFields.ready, profileAccount]);

  const title = sectionLabels["ACCOUNT_PRODUCT"] ?? "游戏账号信息";
  const status = <>
      {editing ? <ErrorBanner error={gamesError} retrying={gamesLoading} onRetry={() => void reloadGames()} /> : null}
      {!editing ? <FieldConfigStatus scope="PROFILE" ready={configReady} error={configError} retry={retryConfig} /> : null}
      {configReady && hasOtherFields ? <FieldConfigStatus scope="PROFILE_HISTORY" ready={inventoryFields.ready} error={inventoryFields.error} retry={inventoryFields.retry} /> : null}
  </>;
  const operatorLabel = businessOperatorLabel && fieldLabel(creationConfig, "business_responsible_ids", businessOperatorLabel);
  const extraFields = accountExtraItems.map((item) => ({
    ...item,
    label: `${item.label}${item.status === "deleted" ? "（已删除）" : item.status === "inactive" ? "（已停用）" : ""}`,
    display: formatExtraDisplayValue(item.value, extraDefinitions[item.key]?.options) || "-",
  }));
  const optional = <span className="order-detail__optional">（选填）</span>;
  const secondaryGallery = <OrderDetailImageGallery images={images.secondary} field="secondary_images" altPrefix="二次图片" ownerKey={account?.id} editing={editing} onChange={(next) => onProfileChange?.({ secondary_images: next })} />;
  const walletGallery = <OrderDetailImageGallery images={images.walletRealname} field="wallet_realname_images" altPrefix="钱包实名图片" ownerKey={account?.id} editing={editing} onChange={(next) => onProfileChange?.({ wallet_realname_images: next })} />;
  function profileLabel({ key, cfgKey, fallback }: AccountProfileField) {
    const label = fieldLabel(creationConfig, cfgKey, fallback);
    if ((!mobile && !desktopExpanded) || label.replace(/\s/g, "") !== fallback.replace(/\s/g, "")) return label;
    return key === "gameType" ? (mobile ? "游戏名称" : "游戏类型") : key === "gameAccount" ? "游戏账号" : label;
  }
  function readProfileValue({ key, value, fallback }: AccountProfileField, label: string) {
    if ((!COPYABLE_PROFILE_KEYS.has(key) && !(desktopExpanded && key === "note")) || (desktopExpanded && value === "-")) return value;
    const inline = desktopExpanded || mobile;
    return <CopyableValue label={desktopExpanded ? label : fallback} value={value} inline={inline} maskable={inline && key === "password"} />;
  }
  const note = visibleAccountProfileFields.find((field) => field.key === "note");
  const operator = operatorLabel ? { key: "operator", label: operatorLabel, value: businessOperator } : null;

  if (mobile && !editing) {
    const fields: H5DetailField[] = [];
    for (const field of visibleAccountProfileFields) {
      const { key, value } = field;
      if (key === "note" || (value === "-" && key !== "gameType" && key !== "gameAccount")) continue;
      const label = profileLabel(field);
      fields.push({ key, label, value: readProfileValue(field, label) });
    }
    if (operator && operator.value !== "-") fields.push(operator);
    if (images.secondary.length) fields.push({ key: "secondary_images", label: "二次图片或录屏", value: secondaryGallery, wide: true });
    if (images.walletRealname.length) fields.push({ key: "wallet_realname_images", label: "钱包实名图片或录屏", value: walletGallery, wide: true });
    for (const { key, label, display } of extraFields) fields.push({ key: `extra-${key}`, label, value: display });
    if (note && note.value !== "-") fields.push({ key: note.key, label: profileLabel(note), value: note.value, wide: true });
    return <H5OrderProfile game={profileSource?.account.game_type} icon={customIcon(gameTypes, profileAccount?.game_type)} title={title} orderNo={meta.sourceOrderNo} fields={fields} status={status} />;
  }

  const desktopFields: DesktopDetailField[] = [];
  if (desktopExpanded) {
    const byKey = new Map(visibleAccountProfileFields.map(field => [field.key, field]));
    for (const key of DESKTOP_PROFILE_FIELDS) {
      const field = byKey.get(key);
      if (!field) continue;
      const label = profileLabel(field);
      desktopFields.push({ key, label, value: editing
        ? <EditableProfileField field={field} account={profileAccount} gameTypes={gameTypes} gameTypesUnavailable={gamesLoading || Boolean(gamesError)} onChange={onProfileChange} />
        : readProfileValue(field, label) });
    }
    if (operator) desktopFields.splice(Math.min(5, desktopFields.length), 0, operator);
    desktopFields.push(
      { key: "secondary_images", label: "二次验证附件", span: editing ? 2 : undefined, value: editing || images.secondary.length ? secondaryGallery : "-" },
      { key: "wallet_realname_images", label: "钱包实名附件", span: editing ? 2 : undefined, value: editing || images.walletRealname.length ? walletGallery : "-" },
    );
    if (note) {
      const label = profileLabel(note);
      desktopFields.push({ key: note.key, label, span: "full", value: editing
        ? <EditableProfileField field={note} account={profileAccount} gameTypes={gameTypes} gameTypesUnavailable={gamesLoading || Boolean(gamesError)} onChange={onProfileChange} />
        : readProfileValue(note, label) });
    }
  }

  return (
    <OrderDetailSection title="游戏账号信息" label={title}
      className={mobile ? "order-detail__section--profile h5-detail-group" : "order-detail__section--profile"}>
      {status}
      <div className="order-detail__meta">
        <div className="order-detail__meta-group">
          {!mobile && <div className="order-detail__meta-group-title">账号资料</div>}
          {desktopExpanded ? <DesktopDetailFields fields={desktopFields} /> : <>
            <OrderDetailDescriptions columns={3}>
              {visibleAccountProfileFields.map((field) => {
                const label = profileLabel(field);
                return <Descriptions.Item key={field.key} label={label}>
                  {editing ? (
                    <EditableProfileField field={field} account={profileAccount} gameTypes={gameTypes} gameTypesUnavailable={gamesLoading || Boolean(gamesError)} onChange={onProfileChange} />
                  ) : readProfileValue(field, label)}
                </Descriptions.Item>;
              })}
              {operator && <Descriptions.Item label={operator.label}>{operator.value}</Descriptions.Item>}
            </OrderDetailDescriptions>
            <Descriptions className="order-detail__meta-table" size="small" bordered column={2}>
              <Descriptions.Item label={mobile ? <>二次凭证{optional}</> : "二次图片或录屏（选填）"}>
                {secondaryGallery}
              </Descriptions.Item>
              <Descriptions.Item label={mobile ? <>钱包实名凭证{optional}</> : "钱包实名图片或录屏（选填）"}>
                {walletGallery}
              </Descriptions.Item>
            </Descriptions>
          </>}
        </div>
        {extraFields.length > 0 && (
          <div className="order-detail__meta-group">
            <div className="order-detail__meta-group-title">{sectionLabels["ACCOUNT_PRODUCT"] ?? "账号 / 产品补充信息"}</div>
            {desktopExpanded && !editing ? <DesktopDetailFields fields={extraFields.map(({ key, label, display }) => ({ key, label, value: display }))} /> : <OrderDetailDescriptions columns={3}>
              {extraFields.map((item) => (
                <Descriptions.Item key={item.key} label={item.label}>
                  {editing && item.status === "active" && creationConfig[item.key] ? (
                    <OrderDetailCustomFieldInput
                      label={item.label}
                      definition={creationConfig[item.key]}
                      value={profileAccount?.extra_values?.[item.key]}
                      onChange={(value) => onProfileChange?.({
                        extra_values: {
                          ...(profileAccount?.extra_values ?? {}),
                          [item.key]: value,
                        },
                      })}
                    />
                  ) : item.display}
                </Descriptions.Item>
              ))}
            </OrderDetailDescriptions>}
          </div>
        )}
      </div>
    </OrderDetailSection>
  );
}
