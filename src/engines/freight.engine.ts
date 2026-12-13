export type PricingType = "PER_KG" | "FLAT";

export interface SplitVehicleLeg {
  vehicleNo?: string;
  weightKg: number;
  pricingType: PricingType;
  ratePerKg?: number | null;
  flatAmount?: number | null;
  minChargeableWeightKg?: number | null;
  minFlatCharge?: number | null;
}

export interface ExtraChargeItem {
  label: string;
  amount?: number | null;
  included: boolean;
}

export interface FreightQuoteInput {
  quoteId: string;
  transporterId: string;
  transporterName: string;
  pricingType: PricingType;
  ratePerKg?: number | null;
  flatAmount?: number | null;
  minChargeableWeightKg?: number | null;
  minFlatCharge?: number | null;
  doorDeliveryIncluded: boolean;
  doorDeliveryCharge?: number | null;
  loadingIncluded: boolean;
  loadingCharge?: number | null;
  unloadingIncluded?: boolean;
  unloadingCharge?: number | null;
  otherExtras?: ExtraChargeItem[];
  gstIncluded: boolean;
  gstRatePercent?: number | null;
  departureDate?: Date | string | null;
  transitMinDays?: number | null;
  transitMaxDays?: number | null;
  validUntil?: Date | string | null;
  quoteVersion?: number;
  previousRatePerKg?: number | null;
  previousFlatAmount?: number | null;
  splits?: SplitVehicleLeg[];
}

export interface ConsignmentDimensions {
  actualWeightKg: number;
  volumetricWeightKg?: number | null;
  requiredByDate?: Date | string | null;
  requiredByStrictBefore?: boolean;
}

export type DeadlineStatus =
  | "ON_TIME"
  | "AT_RISK"
  | "LIKELY_LATE"
  | "DATE_MISSING";

export interface DeadlineEvaluation {
  status: DeadlineStatus;
  earliestArrival: string | null;
  latestArrival: string | null;
  requiredBy: string | null;
  explanation: string;
}

export interface FreightCalculationResult {
  quoteId: string;
  transporterId: string;
  transporterName: string;
  actualWeightKg: number;
  volumetricWeightKg: number;
  chargeableWeightKg: number;
  weightBasis: "ACTUAL" | "VOLUMETRIC" | "MINIMUM_WEIGHT" | "SPLIT_VEHICLES";
  baseFreight: number;
  knownExtrasTotal: number;
  missingExtras: string[];
  preGstKnownTotal: number;
  gstAmount: number;
  gstRateApplied: number | null;
  postGstKnownTotal: number;
  isComplete: boolean;
  isExpired: boolean;
  rateChangedFromPrevious: boolean;
  rateChangeNote: string | null;
  deadlineEvaluation: DeadlineEvaluation;
  warnings: string[];
  breakdownLines: string[];
}

export interface QuoteComparisonResult {
  consignmentWeightKg: number;
  volumetricWeightKg: number;
  quotesCount: number;
  completeQuotes: FreightCalculationResult[];
  incompleteQuotes: FreightCalculationResult[];
  expiredQuotes: FreightCalculationResult[];
  cheapestCompleteQuoteId: string | null;
  cheapestKnownQuoteId: string | null;
  recommendations: string[];
  missingDataNotice: string | null;
}

function roundCurrency(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function toValidDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function addDaysUtc(base: Date, days: number): Date {
  const result = new Date(base.getTime());
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
}

export function evaluateDeadlineFeasibility(params: {
  departureDate?: Date | string | null;
  transitMinDays?: number | null;
  transitMaxDays?: number | null;
  requiredByDate?: Date | string | null;
  strictBefore?: boolean;
}): DeadlineEvaluation {
  const required = toValidDate(params.requiredByDate);
  const departure = toValidDate(params.departureDate);
  const minDays = params.transitMinDays ?? null;
  const maxDays = params.transitMaxDays ?? minDays;

  if (!required || !departure || minDays === null || maxDays === null) {
    const missing: string[] = [];
    if (!required) missing.push("required delivery date");
    if (!departure) missing.push("departure date");
    if (minDays === null) missing.push("transit days");
    return {
      status: "DATE_MISSING",
      earliestArrival: null,
      latestArrival: null,
      requiredBy: required ? required.toISOString().slice(0, 10) : null,
      explanation: `Cannot calculate a definite delivery deadline because ${missing.join(", ")} is missing.`,
    };
  }

  const earliest = startOfUtcDay(addDaysUtc(departure, minDays));
  const latest = startOfUtcDay(addDaysUtc(departure, Math.max(minDays, maxDays)));
  const reqDay = startOfUtcDay(required);
  const strictBefore = params.strictBefore ?? false;

  const latestPasses = strictBefore
    ? latest.getTime() < reqDay.getTime()
    : latest.getTime() <= reqDay.getTime();
  const earliestPasses = strictBefore
    ? earliest.getTime() < reqDay.getTime()
    : earliest.getTime() <= reqDay.getTime();

  const earliestStr = earliest.toISOString().slice(0, 10);
  const latestStr = latest.toISOString().slice(0, 10);
  const reqStr = reqDay.toISOString().slice(0, 10);

  if (latestPasses) {
    return {
      status: "ON_TIME",
      earliestArrival: earliestStr,
      latestArrival: latestStr,
      requiredBy: reqStr,
      explanation: `Expected arrival ${earliestStr} to ${latestStr} meets target ${strictBefore ? "before " : "by "}${reqStr}.`,
    };
  }

  if (earliestPasses) {
    return {
      status: "AT_RISK",
      earliestArrival: earliestStr,
      latestArrival: latestStr,
      requiredBy: reqStr,
      explanation: `Uncertain deadline: earliest arrival is ${earliestStr}, but latest arrival (${latestStr}) misses ${strictBefore ? "before " : "by "}${reqStr}.`,
    };
  }

  return {
    status: "LIKELY_LATE",
    earliestArrival: earliestStr,
    latestArrival: latestStr,
    requiredBy: reqStr,
    explanation: `High delay risk: arrival window ${earliestStr} to ${latestStr} does NOT reach ${strictBefore ? "before " : "by "}${reqStr}.`,
  };
}

export function calculateFreightQuote(
  consignment: ConsignmentDimensions,
  quote: FreightQuoteInput,
  now: Date = new Date()
): FreightCalculationResult {
  if (consignment.actualWeightKg <= 0) {
    throw new Error("Actual weight must be greater than 0 kg.");
  }

  const warnings: string[] = [];
  const breakdownLines: string[] = [];
  const actualWeightKg = consignment.actualWeightKg;
  const volumetricWeightKg = Math.max(0, consignment.volumetricWeightKg ?? 0);

  let chargeableWeightKg = Math.max(actualWeightKg, volumetricWeightKg);
  let weightBasis: FreightCalculationResult["weightBasis"] =
    volumetricWeightKg > actualWeightKg ? "VOLUMETRIC" : "ACTUAL";

  let baseFreight = 0;

  if (quote.splits && quote.splits.length > 0) {
    weightBasis = "SPLIT_VEHICLES";
    const splitTotalWeight = quote.splits.reduce((s, leg) => s + leg.weightKg, 0);
    if (splitTotalWeight + 0.001 < actualWeightKg) {
      warnings.push(
        `Split vehicle allocations total ${splitTotalWeight} kg, which is less than consignment weight ${actualWeightKg} kg.`
      );
    }
    let splitChargeableSum = 0;
    quote.splits.forEach((leg, idx) => {
      if (!Number.isFinite(leg.weightKg) || leg.weightKg <= 0) {
        throw new Error(`Split leg ${idx + 1} weightKg must be greater than 0.`);
      }
      const legMin = leg.minChargeableWeightKg ?? 0;
      const legChargeWeight = Math.max(leg.weightKg, legMin);
      splitChargeableSum += legChargeWeight;
      let legCost = 0;
      if (leg.pricingType === "PER_KG") {
        if (leg.ratePerKg == null || leg.ratePerKg < 0) {
          throw new Error(`Split leg ${idx + 1} missing ratePerKg.`);
        }
        legCost = Math.max(legChargeWeight * leg.ratePerKg, leg.minFlatCharge ?? 0);
      } else {
        if (leg.flatAmount == null || leg.flatAmount < 0) {
          throw new Error(`Split leg ${idx + 1} missing flatAmount.`);
        }
        legCost = Math.max(leg.flatAmount, leg.minFlatCharge ?? 0);
      }
      baseFreight += legCost;
      breakdownLines.push(
        `Vehicle ${leg.vehicleNo ?? `#${idx + 1}`} (${leg.weightKg} kg, billed ${legChargeWeight} kg): ₹${roundCurrency(legCost)}`
      );
    });
    chargeableWeightKg = splitChargeableSum;
  } else if (quote.pricingType === "PER_KG") {
    if (quote.ratePerKg == null || quote.ratePerKg < 0) {
      throw new Error(`PER_KG quote ${quote.quoteId} is missing ratePerKg.`);
    }
    const minWeight = Math.max(0, quote.minChargeableWeightKg ?? 0);
    if (minWeight > chargeableWeightKg) {
      chargeableWeightKg = minWeight;
      weightBasis = "MINIMUM_WEIGHT";
      warnings.push(
        `Minimum chargeable weight of ${minWeight} kg applies (actual ${actualWeightKg} kg).`
      );
    }
    const rawWeightCost = chargeableWeightKg * quote.ratePerKg;
    const minFlat = Math.max(0, quote.minFlatCharge ?? 0);
    baseFreight = Math.max(rawWeightCost, minFlat);
    if (minFlat > rawWeightCost) {
      warnings.push(
        `Minimum flat charge ₹${minFlat} overrides weight charge ₹${roundCurrency(rawWeightCost)}.`
      );
    }
    breakdownLines.push(
      `Base freight: ${chargeableWeightKg} kg × ₹${quote.ratePerKg}/kg = ₹${roundCurrency(rawWeightCost)}${
        minFlat > rawWeightCost ? ` (minimum charge ₹${minFlat} applied)` : ""
      }`
    );
  } else {
    if (quote.flatAmount == null || quote.flatAmount < 0) {
      throw new Error(`FLAT quote ${quote.quoteId} is missing flatAmount.`);
    }
    const minFlat = Math.max(0, quote.minFlatCharge ?? 0);
    baseFreight = Math.max(quote.flatAmount, minFlat);
    breakdownLines.push(`Flat freight quote: ₹${roundCurrency(baseFreight)}`);
  }

  baseFreight = roundCurrency(baseFreight);

  const missingExtras: string[] = [];
  let knownExtrasTotal = 0;

  if (!quote.doorDeliveryIncluded) {
    if (quote.doorDeliveryCharge != null) {
      if (quote.doorDeliveryCharge < 0) {
        throw new Error("Door delivery charge cannot be negative.");
      }
      knownExtrasTotal += quote.doorDeliveryCharge;
      breakdownLines.push(
        `Door delivery extra: ₹${roundCurrency(quote.doorDeliveryCharge)}`
      );
    } else {
      missingExtras.push("door_delivery");
      warnings.push("Door delivery is extra and amount is missing/unquoted.");
      breakdownLines.push("Door delivery extra: AMOUNT MISSING");
    }
  }

  if (!quote.loadingIncluded) {
    if (quote.loadingCharge != null) {
      if (quote.loadingCharge < 0) {
        throw new Error("Loading charge cannot be negative.");
      }
      knownExtrasTotal += quote.loadingCharge;
      breakdownLines.push(`Loading charge: ₹${roundCurrency(quote.loadingCharge)}`);
    } else {
      missingExtras.push("loading");
      warnings.push("Loading charge is excluded and amount is not specified.");
      breakdownLines.push("Loading charge: AMOUNT MISSING");
    }
  }

  if (quote.unloadingIncluded === false) {
    if (quote.unloadingCharge != null) {
      if (quote.unloadingCharge < 0) {
        throw new Error("Unloading charge cannot be negative.");
      }
      knownExtrasTotal += quote.unloadingCharge;
      breakdownLines.push(
        `Unloading charge: ₹${roundCurrency(quote.unloadingCharge)}`
      );
    } else {
      missingExtras.push("unloading");
      warnings.push("Unloading charge is excluded and amount is not specified.");
    }
  }

  for (const extra of quote.otherExtras ?? []) {
    if (!extra.included) {
      if (extra.amount != null) {
        if (extra.amount < 0) {
          throw new Error(`${extra.label} charge cannot be negative.`);
        }
        knownExtrasTotal += extra.amount;
        breakdownLines.push(`${extra.label}: ₹${roundCurrency(extra.amount)}`);
      } else {
        missingExtras.push(extra.label.toLowerCase().replace(/\s+/g, "_"));
        warnings.push(`${extra.label} is extra and amount is missing.`);
      }
    }
  }

  knownExtrasTotal = roundCurrency(knownExtrasTotal);
  const preGstKnownTotal = roundCurrency(baseFreight + knownExtrasTotal);

  let gstAmount = 0;
  let gstRateApplied: number | null = quote.gstRatePercent ?? null;
  if (!quote.gstIncluded) {
    if (quote.gstRatePercent != null) {
      if (quote.gstRatePercent < 0) {
        throw new Error("GST rate percent cannot be negative.");
      }
      gstAmount = roundCurrency((preGstKnownTotal * quote.gstRatePercent) / 100);
      breakdownLines.push(
        `GST (${quote.gstRatePercent}% extra): ₹${gstAmount}`
      );
    } else {
      warnings.push("GST is excluded from quote and GST rate % was not specified.");
    }
  } else {
    breakdownLines.push("GST: Included in quote");
  }

  const postGstKnownTotal = roundCurrency(preGstKnownTotal + gstAmount);

  const validUntilDate = toValidDate(quote.validUntil);
  const isExpired = validUntilDate ? validUntilDate.getTime() < now.getTime() : false;
  if (isExpired) {
    warnings.push(
      `Quotation expired on ${validUntilDate!.toISOString().slice(0, 10)}.`
    );
  }

  let rateChangedFromPrevious = false;
  let rateChangeNote: string | null = null;
  if (
    quote.pricingType === "PER_KG" &&
    quote.previousRatePerKg != null &&
    quote.ratePerKg != null &&
    quote.previousRatePerKg !== quote.ratePerKg
  ) {
    rateChangedFromPrevious = true;
    const diff = roundCurrency(quote.ratePerKg - quote.previousRatePerKg);
    rateChangeNote = `Per-kg rate changed from ₹${quote.previousRatePerKg} to ₹${quote.ratePerKg} (${diff > 0 ? "+" : ""}₹${diff}/kg).`;
    warnings.push(rateChangeNote);
  } else if (
    quote.pricingType === "FLAT" &&
    quote.previousFlatAmount != null &&
    quote.flatAmount != null &&
    quote.previousFlatAmount !== quote.flatAmount
  ) {
    rateChangedFromPrevious = true;
    const diff = roundCurrency(quote.flatAmount - quote.previousFlatAmount);
    rateChangeNote = `Flat rate changed from ₹${quote.previousFlatAmount} to ₹${quote.flatAmount} (${diff > 0 ? "+" : ""}₹${diff}).`;
    warnings.push(rateChangeNote);
  }

  const deadlineEvaluation = evaluateDeadlineFeasibility({
    departureDate: quote.departureDate,
    transitMinDays: quote.transitMinDays,
    transitMaxDays: quote.transitMaxDays,
    requiredByDate: consignment.requiredByDate,
    strictBefore: consignment.requiredByStrictBefore,
  });

  if (
    deadlineEvaluation.status === "AT_RISK" ||
    deadlineEvaluation.status === "LIKELY_LATE"
  ) {
    warnings.push(deadlineEvaluation.explanation);
  }

  return {
    quoteId: quote.quoteId,
    transporterId: quote.transporterId,
    transporterName: quote.transporterName,
    actualWeightKg,
    volumetricWeightKg,
    chargeableWeightKg,
    weightBasis,
    baseFreight,
    knownExtrasTotal,
    missingExtras,
    preGstKnownTotal,
    gstAmount,
    gstRateApplied,
    postGstKnownTotal,
    isComplete: missingExtras.length === 0 && !isExpired,
    isExpired,
    rateChangedFromPrevious,
    rateChangeNote,
    deadlineEvaluation,
    warnings,
    breakdownLines,
  };
}

export function compareFreightQuotations(
  consignment: ConsignmentDimensions,
  quotes: FreightQuoteInput[],
  now: Date = new Date()
): QuoteComparisonResult {
  if (quotes.length === 0) {
    const smallLoadNote =
      consignment.actualWeightKg <= 50
        ? `For a ${consignment.actualWeightKg} kg shipment, part-load transporters often enforce minimum weight or flat charges—request both a parcel/courier rate and a part-load quote before deciding.`
        : "No quotations are recorded yet. Request quotations from available transporters before booking.";
    return {
      consignmentWeightKg: consignment.actualWeightKg,
      volumetricWeightKg: consignment.volumetricWeightKg ?? 0,
      quotesCount: 0,
      completeQuotes: [],
      incompleteQuotes: [],
      expiredQuotes: [],
      cheapestCompleteQuoteId: null,
      cheapestKnownQuoteId: null,
      recommendations: [smallLoadNote],
      missingDataNotice:
        "No transporter quotations exist for this shipment yet. Comparison cannot be completed.",
    };
  }

  const calculated = quotes.map((q) => calculateFreightQuote(consignment, q, now));

  const expiredQuotes = calculated.filter((q) => q.isExpired);
  const active = calculated.filter((q) => !q.isExpired);
  const completeQuotes = active
    .filter((q) => q.missingExtras.length === 0)
    .sort((a, b) => a.postGstKnownTotal - b.postGstKnownTotal);
  const incompleteQuotes = active
    .filter((q) => q.missingExtras.length > 0)
    .sort((a, b) => a.postGstKnownTotal - b.postGstKnownTotal);

  const cheapestComplete = completeQuotes[0] ?? null;
  const allActiveSorted = [...active].sort(
    (a, b) => a.postGstKnownTotal - b.postGstKnownTotal
  );
  const cheapestKnown = allActiveSorted[0] ?? null;

  const recommendations: string[] = [];

  if (cheapestComplete) {
    recommendations.push(
      `Cheapest complete quote: ${cheapestComplete.transporterName} at ₹${cheapestComplete.postGstKnownTotal} (all quoted charges accounted for).`
    );
  }

  for (const inc of incompleteQuotes) {
    if (cheapestComplete && inc.postGstKnownTotal < cheapestComplete.postGstKnownTotal) {
      const breakeven = roundCurrency(
        cheapestComplete.postGstKnownTotal - inc.postGstKnownTotal
      );
      recommendations.push(
        `${inc.transporterName} shows ₹${inc.postGstKnownTotal} but is missing [${inc.missingExtras.join(", ")}]. It is only cheaper than ${cheapestComplete.transporterName} (₹${cheapestComplete.postGstKnownTotal}) if those missing extras cost strictly less than ₹${breakeven}.`
      );
    } else {
      recommendations.push(
        `${inc.transporterName} (₹${inc.postGstKnownTotal} base) is incomplete—missing [${inc.missingExtras.join(", ")}]. Confirm missing extras before comparing.`
      );
    }
  }

  for (const exp of expiredQuotes) {
    recommendations.push(
      `${exp.transporterName}'s quotation is expired and should be re-confirmed before booking.`
    );
  }

  const missingDataNotice =
    incompleteQuotes.length > 0
      ? `Incomplete comparison: ${incompleteQuotes.map((q) => q.transporterName).join(", ")} have unquoted extra charges.`
      : completeQuotes.length === 0
        ? "No active, complete quotations are available."
        : null;

  return {
    consignmentWeightKg: consignment.actualWeightKg,
    volumetricWeightKg: consignment.volumetricWeightKg ?? 0,
    quotesCount: quotes.length,
    completeQuotes,
    incompleteQuotes,
    expiredQuotes,
    cheapestCompleteQuoteId: cheapestComplete?.quoteId ?? null,
    cheapestKnownQuoteId: cheapestKnown?.quoteId ?? null,
    recommendations,
    missingDataNotice,
  };
}
