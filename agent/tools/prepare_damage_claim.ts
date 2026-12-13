import { defineWorkflowTool, type WorkflowStepToolContext } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";

export default defineWorkflowTool({
  description:
    "Prepare a damage claim draft from verified shipment records and dealer photos, flag missing evidence (like missing LR damage remark or claim deadline), and pause for Dispatch Manager approval before authorizing submission.",
  inputSchema: z.object({
    shipmentId: z
      .string()
      .optional()
      .describe("Internal shipment ID if explicitly provided."),
    shipmentCode: z
      .string()
      .optional()
      .describe(
        "Exact shipment code if provided. Omit this field if the user only provided an LR number or city."
      ),
    lrNumber: z
      .string()
      .optional()
      .describe("Lorry Receipt (LR) number if provided."),
    destinationCity: z
      .string()
      .optional()
      .describe("Destination city name if provided."),
    claimedAmountOverride: z.number().nonnegative().optional(),
  }),
  approval: {
    request: always(),
    response: ({ response }) => {
      const role = response.principal.attributes?.role;
      const isAllowed =
        role === "DISPATCH_MANAGER" ||
        response.principal.principalType === "local-dev";
      return isAllowed
        ? { status: "allowed" }
        : {
            status: "rejected",
            reason: "Only an authorized Dispatch Manager can authorize claim workflows.",
          };
    },
  },
  async execute(input, ctx) {
    "use workflow";
    const prep = await prepareDraftStep(input, ctx);
    if (prep.status !== "DRAFT_READY") {
      return prep;
    }

    const answer = await ctx.ask({
      title: `Approve Damage Claim Draft (${prep.claimId})?`,
      prompt: [
        `Claim Draft Prepared (Amount: ₹${prep.draftAmount}, Policy: ${prep.policyStatus})`,
        prep.missingEvidence.length > 0
          ? `Missing evidence warnings: ${prep.missingEvidence.join("; ")}`
          : "All standard evidence present.",
        prep.riskWarnings.length > 0
          ? `Risks: ${prep.riskWarnings.join(" | ")}`
          : "",
        "",
        "Approve and dispatch claim notice to transporter?",
      ]
        .filter(Boolean)
        .join("\n"),
      display: "confirmation",
      options: [
        { id: "approve", label: "Approve & Submit Claim", style: "primary" },
        { id: "reject", label: "Hold / Reject Draft", style: "danger" },
      ],
    });

    if (answer.status !== "answered" || answer.optionId !== "approve") {
      return await finalizeRejectedStep(prep.claimId, ctx);
    }

    return await approveAndDispatchClaimStep(prep.claimId, ctx);
  },
});

async function prepareDraftStep(
  input: {
    shipmentId?: string;
    shipmentCode?: string;
    lrNumber?: string;
    destinationCity?: string;
    claimedAmountOverride?: number;
  },
  ctx: WorkflowStepToolContext
) {
  "use step";
  const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
  const { prepareDamageClaimDraft } = await import(
    "@/services/claim-and-approval.service"
  );

  const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
  const res = await prepareDamageClaimDraft(auth, input);
  if (res.status !== "DRAFT_READY") {
    return JSON.parse(JSON.stringify(res)) as {
      status: string;
      claimId: string;
      draftAmount: number;
      policyStatus: string;
      missingEvidence: string[];
      riskWarnings: string[];
    };
  }
  return {
    status: "DRAFT_READY",
    claimId: String(res.claim._id),
    draftAmount: res.claim.originalDraftAmount,
    policyStatus: res.readiness.policyStatus,
    missingEvidence: res.readiness.missingEvidence,
    riskWarnings: res.readiness.riskWarnings,
  };
}

async function finalizeRejectedStep(
  claimId: string,
  ctx: WorkflowStepToolContext
) {
  "use step";
  const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
  const { decideClaimApproval } = await import(
    "@/services/claim-and-approval.service"
  );
  const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
  const res = await decideClaimApproval(auth, {
    claimId,
    decision: "REJECT",
    rejectionReason: "Held by Dispatch Manager during interactive review.",
  });
  return JSON.parse(JSON.stringify(res));
}

async function approveAndDispatchClaimStep(
  claimId: string,
  ctx: WorkflowStepToolContext
) {
  "use step";
  const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
  const { decideClaimApproval, executeOutboundDispatch } = await import(
    "@/services/claim-and-approval.service"
  );
  const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
  const approved = await decideClaimApproval(auth, {
    claimId,
    decision: "APPROVE",
    operationId: `claim-${claimId}-${ctx.callId}`,
  });

  if (approved.status === "APPROVED" && approved.outboundAction) {
    const dispatched = await executeOutboundDispatch(
      auth,
      approved.outboundAction.operationId
    );
    return JSON.parse(JSON.stringify({ approved, dispatched }));
  }
  return JSON.parse(JSON.stringify(approved));
}
