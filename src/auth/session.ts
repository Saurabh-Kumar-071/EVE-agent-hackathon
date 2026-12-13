import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import mongoose from "mongoose";
import { getEnv } from "@/config/env";
import { connectToDatabase } from "@/db/connection";
import {
  AuditLogModel,
  CompanyMembershipModel,
  CompanyModel,
  DealerModel,
  TransporterModel,
  UserModel,
  type UserRole,
} from "@/db/models";
import {
  ConflictError,
  ResourceNotFoundError,
  toObjectId,
  ValidationError,
} from "@/lib/errors";
import { AuthenticationError, AuthorizationError, type AuthContext } from "./types";

export function generateWorkspaceInviteCode(): string {
  return `TP-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

export const VALID_USER_ROLES: readonly UserRole[] = [
  "DISPATCH_MANAGER",
  "COMPANY_OWNER",
  "TRANSPORTER",
  "DEALER",
] as const;

export function isValidUserRole(value: unknown): value is UserRole {
  return (
    typeof value === "string" &&
    (VALID_USER_ROLES as readonly string[]).includes(value)
  );
}

export function buildAuthContextFromMembership(
  user: { _id: unknown; name: string; email: string },
  membership: {
    companyId: unknown;
    role: UserRole;
    linkedTransporterId?: unknown;
    linkedDealerId?: unknown;
  }
): AuthContext {
  return {
    userId: String(user._id),
    companyId: String(membership.companyId),
    role: membership.role,
    name: user.name,
    email: user.email,
    linkedTransporterId: membership.linkedTransporterId
      ? String(membership.linkedTransporterId)
      : null,
    linkedDealerId: membership.linkedDealerId
      ? String(membership.linkedDealerId)
      : null,
  };
}

function getSecretKey(): Uint8Array {
  return new TextEncoder().encode(getEnv().AUTH_JWT_SECRET);
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10);
}

export async function verifyPassword(
  plain: string,
  hash: string
): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export async function signAuthToken(
  ctx: AuthContext,
  expiresIn = "12h"
): Promise<string> {
  return new SignJWT({
    companyId: ctx.companyId,
    role: ctx.role,
    name: ctx.name,
    email: ctx.email,
    linkedTransporterId: ctx.linkedTransporterId ?? null,
    linkedDealerId: ctx.linkedDealerId ?? null,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(ctx.userId)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(getSecretKey());
}

export async function verifyAuthToken(token: string): Promise<AuthContext> {
  try {
    const { payload } = await jwtVerify(token, getSecretKey());
    if (
      !payload.sub ||
      typeof payload.companyId !== "string" ||
      !isValidUserRole(payload.role) ||
      typeof payload.name !== "string" ||
      typeof payload.email !== "string"
    ) {
      throw new AuthenticationError("Invalid session token claims.");
    }
    return {
      userId: payload.sub,
      companyId: payload.companyId,
      role: payload.role,
      name: payload.name,
      email: payload.email,
      linkedTransporterId:
        typeof payload.linkedTransporterId === "string"
          ? payload.linkedTransporterId
          : null,
      linkedDealerId:
        typeof payload.linkedDealerId === "string"
          ? payload.linkedDealerId
          : null,
    };
  } catch (err) {
    if (err instanceof AuthenticationError) throw err;
    throw new AuthenticationError("Invalid or expired session token.");
  }
}

export function extractTokenFromHeaders(headers: Headers): string | null {
  const authHeader = headers.get("authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  const cookieHeader = headers.get("cookie");
  if (!cookieHeader) return null;
  const cookieName = getEnv().AUTH_COOKIE_NAME;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key === cookieName && val) {
      return decodeURIComponent(val);
    }
  }
  return null;
}

/**
 * Revalidates a user and active company membership against MongoDB so disabled/locked
 * accounts, revoked memberships, and mid-session role changes take effect immediately.
 */
export async function loadVerifiedUserAuth(
  userId: string,
  companyId?: string
): Promise<AuthContext> {
  if (!mongoose.isValidObjectId(userId)) {
    throw new AuthenticationError("Invalid authenticated user identifier.");
  }
  if (companyId !== undefined && !mongoose.isValidObjectId(companyId)) {
    throw new AuthenticationError("Invalid authenticated company identifier.");
  }

  await connectToDatabase();

  const user = await UserModel.findById(userId);
  if (!user || user.status !== "ACTIVE") {
    throw new AuthenticationError(
      "Authenticated user account is inactive, locked, or missing."
    );
  }

  const membershipFilter: Record<string, unknown> = {
    userId: user._id,
    active: true,
  };
  if (companyId) {
    membershipFilter.companyId = new mongoose.Types.ObjectId(companyId);
  }

  const membership = await CompanyMembershipModel.findOne(membershipFilter);
  if (!membership) {
    throw new AuthorizationError("No active company membership for this user.");
  }
  if (!isValidUserRole(membership.role)) {
    throw new AuthorizationError("Invalid company membership role configuration.");
  }

  return buildAuthContextFromMembership(user, membership);
}

export async function authenticateRequestHeaders(
  headers: Headers
): Promise<AuthContext> {
  const token = extractTokenFromHeaders(headers);
  if (!token) {
    throw new AuthenticationError("Missing authentication token or session cookie.");
  }
  const tokenAuth = await verifyAuthToken(token);
  return loadVerifiedUserAuth(tokenAuth.userId, tokenAuth.companyId);
}

export type WorkspaceFounderRole = "DISPATCH_MANAGER" | "COMPANY_OWNER";

function formatRoleTitle(role: UserRole): string {
  switch (role) {
    case "DISPATCH_MANAGER":
      return "Dispatch Manager";
    case "COMPANY_OWNER":
      return "Company Owner";
    case "TRANSPORTER":
      return "Transporter";
    case "DEALER":
      return "Dealer";
  }
}

export async function loginWithEmailPassword(params: {
  email: string;
  password: string;
  companyId?: string;
  expectedRole?: UserRole;
}): Promise<{ token: string; auth: AuthContext }> {
  await connectToDatabase();
  const user = await UserModel.findOne({
    email: params.email.trim().toLowerCase(),
  });
  if (!user) {
    throw new AuthenticationError("Invalid email or password.");
  }
  if (user.status === "DISABLED") {
    throw new AuthenticationError("User account is disabled.");
  }
  if (
    user.status === "LOCKED" &&
    user.lockedUntil &&
    user.lockedUntil.getTime() > Date.now()
  ) {
    throw new AuthenticationError(
      "Account temporarily locked due to repeated failed login attempts."
    );
  }

  const valid = await verifyPassword(params.password, user.passwordHash);
  if (!valid) {
    const nextAttempts = (user.failedLoginAttempts ?? 0) + 1;
    const shouldLock = nextAttempts >= 5;
    user.failedLoginAttempts = nextAttempts;
    if (shouldLock) {
      user.status = "LOCKED";
      user.lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
    }
    await user.save();
    throw new AuthenticationError("Invalid email or password.");
  }

  if (user.failedLoginAttempts > 0 || user.status === "LOCKED") {
    user.failedLoginAttempts = 0;
    user.status = "ACTIVE";
    user.lockedUntil = null;
    await user.save();
  }

  const membershipQuery: Record<string, unknown> = {
    userId: user._id,
    active: true,
  };
  if (params.companyId) {
    membershipQuery.companyId = toObjectId(params.companyId, "companyId");
  }

  const memberships = await CompanyMembershipModel.find(membershipQuery);
  if (memberships.length === 0) {
    throw new AuthenticationError(
      "No active company membership found for this account."
    );
  }

  let membership = memberships[0]!;
  if (params.expectedRole) {
    const roleMatch = memberships.find((m) => m.role === params.expectedRole);
    if (!roleMatch) {
      const actualTitle = formatRoleTitle(membership.role);
      const expectedTitle = formatRoleTitle(params.expectedRole);
      throw new AuthorizationError(
        `This account (${user.email}) is registered as ${actualTitle}, not ${expectedTitle}. Select "All Roles" or "${actualTitle}" to sign in, or ask your Dispatch Manager to add a separate ${expectedTitle} login in Directory & Team.`
      );
    }
    membership = roleMatch;
  }

  const auth = buildAuthContextFromMembership(user, membership);

  const token = await signAuthToken(auth);
  return { token, auth };
}

export async function registerCompanyAndManager(params: {
  companyName: string;
  originCity: string;
  originState: string;
  managerName?: string;
  name?: string;
  role?: WorkspaceFounderRole;
  email: string;
  password: string;
  defaultClaimWindowDays?: number;
  companionAccount?: {
    role: WorkspaceFounderRole;
    name: string;
    email: string;
    password: string;
  };
}): Promise<{ token: string; auth: AuthContext; companionAuth?: AuthContext }> {
  await connectToDatabase();
  const primaryName = (params.managerName ?? params.name ?? "").trim();
  if (primaryName.length < 2) {
    throw new ValidationError("Full name must be at least 2 characters.");
  }
  const primaryRole: WorkspaceFounderRole =
    params.role === "COMPANY_OWNER" ? "COMPANY_OWNER" : "DISPATCH_MANAGER";
  const normalizedEmail = params.email.trim().toLowerCase();

  const existing = await UserModel.findOne({ email: normalizedEmail });
  if (existing) {
    throw new ConflictError(
      "An account with this email already exists in MongoDB. Please sign in instead."
    );
  }

  let normalizedCompanionEmail: string | null = null;
  if (params.companionAccount) {
    normalizedCompanionEmail = params.companionAccount.email.trim().toLowerCase();
    if (normalizedCompanionEmail === normalizedEmail) {
      throw new ValidationError(
        "Primary login email and companion account email must be different."
      );
    }
    const existingCompanion = await UserModel.findOne({
      email: normalizedCompanionEmail,
    });
    if (existingCompanion) {
      throw new ConflictError(
        `Companion email "${normalizedCompanionEmail}" already exists in MongoDB. Please use a different email for the second role account.`
      );
    }
  }

  let createdCompanyId: mongoose.Types.ObjectId | null = null;
  let createdUserId: mongoose.Types.ObjectId | null = null;
  let createdCompanionUserId: mongoose.Types.ObjectId | null = null;

  try {
    const company = await CompanyModel.create({
      name: params.companyName.trim(),
      originCity: params.originCity.trim(),
      originState: params.originState.trim(),
      defaultClaimWindowDays: params.defaultClaimWindowDays ?? 7,
      inviteCode: generateWorkspaceInviteCode(),
    });
    createdCompanyId = company._id as mongoose.Types.ObjectId;

    const user = await UserModel.create({
      email: normalizedEmail,
      passwordHash: await hashPassword(params.password),
      name: primaryName,
      status: "ACTIVE",
    });
    createdUserId = user._id as mongoose.Types.ObjectId;

    const membership = await CompanyMembershipModel.create({
      companyId: company._id,
      userId: user._id,
      role: primaryRole,
      active: true,
    });

    let companionAuth: AuthContext | undefined;
    if (params.companionAccount && normalizedCompanionEmail) {
      const companionUser = await UserModel.create({
        email: normalizedCompanionEmail,
        passwordHash: await hashPassword(params.companionAccount.password),
        name: params.companionAccount.name.trim(),
        status: "ACTIVE",
      });
      createdCompanionUserId = companionUser._id as mongoose.Types.ObjectId;

      const companionMembership = await CompanyMembershipModel.create({
        companyId: company._id,
        userId: companionUser._id,
        role: params.companionAccount.role,
        active: true,
      });
      companionAuth = buildAuthContextFromMembership(
        companionUser,
        companionMembership
      );
    }

    const auth = buildAuthContextFromMembership(user, membership);
    const token = await signAuthToken(auth);
    return { token, auth, ...(companionAuth ? { companionAuth } : {}) };
  } catch (err) {
    // Compensating cleanup on standalone MongoDB instances without multi-document transactions
    if (createdCompanionUserId) {
      await CompanyMembershipModel.deleteMany({
        userId: createdCompanionUserId,
      }).catch(() => undefined);
      await UserModel.deleteOne({ _id: createdCompanionUserId }).catch(
        () => undefined
      );
    }
    if (createdUserId) {
      await CompanyMembershipModel.deleteMany({
        userId: createdUserId,
      }).catch(() => undefined);
      await UserModel.deleteOne({ _id: createdUserId }).catch(() => undefined);
    }
    if (createdCompanyId) {
      await CompanyModel.deleteOne({ _id: createdCompanyId }).catch(() => undefined);
    }
    throw err;
  }
}

function buildInviteCodeCandidates(raw: string): string[] {
  const trimmed = raw.trim().toUpperCase();
  const compact = trimmed.replace(/[\s-]+/g, "");
  const candidates = new Set<string>();
  if (trimmed) candidates.add(trimmed);
  if (compact) candidates.add(compact);
  if (compact.startsWith("TP") && compact.length > 2) {
    candidates.add(`TP-${compact.slice(2)}`);
  }
  return Array.from(candidates);
}

export async function ensureCompanyInviteCode(
  companyId: string
): Promise<string> {
  await connectToDatabase();
  const objId = toObjectId(companyId, "companyId");
  const candidate = generateWorkspaceInviteCode();
  await CompanyModel.collection.updateOne(
    {
      _id: objId,
      $or: [
        { inviteCode: { $exists: false } },
        { inviteCode: null },
        { inviteCode: "" },
      ],
    },
    { $set: { inviteCode: candidate } }
  );
  const company = await CompanyModel.collection.findOne<{ inviteCode?: string }>({
    _id: objId,
  });
  if (!company) {
    throw new ResourceNotFoundError("Company not found.");
  }
  return company.inviteCode || candidate;
}

export async function rotateCompanyInviteCode(
  auth: AuthContext
): Promise<string> {
  if (auth.role !== "DISPATCH_MANAGER") {
    throw new AuthorizationError(
      "Only a Dispatch Manager can rotate the workspace invite code."
    );
  }
  await connectToDatabase();
  const objId = toObjectId(auth.companyId, "companyId");
  const nextCode = generateWorkspaceInviteCode();
  const result = await CompanyModel.collection.findOneAndUpdate(
    { _id: objId },
    { $set: { inviteCode: nextCode } },
    { returnDocument: "after" }
  );
  if (!result) {
    throw new ResourceNotFoundError("Company not found.");
  }

  await AuditLogModel.create({
    companyId: objId,
    actorUserId: new mongoose.Types.ObjectId(auth.userId),
    actorRole: auth.role,
    action: "INVITE_CODE_ROTATED",
    resourceType: "Company",
    resourceId: String(objId),
  });

  return nextCode;
}

export async function joinCompanyWithInviteCode(params: {
  inviteCode: string;
  role: UserRole;
  name: string;
  email: string;
  password: string;
  entityName?: string;
  phone?: string;
  city?: string;
  state?: string;
  coveredCities?: string[];
  coveredStates?: string[];
  maxVehicleCapacityKg?: number | null;
}): Promise<{ token: string; auth: AuthContext; companyName: string }> {
  await connectToDatabase();
  const codeCandidates = buildInviteCodeCandidates(params.inviteCode);
  if (codeCandidates.length === 0) {
    throw new ValidationError("Workspace invite code is required.");
  }
  if (!isValidUserRole(params.role)) {
    throw new ValidationError(`Unsupported role '${String(params.role)}'.`);
  }

  const company = await CompanyModel.collection.findOne<{
    _id: mongoose.Types.ObjectId;
    name: string;
    defaultClaimWindowDays?: number;
  }>({
    inviteCode: { $in: codeCandidates },
  });
  if (!company) {
    throw new ResourceNotFoundError(
      "Invalid workspace invite code. Ask your Dispatch Manager for your company's active invite code."
    );
  }

  const normalizedEmail = params.email.trim().toLowerCase();
  const existing = await UserModel.findOne({ email: normalizedEmail });
  if (existing) {
    throw new ConflictError(
      "An account with this email already exists. Please sign in instead."
    );
  }

  if (params.role === "TRANSPORTER" && (!params.phone || params.phone.trim().length < 5)) {
    throw new ValidationError(
      "Phone number is required when registering as a Transporter."
    );
  }
  if (
    params.role === "DEALER" &&
    (!params.phone ||
      params.phone.trim().length < 5 ||
      !params.city ||
      params.city.trim().length < 2 ||
      !params.state ||
      params.state.trim().length < 2)
  ) {
    throw new ValidationError(
      "Phone number, city, and state are required when registering as a Dealer."
    );
  }

  let createdUserId: mongoose.Types.ObjectId | null = null;
  let createdTransporterId: mongoose.Types.ObjectId | null = null;
  let createdDealerId: mongoose.Types.ObjectId | null = null;

  try {
    if (params.role === "TRANSPORTER") {
      const transporter = await TransporterModel.create({
        companyId: company._id,
        name: (params.entityName ?? params.name).trim(),
        phone: params.phone!.trim(),
        coveredCities: (params.coveredCities ?? []).map((c) => c.trim()).filter(Boolean),
        coveredStates: (params.coveredStates ?? []).map((s) => s.trim()).filter(Boolean),
        maxVehicleCapacityKg: params.maxVehicleCapacityKg ?? null,
        claimWindowDays: company.defaultClaimWindowDays,
        active: true,
      });
      createdTransporterId = transporter._id as mongoose.Types.ObjectId;
    }

    if (params.role === "DEALER") {
      const dealer = await DealerModel.create({
        companyId: company._id,
        name: (params.entityName ?? params.name).trim(),
        phone: params.phone!.trim(),
        city: params.city!.trim(),
        state: params.state!.trim(),
        email: normalizedEmail,
      });
      createdDealerId = dealer._id as mongoose.Types.ObjectId;
    }

    const user = await UserModel.create({
      email: normalizedEmail,
      passwordHash: await hashPassword(params.password),
      name: params.name.trim(),
      status: "ACTIVE",
    });
    createdUserId = user._id as mongoose.Types.ObjectId;

    const membership = await CompanyMembershipModel.create({
      companyId: company._id,
      userId: user._id,
      role: params.role,
      linkedTransporterId: createdTransporterId,
      linkedDealerId: createdDealerId,
      active: true,
    });

    await AuditLogModel.create({
      companyId: company._id,
      actorUserId: user._id,
      actorRole: params.role,
      action: "USER_JOINED_VIA_INVITE",
      resourceType: "CompanyMembership",
      resourceId: String(membership._id),
      metadata: {
        email: normalizedEmail,
        role: params.role,
      },
    });

    const auth = buildAuthContextFromMembership(user, membership);
    const token = await signAuthToken(auth);
    return { token, auth, companyName: company.name };
  } catch (err) {
    if (createdUserId) {
      await CompanyMembershipModel.deleteMany({ userId: createdUserId }).catch(() => undefined);
      await UserModel.deleteOne({ _id: createdUserId }).catch(() => undefined);
    }
    if (createdTransporterId) {
      await TransporterModel.deleteOne({ _id: createdTransporterId }).catch(() => undefined);
    }
    if (createdDealerId) {
      await DealerModel.deleteOne({ _id: createdDealerId }).catch(() => undefined);
    }
    throw err;
  }
}
