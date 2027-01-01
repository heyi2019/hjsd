import { LockOutlined } from "@ant-design/icons";
import { Form, Input } from "antd";
import { useSession } from "@/shared/state/session";
import { BusinessRegistrationModal, ErrorBanner } from "@/shared/ui";
import type { UserActions } from "./useUserActions";

export function PasswordResetModal({ actions }: { actions: UserActions }) {
  const { can } = useSession();
  const { resetting, setResetting, resetForm, resetAction, mobile, resetPassword } = actions;
  return (
    <BusinessRegistrationModal centered={!mobile} width={mobile ? undefined : 460} wrapClassName={mobile ? "settings-config-edit" : "settings-overlay password-reset-modal"} size="compact" title={`重置密码：${resetting?.display_name ?? ""}`} open={Boolean(resetting) && can("user.reset-password")} onCancel={() => { if (!resetAction.isPending()) setResetting(null); }} onOk={() => resetForm.submit()} confirmLoading={resetAction.pending} okButtonProps={{ disabled: resetAction.pending }} destroyOnHidden
      fieldCount={1}
      desktopPresentation={{ icon: <LockOutlined aria-hidden /> }}
      afterOpenChange={visible => { if (visible && !mobile) resetForm.focusField("password"); }}
      formProps={{
        fixedPurpose: "configuration",
        name: "resetUser",
        form: resetForm,
        onFinish: resetPassword,
        disabled: resetAction.pending,
      }}
      renderContent={(registrationForm) => (
        <>
          <ErrorBanner error={resetAction.error} />
          {registrationForm}
        </>
      )}
    >
      <Form.Item name="password" label="新密码" rules={[{ required: true, min: 8, message: "密码至少 8 位" }]}><Input.Password placeholder="新密码（至少 8 位）" autoComplete="new-password" /></Form.Item>
    </BusinessRegistrationModal>
  );
}
