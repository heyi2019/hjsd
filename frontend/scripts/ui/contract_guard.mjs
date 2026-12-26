// 这些枚举的值会直接进 StatusTag，必须全部有中文标签
const STATUS_ENUMS = [
  "OrderStatus", "InstallmentStatus", "AccountStatus", "PoolStatus", "DepositStatus",
];
/** 取枚举块。注意：传给 new RegExp 的模式里反斜杠必须双写（`\\(`），
 *  否则 JS 字符串会把 `\(` 变成空转义 `(`，整条规则静默失效。 */
const ENUM_BLOCK = (name) =>
  new RegExp(`class ${name}\\(StrEnum\\):[\\s\\S]*?(?=\\n(?:class|def) )`);

export function checkContracts({ sources, enums, pages }, fail) {
  // 规则 5：端口不得回退 8000（已被 Docker 占用）
  const client = sources.get("src/shared/api/client.ts");
  if (client.includes("127.0.0.1:8000")) fail("port", "client.ts 仍指向 8000（应为 8123）");
  if (!client.includes("127.0.0.1:8123")) fail("port", "client.ts 缺少 8123 兜底基址");

  // 规则 6：StatusTag 必须覆盖后端状态枚举（否则页面上直接露出英文枚举）
  const statusTagSrc = sources.get("src/shared/ui/StatusTag.tsx");
  const labelBlockM = statusTagSrc.match(/const LABELS[^=]*=\s*\{([\s\S]*?)\n\};/);
  const labelKeys = labelBlockM
    ? [...labelBlockM[1].matchAll(/^\s{2}([A-Z_]+):/gm)].map((m) => m[1])
    : [];
  for (const enumName of STATUS_ENUMS) {
    const m = enums.match(ENUM_BLOCK(enumName));
    if (!m) {
      fail("status-label", `后端未找到枚举 ${enumName}，规则 6 覆盖不完整`);
      continue;
    }
    const values = [...m[0].matchAll(/^\s+[A-Z_]+\s*=\s*"([A-Z_]+)"/gm)].map((x) => x[1]);
    if (values.length === 0) {
      fail("status-label", `枚举 ${enumName} 解析出 0 个值，正则可能已失效`);
      continue;
    }
    for (const v of values) {
      if (!labelKeys.includes(v)) fail("status-label", `StatusTag 缺 ${enumName}.${v} 的中文标签`);
    }
  }

  // 规则 7：normalizeError 必须来自共享层，禁止各页面复制一份。
  for (const file of pages) {
    const text = sources.get(file);
    const match = text.match(/function\s+normalizeError\s*\(/);
    if (match) {
      fail(
        "normalize-error",
        `${file} → 重复实现 normalizeError，应从 shared/api/client 导入`,
      );
    }
    if (/\bnormalizeError\s*\(/.test(text) && !/from\s+"[^"]*shared\/api\/client"/.test(text)) {
      fail("normalize-error", `${file} → 调用 normalizeError 但未从共享层导入`);
    }
  }
}
