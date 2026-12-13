import { NextResponse } from "next/server";
import {
  authenticateRequestHeaders,
  ensureCompanyInviteCode,
} from "@/auth/session";
import { connectToDatabase } from "@/db/connection";
import { CompanyModel } from "@/db/models";
import { handleApiError } from "@/lib/http";

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequestHeaders(request.headers);
    await connectToDatabase();
    const company = await CompanyModel.findById(auth.companyId).lean();
    if (!company) {
      return NextResponse.json({ ok: true, user: auth, company: null });
    }
    if (auth.role === "DISPATCH_MANAGER" || auth.role === "COMPANY_OWNER") {
      const inviteCode = company.inviteCode ?? (await ensureCompanyInviteCode(auth.companyId));
      return NextResponse.json({
        ok: true,
        user: auth,
        company: { ...company, inviteCode },
      });
    }
    const { inviteCode: _hidden, ...publicCompany } = company;
    void _hidden;
    return NextResponse.json({ ok: true, user: auth, company: publicCompany });
  } catch (err) {
    return handleApiError(err);
  }
}
