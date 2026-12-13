import { NextResponse } from "next/server";
import { authenticateRequestHeaders } from "@/auth/session";
import { requireRole } from "@/auth/rbac";
import { seedDemoWorkspace } from "@/services/demo-seed.service";
import { checkRateLimit, handleApiError } from "@/lib/http";

export async function POST(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    requireRole(auth, ["DISPATCH_MANAGER"]);
    const result = await seedDemoWorkspace({ reset: false });
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    return handleApiError(err);
  }
}
