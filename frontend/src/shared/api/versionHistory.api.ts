/** 读取部署成功后生成的公开版本凭据。 */
export async function getReleaseReceipt(version: string, signal: AbortSignal): Promise<unknown | null> {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  const response = await fetch(`/release-info/${version}.json`, { cache: "no-store", signal });
  return response.ok ? response.json() : null;
}
