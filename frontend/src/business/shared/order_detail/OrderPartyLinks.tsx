import { h5ParentState } from "@h5/shared/ui/h5NavigationState";
import { Fragment } from "react";
import { Link, useLocation } from "react-router-dom";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "@/shared/state/session";
import { PARTY_ROLE_LABEL } from "./OrderDetail.shared";
import { partyDetailPath } from "@/shared/lib/partyNavigation";

type Party = { id?: number; name: string; role?: string };
type Props = {
  customers?: Party[];
  counterparties?: Party[];
  showRole?: boolean;
  separator?: string;
  mobile?: boolean;
};

function PartyProfileLink({ party, mobile }: { party: Party & { id: number; type: "customer" | "counterparty" }; mobile: boolean }) {
  const location = useLocation();
  const path = partyDetailPath(party.type, party.id, mobile);
  return <Link to={path} state={mobile ? h5ParentState(location.pathname, location.search) : undefined}
    onClick={(event) => event.stopPropagation()}>{party.name}</Link>;
}

export function OrderPartyLinks({ customers = [], counterparties = [], showRole = true, separator = " · ", mobile }: Props) {
  const { can } = useSession();
  const isH5Viewport = useH5Viewport();
  const isMobile = mobile ?? isH5Viewport;
  const parties = [
    ...customers.map((party) => ({ ...party, type: "customer" as const })),
    ...counterparties.map((party) => ({ ...party, type: "counterparty" as const })),
  ];

  return <>{parties.map((party, index) => {
    return <Fragment key={`${party.type}-${party.id ?? index}-${party.role ?? ""}`}>
      {index > 0 && separator}{showRole && party.role && `${PARTY_ROLE_LABEL[party.role] ?? party.role} `}
      {party.id && can(`${party.type}.read`)
        ? <PartyProfileLink party={{ ...party, id: party.id }} mobile={isMobile} />
        : party.name}
    </Fragment>;
  })}</>;
}
