import { H5Actions } from "@h5/shared/ui/H5Actions";
import { HelpHint } from "@/shared/ui/HelpHint";
import { useSession, type Permission } from "@/shared/state/session";
import { Space } from "antd";
import type { ReactNode } from "react";

type Props = {
  mobile: boolean;
  provider: string;
  model: ReactNode;
  status: ReactNode;
  edit: ReactNode;
  test: ReactNode;
  testPermission: Permission;
  help: ReactNode;
  helpLabel?: string;
  toggle?: ReactNode;
};

export function AiModelRow({ mobile, provider, model, status, edit, test, testPermission, help, helpLabel = "测试连接", toggle }: Props) {
  const Actions = mobile ? H5Actions : Space;
  const { can } = useSession();
  return <div className="ai-model-row">
    <strong>{provider}</strong>
    <span>{model}</span>
    <span>{status}</span>
    <Actions wrap>
      {edit}
      {can(testPermission) && <HelpHint label={helpLabel} text={test}>{help}</HelpHint>}
      {toggle}
    </Actions>
  </div>;
}
