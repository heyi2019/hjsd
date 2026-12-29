// 底层组件仅由这些实现文件直接引用，其他调用方必须走共享入口。
export const MODAL_OWNERS = new Set(["BusinessActionModal", "FeatureModal", "ConfirmDialog"]
  .map(name => "src/shared/ui/modals/" + name + ".tsx"));
export const CONFIRM_BUTTON_OWNER = "src/shared/ui/ConfirmButton.tsx";
export const CONFIRM_API_OWNER = "src/shared/ui/appFeedback.ts";
export const SELECT_OWNER = "src/shared/ui/Select.tsx";
export const SEARCH_OWNER = "src/shared/ui/filters/SearchInput.tsx";
export const POOL_OWNER = "src/shared/lib/referenceOptions.ts";
export const DATE_OWNER = "src/shared/ui/DateField.tsx";
export const REGISTRATION_OWNER = "src/shared/ui/modals/BusinessRegistrationModal.tsx";

// 只有共享组件库本体不适用页面复用规则。身份页仍检查每个独立操作。
export const COMPONENT_ROOTS = ["src/shared/ui/", "H5/shared/ui/"];

export const FORM_OWNER = "src/shared/ui/modals/BusinessRegistrationForm.tsx";

export function checkOwners({ sources }, rules, fail) {
  for (const [id, { owners }] of Object.entries(rules)) {
    if (!owners) continue;
    for (const file of typeof owners === "string" ? [owners] : owners) {
      if (!/^(src|H5)\/shared\//.test(file) || !sources.has(file)) {
        fail("guard-input", file, 1, "缺少 " + id + " 的共享实现，迁移时须同步规则入口");
      }
    }
  }
}
