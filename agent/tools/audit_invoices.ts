import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Audit company freight invoices deterministically for duplicate LR numbers, unapproved extra charges (such as detention), math/OCR mismatches, GST anomalies, and quarter-over-quarter spend changes. Do NOT ask the user for billingPeriod or previousPeriod unless they want specific custom periods—call this tool immediately with {} to audit all current invoices against the prior quarter.",
  inputSchema: z.object({
    billingPeriod: z
      .string()
      .optional()
      .describe(
        "Optional current billing period filter (e.g. LAST_QUARTER). Leave omitted unless the user explicitly specified a period."
      ),
    previousPeriod: z
      .string()
      .optional()
      .describe(
        "Optional baseline period label (defaults to PRIOR_QUARTER). Leave omitted unless the user explicitly specified one."
      ),
  }),
  async execute(input, ctx) {
    const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
    const { runCompanyInvoiceAudit } = await import(
      "@/services/upload-and-invoice.service"
    );

    const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
    const report = await runCompanyInvoiceAudit(auth, {
      billingPeriod: input.billingPeriod,
      previousPeriod: input.previousPeriod,
    });
    return JSON.parse(JSON.stringify(report));
  },
  toModelOutput(output: Record<string, unknown>) {
    // Keep large 42+ invoice audits compact in LLM context while preserving full findings
    const flagged = Array.isArray(output.results)
      ? (output.results as Array<{ suggestedStatus?: string; invoiceNumber?: string; lrNumber?: string | null; findings?: string[] }>).filter(
          (r) => r.suggestedStatus !== "VERIFIED"
        )
      : [];
    return {
      type: "json",
      value: {
        totalInvoices: output.totalInvoices,
        verifiedCount: output.verifiedCount,
        needsReviewCount: output.needsReviewCount,
        discrepancyCount: output.discrepancyCount,
        duplicateLrGroups: output.duplicateLrGroups,
        unapprovedCharges: output.unapprovedCharges,
        spendSummary: output.spendSummary,
        flaggedInvoices: flagged.slice(0, 25),
      },
    };
  },
});
