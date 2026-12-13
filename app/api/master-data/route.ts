import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateRequestHeaders } from "@/auth/session";
import {
  createDealer,
  createOrUpdateTransporter,
  listDealers,
  listRouteLanes,
  listTransporters,
  upsertRouteLane,
} from "@/services/master-data.service";
import { checkRateLimit, handleApiError, parseJsonBody } from "@/lib/http";

const createMasterSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ROUTE_LANE"),
    originCity: z.string().min(1),
    originState: z.string().min(1),
    destinationCity: z.string().min(1),
    destinationState: z.string().min(1),
    standardTransitDays: z.number().int().positive().nullable().optional(),
    notes: z.string().optional(),
  }),
  z.object({
    kind: z.literal("TRANSPORTER"),
    name: z.string().min(2),
    phone: z.string().min(5),
    officeHours: z.string().optional(),
    coveredCities: z.array(z.string()).default([]),
    coveredStates: z.array(z.string()).default([]),
    maxVehicleCapacityKg: z.number().positive().nullable().optional(),
    claimWindowDays: z.number().int().positive().nullable().optional(),
    claimPolicyNotes: z.string().optional(),
  }),
  z.object({
    kind: z.literal("DEALER"),
    name: z.string().min(2),
    city: z.string().min(1),
    state: z.string().min(1),
    phone: z.string().min(5),
    email: z.string().optional(),
    gstin: z.string().optional(),
  }),
]);

export async function GET(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const [lanes, transporters, dealers] = await Promise.all([
      auth.role === "DEALER" ? Promise.resolve([]) : listRouteLanes(auth),
      auth.role === "DEALER" ? Promise.resolve([]) : listTransporters(auth),
      auth.role === "TRANSPORTER" ? Promise.resolve([]) : listDealers(auth),
    ]);
    return NextResponse.json({ ok: true, lanes, transporters, dealers });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const payload = await parseJsonBody(request, createMasterSchema);

    if (payload.kind === "ROUTE_LANE") {
      const lane = await upsertRouteLane(auth, payload);
      return NextResponse.json({ ok: true, lane }, { status: 201 });
    }
    if (payload.kind === "TRANSPORTER") {
      const transporter = await createOrUpdateTransporter(auth, payload);
      return NextResponse.json({ ok: true, transporter }, { status: 201 });
    }
    const dealer = await createDealer(auth, payload);
    return NextResponse.json({ ok: true, dealer }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
