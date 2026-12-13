import { NextResponse } from "next/server";
import { z } from "zod";
import {
  authenticateRequestHeaders,
  ensureCompanyInviteCode,
  rotateCompanyInviteCode,
} from "@/auth/session";
import { checkRateLimit, handleApiError, parseJsonBody } from "@/lib/http";
import {
  createCompanyTeamMember,
  listCompanyTeamMembers,
  updateCompanyTeamMember,
} from "@/services/team.service";

const createMemberSchema = z.object({
  name: z.string().min(2).max(80),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  role: z.enum([
    "DISPATCH_MANAGER",
    "COMPANY_OWNER",
    "TRANSPORTER",
    "DEALER",
  ]),
  linkedTransporterId: z.string().nullable().optional(),
  linkedDealerId: z.string().nullable().optional(),
  entityName: z.string().max(120).optional(),
  phone: z.string().max(40).optional(),
  city: z.string().max(80).optional(),
  state: z.string().max(80).optional(),
  coveredStates: z.array(z.string().max(80)).optional(),
  maxVehicleCapacityKg: z.number().positive().nullable().optional(),
});

const patchMemberSchema = z.union([
  z.object({
    action: z.literal("ROTATE_INVITE"),
  }),
  z.object({
    membershipId: z.string().min(1),
    active: z.boolean().optional(),
    role: z
      .enum(["DISPATCH_MANAGER", "COMPANY_OWNER", "TRANSPORTER", "DEALER"])
      .optional(),
    userStatus: z.enum(["ACTIVE", "DISABLED"]).optional(),
    linkedTransporterId: z.string().nullable().optional(),
    linkedDealerId: z.string().nullable().optional(),
  }),
]);

export async function GET(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const members = await listCompanyTeamMembers(auth);
    const inviteCode =
      auth.role === "DISPATCH_MANAGER" || auth.role === "COMPANY_OWNER"
        ? await ensureCompanyInviteCode(auth.companyId)
        : undefined;
    return NextResponse.json({
      ok: true,
      members,
      ...(inviteCode ? { inviteCode } : {}),
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const body = await parseJsonBody(request, createMemberSchema);
    const member = await createCompanyTeamMember(auth, body);
    return NextResponse.json({ ok: true, member }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PATCH(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const body = await parseJsonBody(request, patchMemberSchema);
    if ("action" in body) {
      const inviteCode = await rotateCompanyInviteCode(auth);
      return NextResponse.json({ ok: true, inviteCode });
    }
    const member = await updateCompanyTeamMember(auth, body);
    return NextResponse.json({ ok: true, member });
  } catch (err) {
    return handleApiError(err);
  }
}
