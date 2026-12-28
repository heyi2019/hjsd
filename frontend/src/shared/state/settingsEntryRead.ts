import type { Branding } from "../api/branding.api";
import type { DaySchedule } from "../lib/daySchedule";
import { createEntryRead } from "./entryRead";

export const brandingEntry = createEntryRead<Branding>("/settings/appearance");
export const scheduleEntry = createEntryRead<DaySchedule>("/settings/config-center/preferences/workbench-schedule");
