/** 经营损益：按月展示团队收入、成本与利润。 */

import { MonthlyPnl } from "./MonthlyPnlReport";
import type { ReportRange } from "../shared";

export function OperatingPnl({ range }: { range: ReportRange }) {
  return (
    <div className="ui-stack">
      <MonthlyPnl range={range} />
    </div>
  );
}
