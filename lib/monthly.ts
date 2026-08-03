import { connectDb } from "./db";
import { MONTHLY_HOUR_CAP } from "./env";
import {
  buildRegistrationEventMonthFilter,
  parseCalendarMonthQuery,
} from "./calendar-la";
import { RegistrationEvent } from "@/models/RegistrationEvent";

export async function sumSuccessfulHoursThisLaMonth(
  now: Date = new Date(),
): Promise<number> {
  await connectDb();
  const { year, month } = parseCalendarMonthQuery({}, now);
  const monthFilter = buildRegistrationEventMonthFilter(year, month);
  const agg = await RegistrationEvent.aggregate<{ total: number }>([
    {
      $match: {
        status: "success",
        ...monthFilter,
      },
    },
    { $group: { _id: null, total: { $sum: "$durationHours" } } },
  ]);
  return agg[0]?.total ?? 0;
}

export function remainingHoursThisMonth(used: number): number {
  return Math.max(0, MONTHLY_HOUR_CAP - used);
}

export async function monthSummary(now: Date = new Date()): Promise<{
  usedHours: number;
  remainingHours: number;
  cap: number;
}> {
  const used = await sumSuccessfulHoursThisLaMonth(now);
  return {
    usedHours: used,
    remainingHours: remainingHoursThisMonth(used),
    cap: MONTHLY_HOUR_CAP,
  };
}
