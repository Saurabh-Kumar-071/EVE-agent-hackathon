import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateRequestHeaders } from "@/auth/session";
import {
  addTransporterQuotation,
  compareAndRecommendForShipment,
  confirmTransporterBooking,
} from "@/services/shipment.service";
import { checkRateLimit, handleApiError, parseJsonBody } from "@/lib/http";

const addQuoteSchema = z.object({
  action: z.enum(["ADD_QUOTE", "CONFIRM_BOOKING"]).default("ADD_QUOTE"),
  transporterId: z.string().optional(),
  pricingType: z.enum(["PER_KG", "FLAT"]).optional(),
  ratePerKg: z.number().nonnegative().nullable().optional(),
  flatAmount: z.number().nonnegative().nullable().optional(),
  minChargeableWeightKg: z.number().nonnegative().nullable().optional(),
  minFlatCharge: z.number().nonnegative().nullable().optional(),
  doorDeliveryIncluded: z.boolean().optional(),
  doorDeliveryCharge: z.number().nonnegative().nullable().optional(),
  loadingIncluded: z.boolean().optional(),
  loadingCharge: z.number().nonnegative().nullable().optional(),
  gstIncluded: z.boolean().optional(),
  gstRatePercent: z.number().nonnegative().nullable().optional(),
  departureDate: z.string().nullable().optional(),
  transitMinDays: z.number().int().nonnegative().nullable().optional(),
  transitMaxDays: z.number().int().nonnegative().nullable().optional(),
  validUntil: z.string().nullable().optional(),
  notes: z.string().optional(),
  quoteId: z.string().optional(),
  lrNumber: z.string().optional(),
  promisedDeliveryDate: z.string().nullable().optional(),
  operationId: z.string().optional(),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const { id } = await context.params;
    const strictDeadline =
      new URL(request.url).searchParams.get("strictDeadline") === "true";
    const result = await compareAndRecommendForShipment(
      auth,
      { shipmentId: id },
      strictDeadline
    );
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const { id } = await context.params;
    const payload = await parseJsonBody(request, addQuoteSchema);

    if (payload.action === "CONFIRM_BOOKING") {
      if (!payload.quoteId) {
        return NextResponse.json(
          { ok: false, error: "quoteId is required to confirm booking." },
          { status: 400 }
        );
      }
      const booked = await confirmTransporterBooking(auth, {
        shipmentId: id,
        quoteId: payload.quoteId,
        lrNumber: payload.lrNumber,
        promisedDeliveryDate: payload.promisedDeliveryDate,
        operationId: payload.operationId,
      });
      return NextResponse.json({ ok: true, ...booked });
    }

    if (!payload.pricingType) {
      return NextResponse.json(
        { ok: false, error: "pricingType (PER_KG or FLAT) is required." },
        { status: 400 }
      );
    }

    const quote = await addTransporterQuotation(auth, {
      shipmentId: id,
      transporterId: payload.transporterId,
      pricingType: payload.pricingType,
      ratePerKg: payload.ratePerKg,
      flatAmount: payload.flatAmount,
      minChargeableWeightKg: payload.minChargeableWeightKg,
      minFlatCharge: payload.minFlatCharge,
      doorDeliveryIncluded: payload.doorDeliveryIncluded,
      doorDeliveryCharge: payload.doorDeliveryCharge,
      loadingIncluded: payload.loadingIncluded,
      loadingCharge: payload.loadingCharge,
      gstIncluded: payload.gstIncluded,
      gstRatePercent: payload.gstRatePercent,
      departureDate: payload.departureDate,
      transitMinDays: payload.transitMinDays,
      transitMaxDays: payload.transitMaxDays,
      validUntil: payload.validUntil,
      notes: payload.notes,
    });
    return NextResponse.json({ ok: true, quote }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
