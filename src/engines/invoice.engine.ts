export interface InvoiceExtraCharge {
  label: string;
  amount: number;
  agreedTo?: boolean | null;
}

export interface InvoiceRecordInput {
  invoiceId: string;
  invoiceNumber: string;
  lrNumber?: string | null;
  shipmentId?: string | null;
  transporterId?: string | null;
  transporterName?: string | null;
  invoiceDate?: string | Date | null;
  deliveryDate?: string | Date | null;
  billedBaseFreight: number;
  extraCharges: InvoiceExtraCharge[];
  gstShown: boolean;
  cgst?: number | null;
  sgst?: number | null;
  igst?: number | null;
  totalAmount: number;
  ocrConfidence?: number | null;
  handwrittenDetected?: boolean;
  weightKg?: number | null;
}

export interface ExpectedQuoteBenchmark {
  shipmentId?: string;
  lrNumber?: string;
  expectedBaseFreight: number;
  allowedExtraLabels?: string[];
  expectedGstRatePercent?: number | null;
}

export type InvoiceAnomalyCode =
  | "MATH_MISMATCH"
  | "MISSING_LR"
  | "DUPLICATE_LR_BILLED"
  | "UNAPPROVED_EXTRA_CHARGE"
  | "RATE_VARIANCE"
  | "GST_NOT_SHOWN"
  | "GST_COLUMN_MISMATCH"
  | "LOW_OCR_CONFIDENCE"
  | "HANDWRITTEN_NEEDS_REVIEW";

export interface InvoiceVerificationResult {
  invoiceId: string;
  invoiceNumber: string;
  lrNumber: string | null;
  computedSubtotal: number;
  computedGst: number;
  computedTotal: number;
  billedTotal: number;
  mathDelta: number;
  expectedBaseFreight: number | null;
  baseVarianceAmount: number | null;
  unapprovedExtras: InvoiceExtraCharge[];
  anomalyFlags: InvoiceAnomalyCode[];
  findings: string[];
  needsHumanReview: boolean;
  suggestedStatus: "VERIFIED" | "NEEDS_REVIEW" | "DISCREPANCY_FLAGGED";
}

export interface QuarterSpendComparison {
  currentPeriodTotal: number;
  currentPeriodCount: number;
  previousPeriodTotal: number | null;
  previousPeriodCount: number | null;
  percentChange: number | null;
  unapprovedExtrasTotal: number;
  rateVarianceTotal: number;
  duplicateExposureTotal: number;
  gstIncludedCount: number;
  gstMissingCount: number;
  plainEnglishDrivers: string[];
}

export interface BatchInvoiceAuditReport {
  totalInvoices: number;
  verifiedCount: number;
  needsReviewCount: number;
  discrepancyCount: number;
  duplicateLrGroups: Array<{ lrNumber: string; invoiceNumbers: string[]; combinedAmount: number }>;
  unapprovedCharges: Array<{ invoiceNumber: string; lrNumber: string | null; label: string; amount: number }>;
  results: InvoiceVerificationResult[];
  spendSummary: QuarterSpendComparison;
}

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normalizeLr(lr?: string | null): string | null {
  if (!lr) return null;
  const cleaned = lr.trim().toUpperCase();
  return cleaned.length > 0 ? cleaned : null;
}

export function verifySingleInvoice(
  invoice: InvoiceRecordInput,
  options?: {
    benchmark?: ExpectedQuoteBenchmark | null;
    duplicateInvoiceNumbersForLr?: string[];
  }
): InvoiceVerificationResult {
  const anomalyFlags: InvoiceAnomalyCode[] = [];
  const findings: string[] = [];

  const extrasSum = roundMoney(
    invoice.extraCharges.reduce((sum, item) => sum + item.amount, 0)
  );
  const computedSubtotal = roundMoney(invoice.billedBaseFreight + extrasSum);

  const cgst = invoice.cgst ?? 0;
  const sgst = invoice.sgst ?? 0;
  const igst = invoice.igst ?? 0;
  const computedGst = roundMoney(cgst + sgst + igst);
  const computedTotal = roundMoney(computedSubtotal + computedGst);
  const mathDelta = roundMoney(invoice.totalAmount - computedTotal);

  if (Math.abs(mathDelta) > 1) {
    anomalyFlags.push("MATH_MISMATCH");
    findings.push(
      `Arithmetic mismatch (possible OCR or billing error): billed total ₹${invoice.totalAmount} vs line-item sum ₹${computedTotal} (delta ₹${mathDelta}).`
    );
  }

  const normalizedLr = normalizeLr(invoice.lrNumber);
  if (!normalizedLr) {
    anomalyFlags.push("MISSING_LR");
    findings.push("LR number is blank/missing; cannot link reliably to a shipment.");
  }

  if (
    options?.duplicateInvoiceNumbersForLr &&
    options.duplicateInvoiceNumbersForLr.length > 1
  ) {
    anomalyFlags.push("DUPLICATE_LR_BILLED");
    findings.push(
      `Duplicate LR check: LR ${normalizedLr} appears on multiple invoices (${options.duplicateInvoiceNumbersForLr.join(", ")}). Review before payment.`
    );
  }

  if (cgst < 0 || sgst < 0 || igst < 0) {
    anomalyFlags.push("GST_COLUMN_MISMATCH");
    findings.push("Negative GST value detected; possible OCR or billing extraction error.");
  }

  if (invoice.billedBaseFreight < 0 || invoice.extraCharges.some((e) => e.amount < 0)) {
    anomalyFlags.push("MATH_MISMATCH");
    findings.push("Negative freight or extra charge amount detected; requires human review.");
  }

  if (!invoice.gstShown) {
    anomalyFlags.push("GST_NOT_SHOWN");
    findings.push("GST is not shown on this invoice (verify whether transporter is GST-registered/exempt or omitted tax).");
  } else {
    if (cgst > 0 && sgst > 0 && igst > 0) {
      anomalyFlags.push("GST_COLUMN_MISMATCH");
      findings.push("Both CGST+SGST and IGST appear together; GST columns may be mis-extracted.");
    }
    if (computedGst === 0) {
      anomalyFlags.push("GST_COLUMN_MISMATCH");
      findings.push("Invoice indicates GST shown, but CGST/SGST/IGST values total ₹0.");
    }
  }

  if (invoice.ocrConfidence != null && invoice.ocrConfidence < 0.75) {
    anomalyFlags.push("LOW_OCR_CONFIDENCE");
    findings.push(
      `Low extraction confidence (${Math.round(invoice.ocrConfidence * 100)}%); requires human verification.`
    );
  }

  if (invoice.handwrittenDetected) {
    anomalyFlags.push("HANDWRITTEN_NEEDS_REVIEW");
    findings.push("Handwritten text detected on document; requires manual verification.");
  }

  const unapprovedExtras: InvoiceExtraCharge[] = [];
  const allowedExtras = new Set(
    (options?.benchmark?.allowedExtraLabels ?? []).map((l) => l.trim().toLowerCase())
  );

  for (const extra of invoice.extraCharges) {
    const labelNorm = extra.label.trim().toLowerCase();
    const explicitlyAgreed = extra.agreedTo === true || allowedExtras.has(labelNorm);
    if (!explicitlyAgreed) {
      unapprovedExtras.push(extra);
    }
  }

  if (unapprovedExtras.length > 0) {
    anomalyFlags.push("UNAPPROVED_EXTRA_CHARGE");
    findings.push(
      `Unapproved/unexplained extra charge(s): ${unapprovedExtras
        .map((e) => `${e.label} ₹${e.amount}`)
        .join(", ")}.`
    );
  }

  let expectedBaseFreight: number | null = null;
  let baseVarianceAmount: number | null = null;
  if (options?.benchmark) {
    expectedBaseFreight = roundMoney(options.benchmark.expectedBaseFreight);
    baseVarianceAmount = roundMoney(invoice.billedBaseFreight - expectedBaseFreight);
    if (Math.abs(baseVarianceAmount) > 1) {
      anomalyFlags.push("RATE_VARIANCE");
      findings.push(
        `Base freight billed ₹${invoice.billedBaseFreight} differs from quoted/expected ₹${expectedBaseFreight} by ${baseVarianceAmount > 0 ? "+" : ""}₹${baseVarianceAmount}.`
      );
    }
  }

  const hasDiscrepancy = anomalyFlags.some((f) =>
    [
      "MATH_MISMATCH",
      "DUPLICATE_LR_BILLED",
      "UNAPPROVED_EXTRA_CHARGE",
      "RATE_VARIANCE",
      "GST_COLUMN_MISMATCH",
    ].includes(f)
  );
  const needsHumanReview = anomalyFlags.length > 0;

  const suggestedStatus: InvoiceVerificationResult["suggestedStatus"] = hasDiscrepancy
    ? "DISCREPANCY_FLAGGED"
    : needsHumanReview
      ? "NEEDS_REVIEW"
      : "VERIFIED";

  return {
    invoiceId: invoice.invoiceId,
    invoiceNumber: invoice.invoiceNumber,
    lrNumber: normalizedLr,
    computedSubtotal,
    computedGst,
    computedTotal,
    billedTotal: roundMoney(invoice.totalAmount),
    mathDelta,
    expectedBaseFreight,
    baseVarianceAmount,
    unapprovedExtras,
    anomalyFlags,
    findings,
    needsHumanReview,
    suggestedStatus,
  };
}

export function auditInvoiceBatch(params: {
  invoices: InvoiceRecordInput[];
  benchmarksByLr?: Map<string, ExpectedQuoteBenchmark>;
  benchmarksByShipmentId?: Map<string, ExpectedQuoteBenchmark>;
  previousPeriodTotal?: number | null;
  previousPeriodCount?: number | null;
}): BatchInvoiceAuditReport {
  const lrToInvoices = new Map<string, InvoiceRecordInput[]>();
  for (const inv of params.invoices) {
    const lr = normalizeLr(inv.lrNumber);
    if (!lr) continue;
    const list = lrToInvoices.get(lr) ?? [];
    list.push(inv);
    lrToInvoices.set(lr, list);
  }

  const duplicateLrGroups: BatchInvoiceAuditReport["duplicateLrGroups"] = [];
  for (const [lrNumber, list] of lrToInvoices.entries()) {
    if (list.length > 1) {
      duplicateLrGroups.push({
        lrNumber,
        invoiceNumbers: list.map((i) => i.invoiceNumber),
        combinedAmount: roundMoney(list.reduce((s, i) => s + i.totalAmount, 0)),
      });
    }
  }

  const results: InvoiceVerificationResult[] = params.invoices.map((inv) => {
    const lr = normalizeLr(inv.lrNumber);
    const benchmark =
      (inv.shipmentId && params.benchmarksByShipmentId?.get(inv.shipmentId)) ||
      (lr && params.benchmarksByLr?.get(lr)) ||
      null;
    const dupNums = lr ? lrToInvoices.get(lr)?.map((x) => x.invoiceNumber) : undefined;
    return verifySingleInvoice(inv, {
      benchmark,
      duplicateInvoiceNumbersForLr: dupNums,
    });
  });

  const unapprovedCharges: BatchInvoiceAuditReport["unapprovedCharges"] = [];
  let unapprovedExtrasTotal = 0;
  let rateVarianceTotal = 0;
  let gstIncludedCount = 0;
  let gstMissingCount = 0;
  let currentPeriodTotal = 0;

  params.invoices.forEach((inv, idx) => {
    const res = results[idx]!;
    currentPeriodTotal += inv.totalAmount;
    if (inv.gstShown) gstIncludedCount += 1;
    else gstMissingCount += 1;

    for (const ex of res.unapprovedExtras) {
      unapprovedExtrasTotal += ex.amount;
      unapprovedCharges.push({
        invoiceNumber: inv.invoiceNumber,
        lrNumber: res.lrNumber,
        label: ex.label,
        amount: ex.amount,
      });
    }

    if (res.baseVarianceAmount != null && res.baseVarianceAmount > 0) {
      rateVarianceTotal += res.baseVarianceAmount;
    }
  });

  currentPeriodTotal = roundMoney(currentPeriodTotal);
  unapprovedExtrasTotal = roundMoney(unapprovedExtrasTotal);
  rateVarianceTotal = roundMoney(rateVarianceTotal);

  const duplicateExposureTotal = roundMoney(
    duplicateLrGroups.reduce((s, g) => {
      // Extra exposure beyond single billing
      const avg = g.combinedAmount / g.invoiceNumbers.length;
      return s + (g.combinedAmount - avg);
    }, 0)
  );

  const prevTotal = params.previousPeriodTotal ?? null;
  const percentChange =
    prevTotal != null && prevTotal > 0
      ? roundMoney(((currentPeriodTotal - prevTotal) / prevTotal) * 100)
      : null;

  const drivers: string[] = [];
  if (percentChange != null) {
    drivers.push(
      `Total freight spend changed by ${percentChange > 0 ? "+" : ""}${percentChange}% (₹${prevTotal} -> ₹${currentPeriodTotal} across ${params.invoices.length} invoices).`
    );
  }
  if (unapprovedExtrasTotal > 0) {
    drivers.push(
      `Unapproved extra charges (e.g., detention/halting) added ₹${unapprovedExtrasTotal} across ${unapprovedCharges.length} charge item(s).`
    );
  }
  if (rateVarianceTotal > 0) {
    drivers.push(
      `Invoices billed above expected/quoted base freight contributed ₹${rateVarianceTotal}.`
    );
  }
  if (duplicateLrGroups.length > 0) {
    drivers.push(
      `${duplicateLrGroups.length} LR number(s) were billed multiple times, creating ₹${duplicateExposureTotal} in potential duplicate exposure.`
    );
  }
  if (gstMissingCount > 0) {
    drivers.push(
      `${gstMissingCount} of ${params.invoices.length} invoices did not show GST, making raw pre/post-tax comparisons inconsistent unless normalized.`
    );
  }
  if (drivers.length === 0) {
    drivers.push("No discrepancies or unapproved charges detected in the audited invoice set.");
  }

  return {
    totalInvoices: results.length,
    verifiedCount: results.filter((r) => r.suggestedStatus === "VERIFIED").length,
    needsReviewCount: results.filter((r) => r.suggestedStatus === "NEEDS_REVIEW").length,
    discrepancyCount: results.filter((r) => r.suggestedStatus === "DISCREPANCY_FLAGGED").length,
    duplicateLrGroups,
    unapprovedCharges,
    results,
    spendSummary: {
      currentPeriodTotal,
      currentPeriodCount: params.invoices.length,
      previousPeriodTotal: prevTotal,
      previousPeriodCount: params.previousPeriodCount ?? null,
      percentChange,
      unapprovedExtrasTotal,
      rateVarianceTotal,
      duplicateExposureTotal,
      gstIncludedCount,
      gstMissingCount,
      plainEnglishDrivers: drivers,
    },
  };
}
