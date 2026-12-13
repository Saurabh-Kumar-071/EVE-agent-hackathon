import { NextResponse } from "next/server";
import { z } from "zod";
import { joinCompanyWithInviteCode } from "@/auth/session";
import {
  checkRateLimit,
  handleApiError,
  parseJsonBody,
  setAuthCookie,
} from "@/lib/http";

const joinSchema = z.object({
  inviteCode: z.string().min(4).max(32),
  role: z.enum([
    "DISPATCH_MANAGER",
    "COMPANY_OWNER",
    "TRANSPORTER",
    "DEALER",
  ]),
  name: z.string().min(2).max(80),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  entityName: z.string().max(120).optional(),
  phone: z.string().max(40).optional(),
  city: z.string().max(80).optional(),
  state: z.string().max(80).optional(),
  coveredCities: z.array(z.string().max(80)).optional(),
  coveredStates: z.array(z.string().max(80)).optional(),
  maxVehicleCapacityKg: z.number().positive().nullable().optional(),
});

export async function POST(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const body = await parseJsonBody(request, joinSchema);
    const { token, auth, companyName } = await joinCompanyWithInviteCode(body);
    const res = NextResponse.json(
      { ok: true, user: auth, company: { name: companyName } },
      { status: 201 }
    );
    setAuthCookie(res, token, request);
    return res;
  } catch (err) {
    return handleApiError(err);
  }
}
