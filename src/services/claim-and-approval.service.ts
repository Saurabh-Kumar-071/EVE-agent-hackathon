import mongoose from "mongoose";
import { getEnv } from "@/config/env";
import { connectToDatabase } from "@/db/connection";
import {
  ClaimModel,
  CompanyModel,
  DamageReportModel,
  OutboundActionModel,
  ShipmentModel,
  TransporterModel,
} from "@/db/models";
import { recordAuditLog, updateWithOptimisticLock } from "@/db/optimistic";
import {
  assertCanApproveAction,
  assertSameCompany,
  requireRole,
} from "@/auth/rbac";
import { AuthorizationError, type AuthContext } from "@/auth/types";
import {
  assessClaimReadiness,
  type DamagedLineItem,
} from "@/engines/claim.engine";
import {
  parseOptionalDate,
  ResourceNotFoundError,
  toObjectId,
  ValidationError,
} from "@/lib/errors";
import { resolveAuthorizedShipment } from "./shipment.service";

export class ApprovalExpiredError extends Error {
  readonly statusCode = 410;
  constructor(message: string) {
    super(message);
    this.name = "ApprovalExpiredError";
  }
}

export async function reportShipmentDamage(
  auth: AuthContext,
  input: {
    shipmentId?: string;
    shipmentCode?: string;
    lrNumber?: string;
    destinationCity?: string;
    damagedItems: DamagedLineItem[];
    photoDocumentIds?: string[];
    notes?: string;
    reportedAt?: string | Date;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER", "DEALER"]);
  const resolved = await resolveAuthorizedShipment(auth, {
    shipmentId: input.shipmentId,
    shipmentCode: input.shipmentCode,
    lrNumber: input.lrNumber,
    destinationCity: input.destinationCity,
  });
  if (resolved.status !== "FOUND") return resolved;

  const shipment = resolved.shipment;
  if (!input.damagedItems || input.damagedItems.length === 0) {
    throw new ValidationError("At least one damaged item must be specified.");
  }

  const reportedDate = parseOptionalDate(input.reportedAt, "reportedAt") ?? new Date();
  const photoObjectIds = (input.photoDocumentIds ?? []).map((id) =>
    toObjectId(id, "photoDocumentId")
  );

  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);
  const report = await DamageReportModel.create({
    companyId: companyObjId,
    shipmentId: shipment._id,
    reportedByUserId: new mongoose.Types.ObjectId(auth.userId),
    reportedByRole: auth.role,
    reportedAt: reportedDate,
    damagedItems: input.damagedItems,
    photoDocumentIds: photoObjectIds,
    notes: input.notes?.trim() ?? "",
  });

  // Note: handles Category 8 #6 (dealer reports damage after shipment already DELIVERED)
  if (shipment.status !== "DAMAGED_REPORTED") {
    await updateWithOptimisticLock(
      ShipmentModel,
      { _id: shipment._id, companyId: companyObjId },
      shipment.version,
      { $set: { status: "DAMAGED_REPORTED" } }
    );
  }

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "REPORT_DAMAGE",
    resourceType: "DamageReport",
    resourceId: String(report._id),
    afterSnapshot: {
      shipmentCode: shipment.shipmentCode,
      itemsCount: input.damagedItems.length,
      photosCount: input.photoDocumentIds?.length ?? 0,
    },
  });

  return { status: "RECORDED" as const, report, shipmentCode: shipment.shipmentCode };
}

export async function prepareDamageClaimDraft(
  auth: AuthContext,
  input: {
    shipmentId?: string;
    shipmentCode?: string;
    lrNumber?: string;
    destinationCity?: string;
    claimedAmountOverride?: number;
    now?: Date;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER", "COMPANY_OWNER"]);
  const resolved = await resolveAuthorizedShipment(auth, input);
  if (resolved.status !== "FOUND") return resolved;

  const shipment = resolved.shipment;
  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);
  const [company, transporter, damageReports, existingClaim, lrMatchCount] =
    await Promise.all([
      CompanyModel.findById(companyObjId),
      shipment.assignedTransporterId
        ? TransporterModel.findById(shipment.assignedTransporterId)
        : Promise.resolve(null),
      DamageReportModel.find({ companyId: companyObjId, shipmentId: shipment._id }).sort({
        reportedAt: -1,
      }),
      ClaimModel.findOne({
        companyId: companyObjId,
        shipmentId: shipment._id,
        approvalStatus: {
          $in: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "SUBMITTED", "DISPUTED"],
        },
      }),
      shipment.lrNumber
        ? ShipmentModel.countDocuments({
            companyId: companyObjId,
            lrNumber: shipment.lrNumber,
          })
        : Promise.resolve(1),
    ]);

  const latestReport = damageReports[0];
  const allDamagedItems = damageReports.flatMap((r) => r.damagedItems);
  const totalPhotos = damageReports.reduce(
    (s, r) => s + (r.photoDocumentIds?.length ?? 0),
    0
  );

  const checkNow = input.now ?? new Date();
  const readiness = assessClaimReadiness({
    shipmentFound: true,
    ambiguousLrMatchesCount: Math.max(1, lrMatchCount),
    existingActiveClaimId: existingClaim ? String(existingClaim._id) : null,
    lrNumber: shipment.lrNumber,
    lrHasDamageRemark: shipment.lrHasDamageRemark,
    deliveredAt: shipment.actualDeliveryDate,
    reportedAt: latestReport?.reportedAt ?? checkNow,
    claimWindowDays:
      transporter?.claimWindowDays ?? company?.defaultClaimWindowDays ?? null,
    photoCount: totalPhotos,
    damagedItems: allDamagedItems,
    transporterDisputed: Boolean(latestReport?.transporterDispute),
    disputeReason: latestReport?.transporterDispute?.reason ?? null,
  });

  if (!readiness.canDraftClaim) {
    return {
      status: "BLOCKED" as const,
      readiness,
      existingClaim,
    };
  }

  const draftAmount =
    input.claimedAmountOverride ?? Math.max(0, readiness.totalEstimatedLoss);
  const expiryHours = getEnv().APPROVAL_EXPIRY_HOURS;
  const approvalExpiresAt = new Date(
    checkNow.getTime() + expiryHours * 60 * 60 * 1000
  );

  const itemSummary =
    allDamagedItems
      .map((i) => `- ${i.itemName} (qty ${i.quantityDamaged}): ${i.description}`)
      .join("\n") || "- Damaged goods reported (awaiting itemized counts)";

  const draftLetter = [
    `Subject: Damage Claim Notice — Consignment ${shipment.shipmentCode}${shipment.lrNumber ? ` (LR ${shipment.lrNumber})` : ""}`,
    ``,
    `To: ${transporter?.name ?? "Assigned Transporter"}`,
    `Route: ${shipment.originCity} -> ${shipment.destinationCity}, ${shipment.destinationState}`,
    `Consignment: ${shipment.cargoDescription} (${shipment.actualWeightKg} kg)`,
    ``,
    `Reported Damages:`,
    itemSummary,
    ``,
    `Attached Evidence: ${totalPhotos} photograph(s).`,
    !shipment.lrHasDamageRemark
      ? `Note: Damage was discovered on inspection after unloading; LR copy did not carry a remark at delivery. Supporting timestamped photographs are attached.`
      : `LR Damage Remark: Recorded.`,
    `Claimed Amount: ₹${draftAmount}`,
    `Policy Status: ${readiness.policyStatus}`,
    ``,
    `[PENDING DISPATCH MANAGER APPROVAL BEFORE SUBMISSION]`,
  ].join("\n");

  const claim = await ClaimModel.create({
    companyId: companyObjId,
    shipmentId: shipment._id,
    damageReportId: latestReport?._id ?? null,
    transporterId: transporter?._id ?? null,
    lrNumber: shipment.lrNumber ?? null,
    originalDraftAmount: draftAmount,
    missingEvidence: readiness.missingEvidence,
    riskWarnings: readiness.riskWarnings,
    policyStatus: readiness.policyStatus,
    approvalStatus: "PENDING_APPROVAL",
    approvalExpiresAt,
    draftLetter,
  });

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "PREPARE_CLAIM_DRAFT",
    resourceType: "Claim",
    resourceId: String(claim._id),
    afterSnapshot: {
      shipmentCode: shipment.shipmentCode,
      draftAmount,
      missingEvidence: readiness.missingEvidence,
      policyStatus: readiness.policyStatus,
    },
  });

  return {
    status: "DRAFT_READY" as const,
    claim,
    readiness,
  };
}

export async function decideClaimApproval(
  auth: AuthContext,
  input: {
    claimId: string;
    expectedVersion?: number;
    decision: "APPROVE" | "REJECT";
    editedAmount?: number;
    rejectionReason?: string;
    operationId?: string;
    now?: Date;
  }
) {
  await connectToDatabase();
  const claim = await ClaimModel.findById(toObjectId(input.claimId, "claimId"));
  if (!claim) throw new ResourceNotFoundError("Claim not found.");

  // Category 8 #5: Wrong person tries to approve
  assertCanApproveAction(auth, claim.companyId, false);

  if (
    claim.approvalStatus === "SUBMITTED" ||
    claim.approvalStatus === "REJECTED" ||
    claim.approvalStatus === "APPROVED"
  ) {
    throw new ValidationError(
      `Claim is already finalized with status '${claim.approvalStatus}'.`
    );
  }

  const now = input.now ?? new Date();
  // Category 8 #4: Approval expired
  if (
    claim.approvalExpiresAt &&
    claim.approvalExpiresAt.getTime() < now.getTime()
  ) {
    claim.approvalStatus = "EXPIRED";
    await claim.save();
    throw new ApprovalExpiredError(
      "This claim approval request has expired. Generate a fresh claim draft to proceed."
    );
  }

  const expectedVersion = input.expectedVersion ?? claim.version;

  if (input.decision === "REJECT") {
    const rejected = await updateWithOptimisticLock(
      ClaimModel,
      { _id: claim._id, companyId: claim.companyId },
      expectedVersion,
      {
        $set: {
          approvalStatus: "REJECTED",
          approvedByUserId: new mongoose.Types.ObjectId(auth.userId),
          rejectionReason: input.rejectionReason?.trim() || "Rejected by Dispatch Manager.",
        },
      }
    );

    await recordAuditLog({
      companyId: auth.companyId,
      actorUserId: auth.userId,
      actorRole: auth.role,
      action: "REJECT_CLAIM",
      resourceType: "Claim",
      resourceId: String(claim._id),
      afterSnapshot: { rejectionReason: rejected.rejectionReason },
    });

    return { status: "REJECTED" as const, claim: rejected };
  }

  if (
    input.editedAmount != null &&
    (!Number.isFinite(input.editedAmount) || input.editedAmount < 0)
  ) {
    throw new ValidationError("editedAmount must be a valid non-negative number.");
  }
  const finalAmount = input.editedAmount ?? claim.originalDraftAmount;
  const opId = input.operationId ?? `claim-send-${String(claim._id)}`;

  // Idempotent outbound check (Category 8 #1)
  const existingAction = await OutboundActionModel.findOne({
    companyId: claim.companyId,
    operationId: opId,
  });
  if (existingAction) {
    return {
      status: "IDEMPOTENT_REPLAY" as const,
      claim,
      outboundAction: existingAction,
    };
  }

  const transporter = claim.transporterId
    ? await TransporterModel.findById(claim.transporterId)
    : null;

  const updatedClaim = await updateWithOptimisticLock(
    ClaimModel,
    { _id: claim._id, companyId: claim.companyId },
    expectedVersion,
    {
      $set: {
        approvalStatus: "APPROVED",
        approvedAmount: finalAmount,
        approvedByUserId: new mongoose.Types.ObjectId(auth.userId),
        submissionOperationId: opId,
      },
    }
  );

  const outboundAction = await OutboundActionModel.create({
    companyId: claim.companyId,
    operationId: opId,
    actionType: "CLAIM_SUBMISSION",
    targetId: String(claim._id),
    recipientContact: transporter?.phone ?? "unrecorded",
    messageBody: `${updatedClaim.draftLetter}\n\nApproved Claim Amount: ₹${finalAmount}`,
    status: "PENDING",
    attempts: 0,
    createdByUserId: new mongoose.Types.ObjectId(auth.userId),
    approvedByUserId: new mongoose.Types.ObjectId(auth.userId),
  });

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "APPROVE_CLAIM",
    resourceType: "Claim",
    resourceId: String(claim._id),
    beforeSnapshot: { originalDraftAmount: claim.originalDraftAmount },
    afterSnapshot: { approvedAmount: finalAmount, operationId: opId },
  });

  return {
    status: "APPROVED" as const,
    claim: updatedClaim,
    outboundAction,
  };
}

/**
 * Simulates / executes idempotent outbound dispatch with timeout ambiguity guard (Category 8 #1 & #8).
 */
export async function executeOutboundDispatch(
  auth: AuthContext,
  operationId: string,
  transportFn?: (body: string) => Promise<"OK" | "TIMEOUT" | "FAIL">
) {
  requireRole(auth, ["DISPATCH_MANAGER"]);
  await connectToDatabase();

  const action = await OutboundActionModel.findOne({ operationId });
  if (!action) throw new ResourceNotFoundError("Outbound action not found.");
  assertSameCompany(auth, action.companyId);

  if (action.status === "SENT" || action.status === "CONFIRMED") {
    return {
      status: "ALREADY_SENT" as const,
      action,
      note: "Previous operation already succeeded; duplicate send skipped.",
    };
  }

  if (action.status === "UNKNOWN_TIMEOUT") {
    return {
      status: "VERIFICATION_REQUIRED" as const,
      action,
      note: "Previous attempt timed out. Verify whether the recipient received it before retrying to prevent duplicate claim submission.",
    };
  }

  action.attempts += 1;
  const result = transportFn ? await transportFn(action.messageBody) : "OK";
  if (result === "OK") {
    action.status = "SENT";
    await action.save();
    if (action.actionType === "CLAIM_SUBMISSION") {
      await ClaimModel.updateOne(
        { _id: new mongoose.Types.ObjectId(action.targetId), companyId: action.companyId },
        { $set: { approvalStatus: "SUBMITTED" } }
      );
    }
    return { status: "SENT" as const, action };
  }

  if (result === "TIMEOUT") {
    action.status = "UNKNOWN_TIMEOUT";
    action.lastError = "Network timeout during external send; delivery state uncertain.";
    await action.save();
    return { status: "UNKNOWN_TIMEOUT" as const, action };
  }

  action.status = "FAILED";
  action.lastError = "External messaging channel rejected or failed delivery.";
  await action.save();
  return { status: "FAILED" as const, action };
}

export async function recordTransporterClaimDispute(
  auth: AuthContext,
  input: { claimId: string; reason: string; evidenceDocIds?: string[] }
) {
  requireRole(auth, ["DISPATCH_MANAGER", "TRANSPORTER"]);
  await connectToDatabase();

  const claim = await ClaimModel.findById(toObjectId(input.claimId, "claimId"));
  if (!claim) throw new ResourceNotFoundError("Claim not found.");
  assertSameCompany(auth, claim.companyId);

  if (
    auth.role === "TRANSPORTER" &&
    (!auth.linkedTransporterId ||
      String(claim.transporterId) !== String(auth.linkedTransporterId))
  ) {
    throw new AuthorizationError("Transporter can only dispute claims assigned to them.");
  }

  const disputeEvidenceIds = (input.evidenceDocIds ?? []).map((id) =>
    toObjectId(id, "evidenceDocId")
  );

  if (claim.damageReportId) {
    await DamageReportModel.updateOne(
      { _id: claim.damageReportId },
      {
        $set: {
          transporterDispute: {
            disputedAt: new Date(),
            reason: input.reason.trim(),
            evidenceDocIds: disputeEvidenceIds,
          },
        },
      }
    );
  }

  claim.approvalStatus = "DISPUTED";
  claim.riskWarnings.push(`Transporter disputed claim: ${input.reason.trim()}`);
  claim.version += 1;
  await claim.save();

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "DISPUTE_CLAIM",
    resourceType: "Claim",
    resourceId: String(claim._id),
    afterSnapshot: { reason: input.reason.trim() },
  });

  return claim;
}
