import { useMatch } from "react-router-dom";
import { useH5Back } from "@h5/shared/ui/useH5Back";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useH5ListNavigation, useH5ListParent } from "@h5/shared/ui/useH5ListNavigation";

export function useH5CustomerNavigation(section: "profiles" | "counterparties" | "leads") {
  const mobile = useH5Viewport();
  const match = useMatch(`/customers/${section}/:id`);
  const openH5 = useH5ListNavigation(mobile ? match?.pathname : undefined);
  const id = Number(match?.params.id);
  const h5Id = mobile && Number.isSafeInteger(id) && id > 0 ? id : undefined;
  const parent = useH5ListParent("/customers");
  const back = useH5Back(parent);
  function returnToList() {
    if (h5Id) back();
  }
  return { mobile, openH5, h5Id, parent, returnToList };
}
