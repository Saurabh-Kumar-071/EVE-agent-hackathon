import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateRequestHeaders } from "@/auth/session";
import {
  createShipment,
  getOverdueAndAttentionShipments,
  listShipments,
} from "@/services/shipment.service";
import { checkRateLimit, handleApiError, parseJsonBody } from "@/lib/http";

const createShipmentSchema = z.object({
  shipmentCode: z.string().optional(),
  dealerId: z.string().nullable().optional(),
  dealerName: z.string().min(1),
  originCity: z.string().optional(),
  originState: z.string().optional(),
  destinationCity: z.string().min(1),
  destinationState: z.string().min(1),
  cargoDescription: z.string().min(1),
  itemCount: z.number().int().positive(),
  actualWeightKg: z.number().positive(),
  volumetricWeightKg: z.number().positive().nullable().optional(),
  dispatchDate: z.string().nullable().optional(),
  promisedDeliveryDate: z.string().nullable().optional(),
  promisedDeliveryNote: z.string().optional(),
  requiredByDate: z.string().nullable().optional(),
  requiredByStrictBefore: z.boolean().optional(),
  assignedTransporterId: z.string().nullable().optional(),
  lrNumber: z.string().nullable().optional(),
  lrHasDamageRemark: z.boolean().optional(),
  driverPhoneNote: z.string().optional(),
});

export async function GET(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const url = new URL(request.url);
    const status = url.searchParams.get("status") ?? undefined;
    const destinationCity = url.searchParams.get("destinationCity") ?? undefined;
    const [shipments, attention] = await Promise.all([
      listShipments(auth, { status, destinationCity }),
      getOverdueAndAttentionShipments(auth),
    ]);
    return NextResponse.json({ ok: true, shipments, attention });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const body = await parseJsonBody(request, createShipmentSchema);
    const shipment = await createShipment(auth, body);
    return NextResponse.json({ ok: true, shipment }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
