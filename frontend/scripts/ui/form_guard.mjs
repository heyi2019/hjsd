import { FORM_SCOPE_WHITELIST } from "./guard_exceptions.mjs";

// 表单可直接取配置，也可通过 FieldConfigScope 向子组件提供配置。
const CONFIG_MODULE_RE = /from\s+"[^"]*configurable-field\/context"/;
const WIRED_RE = /FieldConfigScope|useOrderFormConfig/;

export function checkForms({ views, sources }, fail) {
  let wiredCount = 0;
  for (const rel of views) {
    const text = sources.get(rel);
    // 业务表单统一使用共享 BusinessRegistrationForm；保留对原生 antd Form 的识别以覆盖
    // 登录、查询等非业务表单和 Form.List/Form.Item 的宿主文件。
    if (!(/<(?:Form|BusinessRegistrationForm|BusinessRegistrationModal)[\s>]/.test(text) && /onFinish\s*[=:]/.test(text))) continue;
    if (WIRED_RE.test(text) && CONFIG_MODULE_RE.test(text)) {
      wiredCount++;
      continue;
    }
    if (FORM_SCOPE_WHITELIST.has(rel)) continue;
    fail(
      "form-scope",
      `${rel} → 录入表单未接入「设置-表单字段」配置体系（须 FieldConfigScope / useOrderFormConfig；确属系统表单则加入 guard_exceptions.mjs 白名单并写明理由）`,
    );
  }
  // 规则 13 自检：全项目 0 个已接线表单 = 判定正则已失效（守卫假绿）。
  if (wiredCount === 0) {
    fail("form-scope", "全项目未找到任何已接线表单，规则 13 的判定正则可能已失效");
  }
}
