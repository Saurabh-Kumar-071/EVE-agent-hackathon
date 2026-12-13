import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { z } from "zod";
import { authenticateRequestHeaders } from "@/auth/session";
import { connectToDatabase } from "@/db/connection";
import { ClaimModel, DamageReportModel } from "@/db/models";
import { buildShipmentScopeFilter } from "@/auth/rbac";
import {
  decideClaimApproval,
  executeOutboundDispatch,
  prepareDamageClaimDraft,
  recordTransporterClaimDispute,
  reportShipmentDamage,
} from "@/services/claim-and-approval.service";
import { checkRateLimit, handleApiError, parseJsonBody } from "@/lib/http";
import { toObjectId } from "@/lib/errors";

const postClaimSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("REPORT_DAMAGE"),
    shipmentId: z.string().optional(),
    shipmentCode: z.string().optional(),
    lrNumber: z.string().optional(),
    damagedItems: z
      .array(
        z.object({
          itemName: z.string().min(1),
          quantityDamaged: z.number().int().positive(),
          unit: z.string().optional(),
          description: z.string().min(1),
          estimatedLossAmount: z.number().nonnegative().optional(),
        })
      )
      .min(1),
    photoDocumentIds: z.array(z.string()).optional(),
    notes: z.string().optional(),
  }),
  z.object({
    action: z.literal("PREPARE_DRAFT"),
    shipmentId: z.string().optional(),
    shipmentCode: z.string().optional(),
    lrNumber: z.string().optional(),
    destinationCity: z.string().optional(),
    claimedAmountOverride: z.number().nonnegative().optional(),
  }),
  z.object({
    action: z.literal("DISPUTE_CLAIM"),
    claimId: z.string().min(1),
    reason: z.string().min(3),
    evidenceDocIds: z.array(z.string()).optional(),
  }),
]);

const patchClaimSchema = z.object({
  claimId: z.string().min(1),
  expectedVersion: z.number().int().positive().optional(),
  decision: z.enum(["APPROVE", "REJECT"]),
  editedAmount: z.number().nonnegative().optional(),
  rejectionReason: z.string().optional(),
  operationId: z.string().optional(),
  dispatchNow: z.boolean().optional(),
});

export async function GET(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    await connectToDatabase();
    const companyObjId = new mongoose.Types.ObjectId(auth.companyId);

    if (auth.role === "DEALER") {
      const shipmentScope = buildShipmentScopeFilter(auth);
      const reports = await DamageReportModel.find({
        companyId: companyObjId,
        reportedByUserId: new mongoose.Types.ObjectId(auth.userId),
      }).lean();
      return NextResponse.json({
        ok: true,
        claims: [],
        damageReports: reports,
        scopeNote: `Dealer view scoped to ${String(shipmentScope.dealerId)}`,
      });
    }

    const claimFilter: Record<string, unknown> = { companyId: companyObjId };
    if (auth.role === "TRANSPORTER") {
      const transporterScope = buildShipmentScopeFilter(auth);
      claimFilter.transporterId = transporterScope.assignedTransporterId;
    }

    const [claims, damageReports] = await Promise.all([
      ClaimModel.find(claimFilter).sort({ createdAt: -1 }).lean(),
      auth.role === "TRANSPORTER"
        ? Promise.resolve([])
        : DamageReportModel.find({ companyId: companyObjId })
            .sort({ createdAt: -1 })
            .lean(),
    ]);

    return NextResponse.json({ ok: true, claims, damageReports });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const body = await parseJsonBody(request, postClaimSchema);

    if (body.action === "REPORT_DAMAGE") {
      const res = await reportShipmentDamage(auth, body);
      if ("status" in res && res.status === "NOT_FOUND") {
        return NextResponse.json({ ok: false, error: res.message }, { status: 404 });
      }
      if ("status" in res && res.status === "AMBIGUOUS") {
        return NextResponse.json({ ok: false, ...res }, { status: 409 });
      }
      return NextResponse.json({ ok: true, ...res }, { status: 201 });
    }
    if (body.action === "DISPUTE_CLAIM") {
      toObjectId(body.claimId, "claimId");
      const claim = await recordTransporterClaimDispute(auth, body);
      return NextResponse.json({ ok: true, claim });
    }
    const draft = await prepareDamageClaimDraft(auth, body);
    if ("status" in draft && draft.status === "NOT_FOUND") {
      return NextResponse.json({ ok: false, error: draft.message }, { status: 404 });
    }
    if ("status" in draft && draft.status === "AMBIGUOUS") {
      return NextResponse.json({ ok: false, ...draft }, { status: 409 });
    }
    return NextResponse.json({ ok: true, ...draft }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PATCH(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const body = await parseJsonBody(request, patchClaimSchema);
    toObjectId(body.claimId, "claimId");
    const decided = await decideClaimApproval(auth, body);

    if (
      body.dispatchNow &&
      decided.status === "APPROVED" &&
      decided.outboundAction
    ) {
      const dispatched = await executeOutboundDispatch(
        auth,
        decided.outboundAction.operationId
      );
      return NextResponse.json({ ok: true, ...decided, dispatched });
    }

    return NextResponse.json({ ok: true, ...decided });
  } catch (err) {
    return handleApiError(err);
  }
}
