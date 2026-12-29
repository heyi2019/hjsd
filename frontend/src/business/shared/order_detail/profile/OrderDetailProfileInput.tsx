import { useContext } from "react";
import { DesktopOrderDetailContext } from "../DesktopOrderDetail";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { Input } from "antd";
import { EyeInvisibleOutlined, EyeOutlined } from "@ant-design/icons";
import type { Account } from "@/shared/api/types/accounts";
import type { GameTypeOption } from "@/shared/api/types/org";
import { Select } from "@/shared/ui";

export type AccountProfileKey =
  | "gameType"
  | "gameAccount"
  | "campAccount"
  | "password"
  | "channelRegion"
  | "secondary"
  | "walletRealname"
  | "note";

export function EditableProfileField({
  field,
  account,
  gameTypes,
  gameTypesUnavailable,
  onChange,
}: {
  field: { key: AccountProfileKey; fallback: string; value: string };
  account?: Account | null;
  gameTypes: GameTypeOption[];
  gameTypesUnavailable: boolean;
  onChange?: (changes: Partial<Account>) => void;
}) {
  const expanded = useContext(DesktopOrderDetailContext);
  if (field.key === "secondary") {
    return (
      <Select
        aria-label="编辑有无二次"
        value={account?.has_secondary == null ? undefined : account.has_secondary ? "Y" : "N"}
        placeholder="请选择"
        options={[{ value: "Y", label: "有" }, { value: "N", label: "无" }]}
        onChange={(value: string) => onChange?.({ has_secondary: value === "Y" })}
      />
    );
  }
  if (field.key === "walletRealname") {
    return (
      <Select
        aria-label="编辑钱包实名"
        allowClear
        value={account?.wallet_realname ?? undefined}
        placeholder="请选择"
        options={[{ value: "N", label: "未注销" }, { value: "Y", label: "已注销" }]}
        onChange={(value: string | undefined) => onChange?.({ wallet_realname: value ?? null })}
      />
    );
  }
  if (field.key === "channelRegion") {
    const channels = gameTypes.find((item) => item.value === account?.game_type)?.channel_regions ?? [];
    const options = account?.channel_region && !channels.some((item) => item.value === account.channel_region)
      ? [...channels, { value: account.channel_region, label: field.value, disabled: true }]
      : channels;
    return (
      <Select aria-label="编辑渠道区服" disabled={gameTypesUnavailable} value={account?.channel_region ?? undefined} options={options} placeholder="请选择渠道 / 区服" onChange={(value: string) => onChange?.({ channel_region: value })} />
    );
  }
  if (field.key === "gameType") {
    const games = gameTypes.filter((item) => item.is_active || item.value === account?.game_type).map((item) => ({ value: item.value, label: item.name }));
    const options = account?.game_type && !games.some((item) => item.value === account.game_type)
      ? [...games, { value: account.game_type, label: field.value, disabled: true }]
      : games;
    return <Select aria-label="编辑游戏 / 产品类型" disabled={gameTypesUnavailable} value={account?.game_type ?? undefined}
      options={options}
      placeholder="请选择游戏类型" onChange={(value: string) => onChange?.({ game_type: value, channel_region: null })} />;
  }
  const value = field.key === "gameAccount"
        ? account?.game_account ?? ""
        : field.key === "campAccount"
          ? account?.camp_account ?? ""
          : field.key === "password"
            ? account?.game_password ?? ""
            : account?.note ?? "";
  const key = field.key === "gameAccount"
        ? "game_account"
        : field.key === "campAccount"
          ? "camp_account"
          : field.key === "password"
            ? "game_password"
            : "note";
  const suffix = expanded ? <CopyableValue inline buttonOnly label={field.fallback} value={value} /> : undefined;
  if (field.key === "password") {
    return <Input.Password suffix={suffix} aria-label={`编辑${field.fallback}`} value={value} autoComplete="off"
      iconRender={(visible) => <button type="button" aria-label={visible ? "隐藏账号密码" : "显示账号密码"} className="ant-input-password-icon">{visible ? <EyeOutlined /> : <EyeInvisibleOutlined />}</button>}
      onChange={(event) => onChange?.({ game_password: event.target.value })} />;
  }
  return <Input suffix={suffix}
    autoCapitalize="none" autoCorrect="off" spellCheck={false}
    autoComplete="off" aria-label={`编辑${field.fallback}`} value={value} onChange={(event) => onChange?.({ [key]: event.target.value })} />;
}
