import mongoose from "mongoose";
import type { UserRole } from "@/db/models";
import { AuthenticationError, AuthorizationError, type AuthContext } from "./types";

export function requireAuth(auth: AuthContext | null | undefined): AuthContext {
  if (!auth || !auth.userId || !auth.companyId) {
    throw new AuthenticationError();
  }
  return auth;
}

export function requireRole(
  auth: AuthContext | null | undefined,
  allowedRoles: UserRole[]
): AuthContext {
  const verified = requireAuth(auth);
  if (!allowedRoles.includes(verified.role)) {
    throw new AuthorizationError(
      `Role '${verified.role}' is not permitted for this operation. Allowed: ${allowedRoles.join(", ")}.`
    );
  }
  return verified;
}

export function assertSameCompany(
  auth: AuthContext,
  resourceCompanyId: string | mongoose.Types.ObjectId
): void {
  if (String(resourceCompanyId) !== auth.companyId) {
    throw new AuthorizationError(
      "Cross-company access denied: resource belongs to another organization."
    );
  }
}

export function buildShipmentScopeFilter(
  auth: AuthContext
): Record<string, unknown> {
  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);
  const base: Record<string, unknown> = { companyId: companyObjId };

  if (auth.role === "DEALER") {
    if (!auth.linkedDealerId) {
      throw new AuthorizationError("Dealer account is not linked to a dealer profile.");
    }
    base.dealerId = new mongoose.Types.ObjectId(auth.linkedDealerId);
  } else if (auth.role === "TRANSPORTER") {
    if (!auth.linkedTransporterId) {
      throw new AuthorizationError(
        "Transporter account is not linked to a transporter profile."
      );
    }
    base.assignedTransporterId = new mongoose.Types.ObjectId(
      auth.linkedTransporterId
    );
  }

  return base;
}

export function buildInvoiceScopeFilter(
  auth: AuthContext
): Record<string, unknown> {
  requireRole(auth, ["DISPATCH_MANAGER", "COMPANY_OWNER"]);
  return { companyId: new mongoose.Types.ObjectId(auth.companyId) };
}

export function assertCanApproveAction(
  auth: AuthContext,
  resourceCompanyId: string | mongoose.Types.ObjectId,
  allowOwnerOverride = false
): void {
  assertSameCompany(auth, resourceCompanyId);
  const allowed: UserRole[] = allowOwnerOverride
    ? ["DISPATCH_MANAGER", "COMPANY_OWNER"]
    : ["DISPATCH_MANAGER"];
  requireRole(auth, allowed);
}

/**
 * In-memory sliding-window rate limiter to mitigate API abuse / rate-limit bursts.
 */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly windowMs: number,
    private readonly maxRequests: number
  ) {}

  check(key: string, nowMs = Date.now()): { allowed: boolean; remaining: number } {
    const cutoff = nowMs - this.windowMs;
    if (this.hits.size > 500) {
      for (const [k, timestamps] of this.hits.entries()) {
        const active = timestamps.filter((ts) => ts > cutoff);
        if (active.length === 0) {
          this.hits.delete(k);
        } else {
          this.hits.set(k, active);
        }
      }
    }
    const prev = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (prev.length >= this.maxRequests) {
      this.hits.set(key, prev);
      return { allowed: false, remaining: 0 };
    }
    prev.push(nowMs);
    this.hits.set(key, prev);
    return { allowed: true, remaining: this.maxRequests - prev.length };
  }
}
