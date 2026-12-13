import crypto from "node:crypto";
import { sanitizeUntrustedContent } from "@/engines/security.engine";
import type { ShipmentStatus } from "@/engines/claim.engine";
import { requireRole } from "@/auth/rbac";
import type { AuthContext } from "@/auth/types";
import {
  recordShipmentStatusUpdate,
  resolveAuthorizedShipment,
} from "./shipment.service";
import { recordAuditLog } from "@/db/optimistic";

export interface ExtractedTransporterUpdate {
  shipmentCode: string | null;
  lrNumber: string | null;
  inferredStatus: ShipmentStatus | null;
  location: string | null;
  delayReason: string | null;
  etaText: string | null;
  missingFields: string[];
  promptInjectionSignals: string[];
  wrappedMessage: string;
}

export function extractTransporterUpdateFields(
  rawMessage: string
): ExtractedTransporterUpdate {
  const sanitized = sanitizeUntrustedContent("TRANSPORTER_MESSAGE", rawMessage, 4000);

  const shMatch = rawMessage.match(
    /\b((?:SH|HIST)(?:[-_][0-9A-Z]+)+|SH[0-9][0-9A-Z]*)\b/i
  );
  const shipmentCode = shMatch?.[1] ? shMatch[1].toUpperCase() : null;

  const withoutShipCode = shipmentCode
    ? rawMessage.replace(shMatch![0], " ")
    : rawMessage;
  const lrMatch = withoutShipCode.match(
    /\b(?:LR|L\.R\.|GR)\s*(?:no\.?|number|#)?\s*[:\-]?\s*([A-Z]{2,5}[-\s]?[0-9]{3,8})\b/i
  ) ?? withoutShipCode.match(/\b([A-Z]{2,5}-[0-9]{3,8})\b/i);
  const lrNumber = lrMatch?.[1]
    ? lrMatch[1].replace(/\s+/g, "-").toUpperCase()
    : null;

  let inferredStatus: ShipmentStatus | null = null;
  const hasNegatedDelivery =
    /\b(?:not\s+(?:yet\s+)?delivered|nahi\s+pahunch[ai]|abhi\s+nahi)\b/i.test(rawMessage);
  if (
    !hasNegatedDelivery &&
    /\b(delivered|pahunch\s*gay[aei]|unloaded|received)\b/i.test(rawMessage)
  ) {
    inferredStatus = "DELIVERED";
  } else if (
    hasNegatedDelivery ||
    /\b(delay|delayed|late|stuck|traffic|breakdown|rok|pending)\b/i.test(rawMessage)
  ) {
    inferredStatus = "DELAYED";
  } else if (
    /\b(picked\s*up|left\s+the\s+warehouse|dispatched|nikal\s*gay[aei]|ravana)\b/i.test(
      rawMessage
    )
  ) {
    inferredStatus = "PICKED_UP";
  } else if (/\b(in\s*transit|on\s*the\s*way|crossed|en\s*route)\b/i.test(rawMessage)) {
    inferredStatus = "IN_TRANSIT";
  }

  const locMatch = rawMessage.match(
    /\b(?:from|at|near|reached|crossed)\s+([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)?)/
  );
  const location = locMatch?.[1]?.trim() ?? null;

  const delayMatch = rawMessage.match(
    /(?:due\s+to|because\s+of|reason\s*[:\-])\s*([^.,\n]+)/i
  );
  const delayReason = delayMatch?.[1]?.trim() ?? null;

  const etaMatch = rawMessage.match(
    /(?:until|by|reach\s+by|eta\s*[:\-]?)\s*([^.,\n]+)/i
  );
  const etaText = etaMatch?.[1]?.trim() ?? null;

  const missingFields: string[] = [];
  if (!shipmentCode && !lrNumber) {
    missingFields.push("shipmentCode or LR number");
  }
  if (!inferredStatus) {
    missingFields.push("current shipment status");
  }

  return {
    shipmentCode,
    lrNumber,
    inferredStatus,
    location,
    delayReason,
    etaText,
    missingFields,
    promptInjectionSignals: sanitized.injectionSignalsDetected,
    wrappedMessage: sanitized.wrappedText,
  };
}

export async function processInboundTransporterMessage(
  auth: AuthContext,
  params: {
    rawMessage: string;
    reportedAt?: string | Date;
    idempotencyKey?: string;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER", "TRANSPORTER"]);
  const extracted = extractTransporterUpdateFields(params.rawMessage);

  if (extracted.promptInjectionSignals.length > 0) {
    await recordAuditLog({
      companyId: auth.companyId,
      actorUserId: auth.userId,
      actorRole: auth.role,
      action: "PROMPT_INJECTION_SIGNAL_IN_MESSAGE",
      resourceType: "InboundMessage",
      resourceId: params.idempotencyKey ?? "inline",
      metadata: { signals: extracted.promptInjectionSignals },
    });
  }

  if (extracted.missingFields.length > 0) {
    return {
      status: "NEEDS_FOLLOWUP" as const,
      extracted,
      followupQuestion: `Could you please confirm the ${extracted.missingFields.join(" and ")} for this update?`,
    };
  }

  const resolved = await resolveAuthorizedShipment(auth, {
    shipmentCode: extracted.shipmentCode ?? undefined,
    lrNumber: extracted.lrNumber ?? undefined,
  });

  if (resolved.status !== "FOUND") {
    return {
      status: "BLOCKED_OR_NOT_FOUND" as const,
      extracted,
      message: resolved.message,
    };
  }

  const idempKey =
    params.idempotencyKey ??
    crypto
      .createHash("sha256")
      .update(
        `${auth.userId}:${resolved.shipment.shipmentCode}:${params.rawMessage}:${
          params.reportedAt ? String(params.reportedAt) : ""
        }`
      )
      .digest("hex")
      .slice(0, 24);

  const updated = await recordShipmentStatusUpdate(auth, {
    shipmentId: String(resolved.shipment._id),
    requestedStatus: extracted.inferredStatus!,
    location: extracted.location ?? undefined,
    delayReason: extracted.delayReason ?? undefined,
    rawMessage: params.rawMessage,
    reportedAt: params.reportedAt,
    idempotencyKey: idempKey,
  });

  if ("status" in updated && updated.status === "IDEMPOTENT_REPLAY") {
    return {
      status: "IDEMPOTENT_REPLAY" as const,
      extracted,
      updateOutcome: updated,
      notifyDispatchManager: false,
    };
  }

  return {
    status: "PROCESSED" as const,
    extracted,
    updateOutcome: updated,
    notifyDispatchManager: true,
  };
}
