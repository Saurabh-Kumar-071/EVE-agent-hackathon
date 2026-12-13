import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateRequestHeaders } from "@/auth/session";
import {
  reviewAndCorrectInvoice,
  runCompanyInvoiceAudit,
} from "@/services/upload-and-invoice.service";
import { connectToDatabase } from "@/db/connection";
import { InvoiceModel } from "@/db/models";
import { buildInvoiceScopeFilter } from "@/auth/rbac";
import { checkRateLimit, handleApiError, parseJsonBody } from "@/lib/http";

const reviewInvoiceSchema = z.object({
  invoiceId: z.string().min(1),
  expectedVersion: z.number().int().positive(),
  lrNumber: z.string().nullable().optional(),
  billedBaseFreight: z.number().nonnegative().optional(),
  totalAmount: z.number().nonnegative().optional(),
  approvePayment: z.boolean().optional(),
  markExtraChargesAgreed: z
    .array(z.object({ label: z.string(), agreedTo: z.boolean() }))
    .optional(),
});

export async function GET(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    await connectToDatabase();
    const scope = buildInvoiceScopeFilter(auth);
    const url = new URL(request.url);
    const billingPeriod = url.searchParams.get("billingPeriod") ?? undefined;
    const previousPeriod = url.searchParams.get("previousPeriod") ?? undefined;
    const prevLabel = previousPeriod?.trim() || "PRIOR_QUARTER";

    const [audit, rawInvoices] = await Promise.all([
      runCompanyInvoiceAudit(auth, { billingPeriod, previousPeriod }),
      InvoiceModel.find({
        ...scope,
        ...(billingPeriod
          ? { billingPeriod }
          : { billingPeriod: { $ne: prevLabel } }),
      })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
    ]);
    return NextResponse.json({ ok: true, audit, invoices: rawInvoices });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PATCH(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const body = await parseJsonBody(request, reviewInvoiceSchema);
    const updated = await reviewAndCorrectInvoice(auth, body);
    return NextResponse.json({ ok: true, invoice: updated });
  } catch (err) {
    return handleApiError(err);
  }
}
