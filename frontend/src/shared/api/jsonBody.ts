/** 序列化后的请求体已可直接发送，避免 Axios 再解析并编码大凭证。 */
export const jsonBodyConfig = {
  headers: { "Content-Type": "application/json" },
  transformRequest: (body: string) => body,
};

export function encodeJsonBody(payload: object, maximum?: { bytes: number; message: string }) {
  const body = JSON.stringify(payload);
  if (maximum && new Blob([body]).size > maximum.bytes) throw new Error(maximum.message);
  return body;
}
