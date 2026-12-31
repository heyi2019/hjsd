import { createContext } from "react";

/** 从分润消息打开的这张订单，普通打开和其他订单保持默认收起。 */
export const AllocationFocus = createContext<number | null>(null);
