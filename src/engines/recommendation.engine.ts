import {
  calculateFreightQuote,
  type ConsignmentDimensions,
  type FreightCalculationResult,
  type FreightQuoteInput,
} from "./freight.engine";

export interface TransporterPerformanceRecord {
  transporterId: string;
  transporterName: string;
  coveredCities: string[];
  coveredStates: string[];
  maxVehicleCapacityKg?: number | null;
  totalCompletedShipments: number;
  onTimeDeliveries: number;
  delayedDeliveries: number;
  damagedShipments: number;
  active: boolean;
}

export interface TransporterRecommendationItem {
  transporterId: string;
  transporterName: string;
  quoteId: string;
  eligible: boolean;
  hardConstraintFailures: string[];
  score: number;
  scoreBreakdown: {
    costScore: number;
    reliabilityScore: number;
    safetyScore: number;
    deadlineScore: number;
  };
  freightResult: FreightCalculationResult;
  reasons: string[];
  missingDataWarnings: string[];
}

export interface TransporterRecommendationReport {
  destinationCity: string;
  destinationState: string;
  weightKg: number;
  recommendedTransporterId: string | null;
  recommendedTransporterName: string | null;
  rankedEligible: TransporterRecommendationItem[];
  disqualified: TransporterRecommendationItem[];
  comparisonIncomplete: boolean;
  summary: string;
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase();
}

function roundScore(n: number): number {
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

export function recommendTransporters(params: {
  destinationCity: string;
  destinationState: string;
  consignment: ConsignmentDimensions;
  quotes: FreightQuoteInput[];
  transporters: TransporterPerformanceRecord[];
  strictDeadline?: boolean;
  now?: Date;
}): TransporterRecommendationReport {
  const now = params.now ?? new Date();
  const byId = new Map(params.transporters.map((t) => [t.transporterId, t]));
  const destCityNorm = normalizeText(params.destinationCity);
  const destStateNorm = normalizeText(params.destinationState);

  if (params.quotes.length === 0) {
    return {
      destinationCity: params.destinationCity,
      destinationState: params.destinationState,
      weightKg: params.consignment.actualWeightKg,
      recommendedTransporterId: null,
      recommendedTransporterName: null,
      rankedEligible: [],
      disqualified: [],
      comparisonIncomplete: true,
      summary: `No transporter quotations exist for ${params.destinationCity} (${params.consignment.actualWeightKg} kg). Collect quotes before selecting a transporter.`,
    };
  }

  const evaluated = params.quotes.map((quote) => {
    const perf = byId.get(quote.transporterId);
    const freight = calculateFreightQuote(params.consignment, quote, now);
    const hardFailures: string[] = [];
    const missingWarnings: string[] = [...freight.warnings];
    const reasons: string[] = [];

    if (perf && !perf.active) {
      hardFailures.push("Transporter account is marked inactive.");
    }

    if (freight.isExpired) {
      hardFailures.push("Quotation is expired and must be re-confirmed.");
    }

    if (perf) {
      if (perf.maxVehicleCapacityKg != null) {
        if (perf.maxVehicleCapacityKg < params.consignment.actualWeightKg) {
          hardFailures.push(
            `Vehicle capacity (${perf.maxVehicleCapacityKg} kg) is below shipment weight (${params.consignment.actualWeightKg} kg).`
          );
        } else {
          reasons.push(
            `Capacity fits (${perf.maxVehicleCapacityKg} kg max >= ${params.consignment.actualWeightKg} kg).`
          );
        }
      } else {
        missingWarnings.push("Vehicle capacity limit not recorded.");
      }

      const coversCity = perf.coveredCities.some(
        (c) => normalizeText(c) === destCityNorm
      );
      const coversState = perf.coveredStates.some(
        (s) => normalizeText(s) === destStateNorm
      );

      if (perf.coveredCities.length === 0 && perf.coveredStates.length === 0) {
        missingWarnings.push("Transporter route coverage list is not configured.");
      } else if (!coversCity && !coversState) {
        hardFailures.push(
          `Transporter does not cover ${params.destinationCity}, ${params.destinationState}.`
        );
      } else {
        reasons.push(
          `Covers ${coversCity ? params.destinationCity : params.destinationState}.`
        );
      }
    } else {
      missingWarnings.push("No historical transporter profile found.");
    }

    if (
      params.strictDeadline &&
      freight.deadlineEvaluation.status === "LIKELY_LATE"
    ) {
      hardFailures.push(
        `Cannot meet strict delivery deadline (${freight.deadlineEvaluation.explanation}).`
      );
    }

    return {
      quote,
      perf,
      freight,
      hardFailures,
      missingWarnings,
      reasons,
    };
  });

  const eligibleRaw = evaluated.filter((e) => e.hardFailures.length === 0);
  const minKnownCost =
    eligibleRaw.length > 0
      ? Math.min(...eligibleRaw.map((e) => e.freight.postGstKnownTotal))
      : 0;

  const items: TransporterRecommendationItem[] = evaluated.map((e) => {
    const eligible = e.hardFailures.length === 0;
    let costScore = 0;
    if (e.freight.postGstKnownTotal > 0 && minKnownCost > 0) {
      costScore = (minKnownCost / e.freight.postGstKnownTotal) * 40;
      if (!e.freight.isComplete) {
        // Penalize incomplete quotes so unquoted extras do not misleadingly win 40/40
        costScore = Math.max(0, costScore - 10);
        e.reasons.push(
          `Known cost ₹${e.freight.postGstKnownTotal}, but missing [${e.freight.missingExtras.join(", ")}] introduces uncertainty.`
        );
      } else {
        e.reasons.push(`Complete known cost: ₹${e.freight.postGstKnownTotal}.`);
      }
    }

    let reliabilityScore = 15;
    let safetyScore = 10;
    if (e.perf && e.perf.totalCompletedShipments > 0) {
      const total = e.perf.totalCompletedShipments;
      const onTimeRate = e.perf.onTimeDeliveries / total;
      const damageFreeRate = Math.max(0, 1 - e.perf.damagedShipments / total);
      reliabilityScore = onTimeRate * 30;
      safetyScore = damageFreeRate * 20;
      e.reasons.push(
        `Historical record: ${e.perf.onTimeDeliveries}/${total} on-time, ${e.perf.damagedShipments} damaged.`
      );
    } else {
      e.missingWarnings.push(
        "No historical shipment performance recorded yet; neutral baseline score used."
      );
    }

    let deadlineScore = 5;
    switch (e.freight.deadlineEvaluation.status) {
      case "ON_TIME":
        deadlineScore = 10;
        e.reasons.push(e.freight.deadlineEvaluation.explanation);
        break;
      case "AT_RISK":
        deadlineScore = 2;
        e.reasons.push(e.freight.deadlineEvaluation.explanation);
        break;
      case "LIKELY_LATE":
        deadlineScore = 0;
        e.reasons.push(e.freight.deadlineEvaluation.explanation);
        break;
      case "DATE_MISSING":
        deadlineScore = 5;
        break;
    }

    const totalScore = eligible
      ? roundScore(costScore + reliabilityScore + safetyScore + deadlineScore)
      : 0;

    return {
      transporterId: e.quote.transporterId,
      transporterName: e.quote.transporterName,
      quoteId: e.quote.quoteId,
      eligible,
      hardConstraintFailures: e.hardFailures,
      score: totalScore,
      scoreBreakdown: {
        costScore: roundScore(costScore),
        reliabilityScore: roundScore(reliabilityScore),
        safetyScore: roundScore(safetyScore),
        deadlineScore: roundScore(deadlineScore),
      },
      freightResult: e.freight,
      reasons: e.reasons,
      missingDataWarnings: Array.from(new Set(e.missingWarnings)),
    };
  });

  const rankedEligible = items
    .filter((i) => i.eligible)
    .sort((a, b) => b.score - a.score);
  const disqualified = items.filter((i) => !i.eligible);
  const top = rankedEligible[0] ?? null;

  const comparisonIncomplete = items.some(
    (i) => !i.freightResult.isComplete || i.missingDataWarnings.length > 0
  );

  let summary = "";
  if (!top) {
    summary = `No eligible transporters met all hard constraints for ${params.destinationCity}. Review disqualified quotes and missing fields.`;
  } else {
    summary = `Top ranked: ${top.transporterName} (Score ${top.score}/100, known total ₹${top.freightResult.postGstKnownTotal}${
      top.freightResult.isComplete
        ? ""
        : `, missing ${top.freightResult.missingExtras.join(", ")}`
    }).`;
    if (comparisonIncomplete) {
      summary += " Note: Some quotes or historical records have missing fields.";
    }
  }

  return {
    destinationCity: params.destinationCity,
    destinationState: params.destinationState,
    weightKg: params.consignment.actualWeightKg,
    recommendedTransporterId: top?.transporterId ?? null,
    recommendedTransporterName: top?.transporterName ?? null,
    rankedEligible,
    disqualified,
    comparisonIncomplete,
    summary,
  };
}
