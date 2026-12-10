/** 读取部署成功后生成的公开版本凭据。 */
export async function getReleaseReceipt(version: string, signal: AbortSignal): Promise<unknown | null> {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  const response = await fetch(`/release-info/${version}.json`, { cache: "no-store", signal });
  return response.ok ? response.json() : null;
}

/** 读取新前端构建携带的公开更新摘要，并核对版本归属。 */
export async function getVersionUpdate(version: string, signal: AbortSignal): Promise<{ version: string; h5Version: string | null; highlights: string[] } | null> {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  const response = await fetch(`/version-update.json?version=${encodeURIComponent(version)}`, { cache: "no-store", signal });
  if (!response.ok) return null;
  const value: unknown = await response.json();
  if (!value || typeof value !== "object") return null;
  const { version: recordedVersion, h5Version, highlights } = value as Record<string, unknown>;
  if (recordedVersion !== `V${version}` || !Array.isArray(highlights) || !highlights.every((item) => typeof item === "string")) return null;
  return { version: recordedVersion, h5Version: typeof h5Version === "string" ? h5Version : null, highlights };
}
