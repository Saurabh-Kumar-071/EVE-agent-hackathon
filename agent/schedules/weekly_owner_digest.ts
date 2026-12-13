import { defineSchedule } from "eve/schedules";

export default defineSchedule({
  cron: "0 18 * * 6",
  timezone: "Asia/Kolkata",
  content:
    "Run audit_invoices and get_overdue_shipments to produce a weekly logistics cost and transporter reliability summary without fabricating any missing records.",
});
