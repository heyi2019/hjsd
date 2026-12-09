/// <reference types="vite/client" />

declare module "virtual:version-history" {
  const records: import("./settings/version_history/versionHistory").PublishedVersionRecord[];
  export default records;
}
