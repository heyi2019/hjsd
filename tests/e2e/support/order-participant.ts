/** 为真实建单测试准备符合默认必填配置的参与方，不修改业务表单配置。 */
export function orderParticipant(orderType: "HS" | "TH" | "DG") {
  const name = `E2E-${crypto.randomUUID()}`;
  return orderType === "TH"
    ? { counterparty_input: { type: "PEER", role: "PEER", display_name: name, source: "E2E" } }
    : { customer_input: { role: orderType === "HS" ? "SELLER" : "CONSIGNOR", display_name: name, source: "E2E" } };
}
