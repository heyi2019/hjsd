import { preloadablePage } from "@/shared/reload/moduleRecovery";

export const AiAcquisitionPage = preloadablePage(() => import("@/customers/wechat/AiAcquisitionPage").then(module => ({ default: module.AiAcquisitionPage })));
export const ArtworkPage = preloadablePage(() => import("@/workbench/artwork/ArtworkPage").then(module => ({ default: module.ArtworkPage })));
export const WeiboPublisherPage = preloadablePage(() => import("@/workbench/weibo_publisher/WeiboPublisherPage").then(module => ({ default: module.WeiboPublisherPage })));
