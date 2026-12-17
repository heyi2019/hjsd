import { createContext } from "react";
import type { DeviceLayout } from "../../api/types/forms";

/** 只传递当前端的布局。业务值与校验仍由外层 Form 管理。 */
export const DeviceLayoutContext = createContext<DeviceLayout | undefined>(undefined);
