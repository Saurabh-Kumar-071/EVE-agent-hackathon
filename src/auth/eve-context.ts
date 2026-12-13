import type { SessionAuthContext } from "eve/context";
import { isScheduleAuth } from "eve/schedules";
import { connectToDatabase } from "@/db/connection";
import { CompanyMembershipModel, UserModel } from "@/db/models";
import { buildAuthContextFromMembership, loadVerifiedUserAuth } from "./session";
import { AuthenticationError, AuthorizationError, type AuthContext } from "./types";

/**
 * Resolves a verified backend AuthContext strictly from EVE runtime session auth.
 * Never reads tenant/companyId or role from untrusted LLM tool arguments.
 */
export async function resolveAuthFromEveContext(
  sessionAuth: SessionAuthContext | null | undefined
): Promise<AuthContext> {
  if (!sessionAuth) {
    throw new AuthenticationError("Sign in required before calling logistics tools.");
  }

  if (sessionAuth.principalType === "user") {
    const attrCompanyId = sessionAuth.attributes?.companyId;
    return loadVerifiedUserAuth(
      sessionAuth.principalId,
      typeof attrCompanyId === "string" ? attrCompanyId : undefined
    );
  }

  await connectToDatabase();

  // Local CLI / `eve dev` development testing fallback ONLY in non-production
  if (
    sessionAuth.principalType === "local-dev" &&
    process.env.NODE_ENV !== "production"
  ) {
    const devEmail = process.env.EVE_LOCAL_DEV_USER_EMAIL?.trim().toLowerCase();
    const user = devEmail
      ? await UserModel.findOne({ email: devEmail, status: "ACTIVE" })
      : await UserModel.findOne({ status: "ACTIVE" }).sort({ createdAt: 1 });

    if (!user) {
      throw new AuthenticationError(
        "No user exists yet in MongoDB. Register Sunita in the web UI or run `npm run seed:demo` first."
      );
    }

    const membership = await CompanyMembershipModel.findOne({
      userId: user._id,
      active: true,
    });
    if (!membership) {
      throw new AuthorizationError("Local dev user has no active company membership.");
    }

    return buildAuthContextFromMembership(user, membership);
  }

  if (isScheduleAuth(sessionAuth)) {
    // Scheduled background turns check the configured company or first active manager
    const managerMembership = await CompanyMembershipModel.findOne({
      role: "DISPATCH_MANAGER",
      active: true,
    }).sort({ createdAt: 1 });
    if (!managerMembership) {
      throw new AuthorizationError("No active dispatch manager configured for scheduled checks.");
    }
    const user = await UserModel.findById(managerMembership.userId);
    return {
      userId: String(managerMembership.userId),
      companyId: String(managerMembership.companyId),
      role: "DISPATCH_MANAGER",
      name: user?.name ?? "Scheduled Monitor",
      email: user?.email ?? "schedule@local",
      linkedTransporterId: null,
      linkedDealerId: null,
    };
  }

  throw new AuthenticationError(
    `Unsupported principal type '${sessionAuth.principalType}'.`
  );
}
