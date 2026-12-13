import { NextResponse } from "next/server";
import { z } from "zod";
import { loginWithEmailPassword } from "@/auth/session";
import {
  checkRateLimit,
  handleApiError,
  parseJsonBody,
  setAuthCookie,
} from "@/lib/http";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  companyId: z.string().optional(),
  expectedRole: z
    .enum(["DISPATCH_MANAGER", "COMPANY_OWNER", "TRANSPORTER", "DEALER"])
    .optional(),
});

export async function POST(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const body = await parseJsonBody(request, loginSchema);
    const { token, auth } = await loginWithEmailPassword(body);
    const res = NextResponse.json({ ok: true, user: auth });
    setAuthCookie(res, token, request);
    return res;
  } catch (err) {
    return handleApiError(err);
  }
}
