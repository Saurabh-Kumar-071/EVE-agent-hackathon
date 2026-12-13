import mongoose from "mongoose";
import { requireRole } from "@/auth/rbac";
import { hashPassword, isValidUserRole } from "@/auth/session";
import type { AuthContext } from "@/auth/types";
import { connectToDatabase } from "@/db/connection";
import {
  CompanyMembershipModel,
  DealerModel,
  TransporterModel,
  UserModel,
  type UserRole,
} from "@/db/models";
import { recordAuditLog } from "@/db/optimistic";
import {
  ConflictError,
  ResourceNotFoundError,
  toObjectId,
  ValidationError,
} from "@/lib/errors";

export interface TeamMemberDto {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: UserRole;
  userStatus: "ACTIVE" | "LOCKED" | "DISABLED";
  active: boolean;
  linkedTransporterId: string | null;
  linkedTransporterName: string | null;
  linkedDealerId: string | null;
  linkedDealerName: string | null;
}

export async function listCompanyTeamMembers(
  auth: AuthContext
): Promise<TeamMemberDto[]> {
  requireRole(auth, ["DISPATCH_MANAGER", "COMPANY_OWNER"]);
  await connectToDatabase();
  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);

  const [memberships, transporters, dealers] = await Promise.all([
    CompanyMembershipModel.find({ companyId: companyObjId })
      .sort({ createdAt: 1 })
      .lean(),
    TransporterModel.find({ companyId: companyObjId }, { _id: 1, name: 1 }).lean(),
    DealerModel.find({ companyId: companyObjId }, { _id: 1, name: 1 }).lean(),
  ]);

  const userIds = memberships.map((m) => m.userId);
  const users = await UserModel.find(
    { _id: { $in: userIds } },
    { passwordHash: 0 }
  ).lean();

  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const transMap = new Map(transporters.map((t) => [String(t._id), t.name]));
  const dealerMap = new Map(dealers.map((d) => [String(d._id), d.name]));

  const rows: TeamMemberDto[] = [];
  for (const m of memberships) {
    const u = userMap.get(String(m.userId));
    if (!u) continue;
    const tId = m.linkedTransporterId ? String(m.linkedTransporterId) : null;
    const dId = m.linkedDealerId ? String(m.linkedDealerId) : null;
    rows.push({
      membershipId: String(m._id),
      userId: String(u._id),
      name: u.name,
      email: u.email,
      role: m.role,
      userStatus: u.status,
      active: m.active,
      linkedTransporterId: tId,
      linkedTransporterName: tId ? (transMap.get(tId) ?? null) : null,
      linkedDealerId: dId,
      linkedDealerName: dId ? (dealerMap.get(dId) ?? null) : null,
    });
  }
  return rows;
}

async function resolveRoleEntityLinks(params: {
  companyObjId: mongoose.Types.ObjectId;
  role: UserRole;
  linkedTransporterId?: string | null;
  linkedDealerId?: string | null;
}): Promise<{
  linkedTransporterObjId: mongoose.Types.ObjectId | null;
  linkedTransporterName: string | null;
  linkedDealerObjId: mongoose.Types.ObjectId | null;
  linkedDealerName: string | null;
}> {
  if (params.role === "TRANSPORTER") {
    if (!params.linkedTransporterId) {
      throw new ValidationError(
        "Transporter user accounts must be linked to a Transporter record."
      );
    }
    const trans = await TransporterModel.findOne({
      _id: toObjectId(params.linkedTransporterId, "linkedTransporterId"),
      companyId: params.companyObjId,
    });
    if (!trans) {
      throw new ResourceNotFoundError(
        "Linked Transporter record not found in your company."
      );
    }
    return {
      linkedTransporterObjId: trans._id as mongoose.Types.ObjectId,
      linkedTransporterName: trans.name,
      linkedDealerObjId: null,
      linkedDealerName: null,
    };
  }

  if (params.role === "DEALER") {
    if (!params.linkedDealerId) {
      throw new ValidationError(
        "Dealer user accounts must be linked to a Dealer record."
      );
    }
    const dealer = await DealerModel.findOne({
      _id: toObjectId(params.linkedDealerId, "linkedDealerId"),
      companyId: params.companyObjId,
    });
    if (!dealer) {
      throw new ResourceNotFoundError(
        "Linked Dealer record not found in your company."
      );
    }
    return {
      linkedTransporterObjId: null,
      linkedTransporterName: null,
      linkedDealerObjId: dealer._id as mongoose.Types.ObjectId,
      linkedDealerName: dealer.name,
    };
  }

  return {
    linkedTransporterObjId: null,
    linkedTransporterName: null,
    linkedDealerObjId: null,
    linkedDealerName: null,
  };
}

export async function createCompanyTeamMember(
  auth: AuthContext,
  input: {
    name: string;
    email: string;
    password: string;
    role: UserRole;
    linkedTransporterId?: string | null;
    linkedDealerId?: string | null;
    entityName?: string;
    phone?: string;
    city?: string;
    state?: string;
    coveredStates?: string[];
    maxVehicleCapacityKg?: number | null;
  }
): Promise<TeamMemberDto> {
  requireRole(auth, ["DISPATCH_MANAGER"]);
  if (!isValidUserRole(input.role)) {
    throw new ValidationError(`Unsupported role '${String(input.role)}'.`);
  }

  await connectToDatabase();
  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);
  const normalizedEmail = input.email.trim().toLowerCase();

  const existing = await UserModel.findOne({ email: normalizedEmail });
  if (existing) {
    throw new ConflictError(
      "An account with this email already exists in the system."
    );
  }

  let linkedTransporterObjId: mongoose.Types.ObjectId | null = null;
  let linkedTransporterName: string | null = null;
  let linkedDealerObjId: mongoose.Types.ObjectId | null = null;
  let linkedDealerName: string | null = null;
  let createdTransporterId: mongoose.Types.ObjectId | null = null;
  let createdDealerId: mongoose.Types.ObjectId | null = null;

  if (
    input.role === "TRANSPORTER" &&
    !input.linkedTransporterId &&
    input.phone &&
    input.phone.trim().length >= 5
  ) {
    const tr = await TransporterModel.create({
      companyId: companyObjId,
      name: (input.entityName || input.name).trim(),
      phone: input.phone.trim(),
      coveredStates: (input.coveredStates ?? []).map((s) => s.trim()).filter(Boolean),
      maxVehicleCapacityKg: input.maxVehicleCapacityKg ?? null,
      active: true,
    });
    createdTransporterId = tr._id as mongoose.Types.ObjectId;
    linkedTransporterObjId = createdTransporterId;
    linkedTransporterName = tr.name;
  } else if (
    input.role === "DEALER" &&
    !input.linkedDealerId &&
    input.phone &&
    input.phone.trim().length >= 5 &&
    input.city &&
    input.city.trim().length >= 2 &&
    input.state &&
    input.state.trim().length >= 2
  ) {
    const dl = await DealerModel.create({
      companyId: companyObjId,
      name: (input.entityName || input.name).trim(),
      phone: input.phone.trim(),
      city: input.city.trim(),
      state: input.state.trim(),
      email: normalizedEmail,
    });
    createdDealerId = dl._id as mongoose.Types.ObjectId;
    linkedDealerObjId = createdDealerId;
    linkedDealerName = dl.name;
  } else {
    const resolved = await resolveRoleEntityLinks({
      companyObjId,
      role: input.role,
      linkedTransporterId: input.linkedTransporterId,
      linkedDealerId: input.linkedDealerId,
    });
    linkedTransporterObjId = resolved.linkedTransporterObjId;
    linkedTransporterName = resolved.linkedTransporterName;
    linkedDealerObjId = resolved.linkedDealerObjId;
    linkedDealerName = resolved.linkedDealerName;
  }

  let createdUserId: mongoose.Types.ObjectId | null = null;
  try {
    const user = await UserModel.create({
      email: normalizedEmail,
      passwordHash: await hashPassword(input.password),
      name: input.name.trim(),
      status: "ACTIVE",
    });
    createdUserId = user._id as mongoose.Types.ObjectId;

    const membership = await CompanyMembershipModel.create({
      companyId: companyObjId,
      userId: user._id,
      role: input.role,
      linkedTransporterId: linkedTransporterObjId,
      linkedDealerId: linkedDealerObjId,
      active: true,
    });

    await recordAuditLog({
      companyId: auth.companyId,
      actorUserId: auth.userId,
      actorRole: auth.role,
      action: "TEAM_MEMBER_CREATED",
      resourceType: "CompanyMembership",
      resourceId: String(membership._id),
      metadata: {
        email: normalizedEmail,
        role: input.role,
      },
    });

    return {
      membershipId: String(membership._id),
      userId: String(user._id),
      name: user.name,
      email: user.email,
      role: membership.role,
      userStatus: user.status,
      active: membership.active,
      linkedTransporterId: linkedTransporterObjId
        ? String(linkedTransporterObjId)
        : null,
      linkedTransporterName,
      linkedDealerId: linkedDealerObjId ? String(linkedDealerObjId) : null,
      linkedDealerName,
    };
  } catch (err) {
    if (createdUserId) {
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

export async function updateCompanyTeamMember(
  auth: AuthContext,
  input: {
    membershipId: string;
    active?: boolean;
    role?: UserRole;
    userStatus?: "ACTIVE" | "DISABLED";
    linkedTransporterId?: string | null;
    linkedDealerId?: string | null;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER"]);
  await connectToDatabase();
  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);

  const membership = await CompanyMembershipModel.findOne({
    _id: toObjectId(input.membershipId, "membershipId"),
    companyId: companyObjId,
  });
  if (!membership) {
    throw new ResourceNotFoundError("Team member not found in your company.");
  }

  const targetUser = await UserModel.findById(membership.userId);
  if (!targetUser) {
    throw new ResourceNotFoundError("Target user account not found.");
  }

  const isSelf = String(membership.userId) === auth.userId;
  if (isSelf) {
    if (
      input.active === false ||
      input.userStatus === "DISABLED" ||
      (input.role && input.role !== "DISPATCH_MANAGER")
    ) {
      throw new ValidationError(
        "Cannot disable or downgrade your own active Dispatch Manager account."
      );
    }
  }

  if (input.role !== undefined) {
    if (!isValidUserRole(input.role)) {
      throw new ValidationError(`Unsupported role '${String(input.role)}'.`);
    }
    const { linkedTransporterObjId, linkedDealerObjId } =
      await resolveRoleEntityLinks({
        companyObjId,
        role: input.role,
        linkedTransporterId:
          input.linkedTransporterId ??
          (membership.linkedTransporterId
            ? String(membership.linkedTransporterId)
            : null),
        linkedDealerId:
          input.linkedDealerId ??
          (membership.linkedDealerId ? String(membership.linkedDealerId) : null),
      });
    membership.role = input.role;
    membership.linkedTransporterId = linkedTransporterObjId;
    membership.linkedDealerId = linkedDealerObjId;
  }
  if (input.active !== undefined) {
    membership.active = input.active;
  }
  await membership.save();

  if (input.userStatus !== undefined) {
    targetUser.status = input.userStatus;
    if (input.userStatus === "ACTIVE") {
      targetUser.failedLoginAttempts = 0;
      targetUser.lockedUntil = null;
    }
    await targetUser.save();
  }

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "TEAM_MEMBER_UPDATED",
    resourceType: "CompanyMembership",
    resourceId: String(membership._id),
    metadata: {
      role: membership.role,
      active: membership.active,
      userStatus: targetUser.status,
    },
  });

  return {
    membershipId: String(membership._id),
    userId: String(targetUser._id),
    name: targetUser.name,
    email: targetUser.email,
    role: membership.role,
    userStatus: targetUser.status,
    active: membership.active,
  };
}
