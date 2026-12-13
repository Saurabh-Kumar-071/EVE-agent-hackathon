export type ShipmentStatus =
  | "DRAFT"
  | "QUOTED"
  | "BOOKED"
  | "PICKED_UP"
  | "IN_TRANSIT"
  | "DELAYED"
  | "DELIVERED"
  | "DAMAGED_REPORTED"
  | "CLOSED";

export interface TransitionCheckResult {
  allowed: boolean;
  outOfOrderFlag: boolean;
  reason: string | null;
  effectiveNewStatus: ShipmentStatus;
}

const STATUS_RANK: Record<ShipmentStatus, number> = {
  DRAFT: 0,
  QUOTED: 1,
  BOOKED: 2,
  PICKED_UP: 3,
  IN_TRANSIT: 4,
  DELAYED: 4,
  DELIVERED: 5,
  DAMAGED_REPORTED: 6,
  CLOSED: 7,
};

/**
 * Guards against Category 4 & Category 8 status edge cases:
 * - Delivered shipment cannot silently revert to IN_TRANSIT
 * - Outdated transporter status events are preserved as outOfOrderFlag without overwriting current state
 */
export function validateShipmentTransition(params: {
  currentStatus: ShipmentStatus;
  requestedStatus: ShipmentStatus;
  eventTimestamp: Date;
  latestEventTimestamp?: Date | null;
  isPostDeliveryDamageReport?: boolean;
}): TransitionCheckResult {
  const {
    currentStatus,
    requestedStatus,
    eventTimestamp,
    latestEventTimestamp,
    isPostDeliveryDamageReport,
  } = params;

  if (
    latestEventTimestamp &&
    eventTimestamp.getTime() < latestEventTimestamp.getTime()
  ) {
    return {
      allowed: true,
      outOfOrderFlag: true,
      reason: `Update timestamp (${eventTimestamp.toISOString()}) is older than latest event (${latestEventTimestamp.toISOString()}); logged historically without overwriting current status ${currentStatus}.`,
      effectiveNewStatus: currentStatus,
    };
  }

  if (currentStatus === "DELIVERED" || currentStatus === "CLOSED") {
    if (isPostDeliveryDamageReport && requestedStatus === "DAMAGED_REPORTED") {
      return {
        allowed: true,
        outOfOrderFlag: false,
        reason: null,
        effectiveNewStatus: "DAMAGED_REPORTED",
      };
    }

    if (
      requestedStatus === "PICKED_UP" ||
      requestedStatus === "IN_TRANSIT" ||
      requestedStatus === "DELAYED"
    ) {
      return {
        allowed: false,
        outOfOrderFlag: true,
        reason: `Shipment is already ${currentStatus}; cannot mark it back as ${requestedStatus}. Attach message to timeline for review instead.`,
        effectiveNewStatus: currentStatus,
      };
    }
  }

  if (
    STATUS_RANK[requestedStatus] < STATUS_RANK[currentStatus] &&
    !(currentStatus === "DELAYED" && requestedStatus === "IN_TRANSIT")
  ) {
    return {
      allowed: false,
      outOfOrderFlag: true,
      reason: `Invalid backward status transition from ${currentStatus} to ${requestedStatus}.`,
      effectiveNewStatus: currentStatus,
    };
  }

  return {
    allowed: true,
    outOfOrderFlag: false,
    reason: null,
    effectiveNewStatus: requestedStatus,
  };
}

export interface DamagedLineItem {
  itemName: string;
  quantityDamaged: number;
  unit?: string;
  description: string;
  estimatedLossAmount?: number;
}

export interface ClaimReadinessInput {
  shipmentFound: boolean;
  ambiguousLrMatchesCount: number;
  existingActiveClaimId?: string | null;
  lrNumber?: string | null;
  lrHasDamageRemark: boolean;
  deliveredAt?: Date | string | null;
  reportedAt: Date | string;
  claimWindowDays?: number | null;
  photoCount: number;
  damagedItems: DamagedLineItem[];
  transporterDisputed?: boolean;
  disputeReason?: string | null;
}

export interface ClaimReadinessResult {
  canDraftClaim: boolean;
  canSubmitImmediately: boolean;
  policyStatus: "WITHIN_WINDOW" | "POTENTIALLY_EXPIRED" | "UNKNOWN_POLICY";
  daysSinceDelivery: number | null;
  daysRemaining: number | null;
  missingEvidence: string[];
  riskWarnings: string[];
  blockedReason: string | null;
  totalEstimatedLoss: number;
}

export function assessClaimReadiness(
  input: ClaimReadinessInput
): ClaimReadinessResult {
  if (!input.shipmentFound) {
    return {
      canDraftClaim: false,
      canSubmitImmediately: false,
      policyStatus: "UNKNOWN_POLICY",
      daysSinceDelivery: null,
      daysRemaining: null,
      missingEvidence: [],
      riskWarnings: [],
      blockedReason: "Shipment not found. Ask for the correct LR number or shipment code.",
      totalEstimatedLoss: 0,
    };
  }

  if (input.ambiguousLrMatchesCount > 1) {
    return {
      canDraftClaim: false,
      canSubmitImmediately: false,
      policyStatus: "UNKNOWN_POLICY",
      daysSinceDelivery: null,
      daysRemaining: null,
      missingEvidence: [],
      riskWarnings: [],
      blockedReason: `Ambiguous LR: ${input.ambiguousLrMatchesCount} shipments share LR ${input.lrNumber}. Disambiguate before drafting a claim.`,
      totalEstimatedLoss: 0,
    };
  }

  if (input.existingActiveClaimId) {
    return {
      canDraftClaim: false,
      canSubmitImmediately: false,
      policyStatus: "UNKNOWN_POLICY",
      daysSinceDelivery: null,
      daysRemaining: null,
      missingEvidence: [],
      riskWarnings: [],
      blockedReason: `A claim (${input.existingActiveClaimId}) already exists for this shipment. Duplicate claims are blocked.`,
      totalEstimatedLoss: 0,
    };
  }

  const missingEvidence: string[] = [];
  const riskWarnings: string[] = [];

  if (!input.lrNumber) {
    missingEvidence.push("LR (Lorry Receipt) number");
  }
  if (!input.lrHasDamageRemark) {
    missingEvidence.push("Damage remark on LR copy");
    riskWarnings.push(
      "LR has no 'damaged' remark at delivery; transporter may contest liability. Draft can still be prepared with timestamped dealer photos and notice, subject to Sunita's approval."
    );
  }
  if (input.photoCount <= 0) {
    missingEvidence.push("Damage photographs from dealer");
  }
  if (input.damagedItems.length === 0) {
    missingEvidence.push("Damaged item breakdown (item names and quantities)");
  }

  let policyStatus: ClaimReadinessResult["policyStatus"] = "UNKNOWN_POLICY";
  let daysSinceDelivery: number | null = null;
  let daysRemaining: number | null = null;

  const delDate = input.deliveredAt ? new Date(input.deliveredAt) : null;
  const repDate = new Date(input.reportedAt);

  if (delDate && !Number.isNaN(delDate.getTime()) && !Number.isNaN(repDate.getTime())) {
    const diffMs = repDate.getTime() - delDate.getTime();
    daysSinceDelivery = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
    if (input.claimWindowDays != null && input.claimWindowDays > 0) {
      daysRemaining = input.claimWindowDays - daysSinceDelivery;
      if (daysRemaining >= 0) {
        policyStatus = "WITHIN_WINDOW";
        if (daysRemaining <= 2) {
          riskWarnings.push(
            `Urgent claim deadline: ${daysRemaining} day(s) left in the ${input.claimWindowDays}-day claim window.`
          );
        }
      } else {
        policyStatus = "POTENTIALLY_EXPIRED";
        riskWarnings.push(
          `Claim window potentially expired (${daysSinceDelivery} days since delivery vs ${input.claimWindowDays}-day policy). Escalate to Sunita to verify applicable policy or exception.`
        );
      }
    } else {
      riskWarnings.push("Transporter claim window days not recorded; verify contract terms.");
    }
  } else {
    riskWarnings.push(
      "Delivery date is missing, so exact claim deadline window cannot be calculated."
    );
  }

  if (input.transporterDisputed) {
    riskWarnings.push(
      `Transporter disputed claim${input.disputeReason ? `: ${input.disputeReason}` : ""}. Preserve both sides' evidence for human review.`
    );
  }

  const totalEstimatedLoss = input.damagedItems.reduce(
    (s, item) => s + (item.estimatedLossAmount ?? 0),
    0
  );

  // Can draft as long as shipment exists and at least damaged items or photos exist,
  // but requires Sunita approval and flags missing evidence honestly.
  const canSubmitImmediately =
    missingEvidence.length === 0 && policyStatus !== "POTENTIALLY_EXPIRED";

  return {
    canDraftClaim: true,
    canSubmitImmediately,
    policyStatus,
    daysSinceDelivery,
    daysRemaining,
    missingEvidence,
    riskWarnings,
    blockedReason: null,
    totalEstimatedLoss,
  };
}
