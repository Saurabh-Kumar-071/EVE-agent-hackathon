import { NextResponse } from "next/server";
import { z } from "zod";
import { registerCompanyAndManager } from "@/auth/session";
import {
  checkRateLimit,
  handleApiError,
  parseJsonBody,
  setAuthCookie,
} from "@/lib/http";

const companionAccountSchema = z.object({
  role: z.enum(["DISPATCH_MANAGER", "COMPANY_OWNER"]),
  name: z.string().min(2).max(80),
  email: z.string().email(),
  password: z.string().min(8).max(128),
});

const registerSchema = z
  .object({
    companyName: z.string().min(2).max(120),
    originCity: z.string().min(2).max(80),
    originState: z.string().min(2).max(80),
    managerName: z.string().min(2).max(80).optional(),
    name: z.string().min(2).max(80).optional(),
    role: z.enum(["DISPATCH_MANAGER", "COMPANY_OWNER"]).optional(),
    email: z.string().email(),
    password: z.string().min(8).max(128),
    defaultClaimWindowDays: z.number().int().min(1).max(180).optional(),
    companionAccount: companionAccountSchema.optional(),
  })
  .refine((data) => Boolean((data.managerName ?? data.name ?? "").trim().length >= 2), {
    message: "Name is required (minimum 2 characters).",
    path: ["managerName"],
  });

export async function POST(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const body = await parseJsonBody(request, registerSchema);
    const { token, auth, companionAuth } = await registerCompanyAndManager(body);
    const res = NextResponse.json(
      { ok: true, user: auth, ...(companionAuth ? { companionUser: companionAuth } : {}) },
      { status: 201 }
    );
    setAuthCookie(res, token, request);
    return res;
  } catch (err) {
    return handleApiError(err);
  }
}
