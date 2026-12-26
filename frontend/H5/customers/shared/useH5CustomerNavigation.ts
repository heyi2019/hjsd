import { matchPath, useMatch } from "react-router-dom";
import { useH5Back } from "@h5/shared/ui/useH5Back";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useH5ListNavigation, useH5ListParent } from "@h5/shared/ui/useH5ListNavigation";

function detailId(value?: string) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** 仅在当前用户能打开详情时隐藏列表布局和底部导航。 */
export function isH5CustomerDetail(pathname: string, can: (permission: string) => boolean) {
  if (matchPath("/customers/counterparties/by-number/:number", pathname)) return can("counterparty.read");
  if (matchPath("/customers/leads/by-number/:leadNo", pathname)) return can("lead.read");
  const detail = matchPath("/customers/:section/:id", pathname);
  if (!detailId(detail?.params.id)) return false;
  switch (detail?.params.section?.toLowerCase()) {
    case "profiles": return can("customer.read");
    case "counterparties": return can("counterparty.read");
    case "leads": return can("lead.read");
    default: return false;
  }
}

export function useH5CustomerNavigation(section: "profiles" | "counterparties" | "leads") {
  const mobile = useH5Viewport();
  const match = useMatch(`/customers/${section}/:id`);
  const openH5 = useH5ListNavigation(mobile ? match?.pathname : undefined);
  const h5Id = mobile ? detailId(match?.params.id) : undefined;
  const parent = useH5ListParent("/customers");
  const back = useH5Back(parent);
  function returnToList() {
    if (h5Id) back();
  }
  return { mobile, openH5, h5Id, parent, returnToList };
}
