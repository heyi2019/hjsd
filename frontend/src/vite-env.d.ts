/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 游客体验站公网入口（含协议与主机，不含尾斜杠）；未配置时回退当前站点同源。 */
  readonly VITE_GUEST_ORIGIN?: string;
}

declare module "virtual:version-history" {
  const records: {
    publishedVersions: import("./settings/version_history/versionHistory").PublishedVersionRecord[];
    currentCandidate: import("./settings/version_history/versionHistory").CurrentVersionCandidate | null;
  };
  export default records;
}
