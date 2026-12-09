/// <reference types="vite/client" />

declare module "virtual:version-history" {
  const records: {
    publishedVersions: import("./settings/version_history/versionHistory").PublishedVersionRecord[];
    currentCandidate: import("./settings/version_history/versionHistory").CurrentVersionCandidate | null;
  };
  export default records;
}
