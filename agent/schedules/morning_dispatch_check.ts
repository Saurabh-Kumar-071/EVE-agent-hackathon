import { defineSchedule } from "eve/schedules";

export default defineSchedule({
  cron: "0 9 * * 1-6",
  timezone: "Asia/Kolkata",
  content:
    "Run get_overdue_shipments to identify any consignments past their promised delivery date or missing promised dates, and compile a concise morning dispatch action summary for the Dispatch Manager.",
});
