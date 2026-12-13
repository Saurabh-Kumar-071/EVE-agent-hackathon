import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateRequestHeaders } from "@/auth/session";
import { recordShipmentStatusUpdate } from "@/services/shipment.service";
import { processInboundTransporterMessage } from "@/services/message-intake.service";
import { checkRateLimit, handleApiError, parseJsonBody } from "@/lib/http";

const statusSchema = z.object({
  mode: z.enum(["STRUCTURED", "MESSAGE"]).default("STRUCTURED"),
  requestedStatus: z
    .enum([
      "DRAFT",
      "QUOTED",
      "BOOKED",
      "PICKED_UP",
      "IN_TRANSIT",
      "DELAYED",
      "DELIVERED",
      "DAMAGED_REPORTED",
      "CLOSED",
    ])
    .optional(),
  location: z.string().optional(),
  delayReason: z.string().optional(),
  estimatedDeliveryDate: z.string().nullable().optional(),
  rawMessage: z.string().optional(),
  reportedAt: z.string().optional(),
  idempotencyKey: z.string().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const { id } = await context.params;
    const body = await parseJsonBody(request, statusSchema);

    if (body.mode === "MESSAGE") {
      if (!body.rawMessage) {
        return NextResponse.json(
          { ok: false, error: "rawMessage is required for MESSAGE mode." },
          { status: 400 }
        );
      }
      const result = await processInboundTransporterMessage(auth, {
        rawMessage: body.rawMessage,
        reportedAt: body.reportedAt,
        idempotencyKey: body.idempotencyKey,
      });
      if (result.status === "BLOCKED_OR_NOT_FOUND") {
        return NextResponse.json(
          { ok: false, ...result },
          { status: 404 }
        );
      }
      return NextResponse.json({ ok: true, ...result });
    }

    if (!body.requestedStatus) {
      return NextResponse.json(
        { ok: false, error: "requestedStatus is required." },
        { status: 400 }
      );
    }

    const updated = await recordShipmentStatusUpdate(auth, {
      shipmentId: id,
      requestedStatus: body.requestedStatus,
      location: body.location,
      delayReason: body.delayReason,
      estimatedDeliveryDate: body.estimatedDeliveryDate,
      rawMessage: body.rawMessage,
      reportedAt: body.reportedAt,
      idempotencyKey: body.idempotencyKey,
    });
    if ("status" in updated && updated.status === "NOT_FOUND") {
      return NextResponse.json(
        { ok: false, error: updated.message },
        { status: 404 }
      );
    }
    if ("status" in updated && updated.status === "AMBIGUOUS") {
      return NextResponse.json(
        { ok: false, ...updated },
        { status: 409 }
      );
    }
    return NextResponse.json({ ok: true, ...updated });
  } catch (err) {
    return handleApiError(err);
  }
}
