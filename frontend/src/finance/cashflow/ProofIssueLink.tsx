import { Link } from "react-router-dom";

export function ProofIssueLink({ number }: { number: string }) {
  return <Link className="cashflow-proof-issue" to={"/funds?tab=reconciliations&proof=" + encodeURIComponent(number)}
    onClick={event => event.stopPropagation()}>凭证异常</Link>;
}
