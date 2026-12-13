import mongoose from "mongoose";
import { connectToDatabase } from "@/db/connection";
import {
  DealerModel,
  RouteLaneModel,
  TransporterModel,
} from "@/db/models";
import { recordAuditLog } from "@/db/optimistic";
import { assertSameCompany, requireRole } from "@/auth/rbac";
import { AuthorizationError, type AuthContext } from "@/auth/types";

export async function upsertRouteLane(
  auth: AuthContext,
  input: {
    originCity: string;
    originState: string;
    destinationCity: string;
    destinationState: string;
    standardTransitDays?: number | null;
    notes?: string;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER"]);
  await connectToDatabase();

  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);
  const lane = await RouteLaneModel.findOneAndUpdate(
    {
      companyId: companyObjId,
      destinationCity: input.destinationCity.trim(),
      destinationState: input.destinationState.trim(),
    },
    {
      $set: {
        originCity: input.originCity.trim(),
        originState: input.originState.trim(),
        standardTransitDays: input.standardTransitDays ?? null,
        notes: input.notes?.trim() ?? "",
        active: true,
      },
    },
    { upsert: true, new: true }
  );

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "UPSERT_ROUTE_LANE",
    resourceType: "RouteLane",
    resourceId: String(lane._id),
    afterSnapshot: {
      originCity: lane.originCity,
      destinationCity: lane.destinationCity,
      destinationState: lane.destinationState,
    },
  });

  return lane;
}

export async function listRouteLanes(auth: AuthContext) {
  requireRole(auth, ["DISPATCH_MANAGER", "COMPANY_OWNER", "TRANSPORTER"]);
  await connectToDatabase();
  return RouteLaneModel.find({
    companyId: new mongoose.Types.ObjectId(auth.companyId),
    active: true,
  }).sort({ destinationState: 1, destinationCity: 1 });
}

export async function createOrUpdateTransporter(
  auth: AuthContext,
  input: {
    name: string;
    phone: string;
    officeHours?: string;
    coveredCities: string[];
    coveredStates: string[];
    maxVehicleCapacityKg?: number | null;
    claimWindowDays?: number | null;
    claimPolicyNotes?: string;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER"]);
  await connectToDatabase();

  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);
  const existing = await TransporterModel.findOne({
    companyId: companyObjId,
    name: input.name.trim(),
  });

  if (existing) {
    assertSameCompany(auth, existing.companyId);
    existing.phone = input.phone.trim();
    existing.officeHours = input.officeHours?.trim() ?? "";
    existing.coveredCities = input.coveredCities.map((c) => c.trim()).filter(Boolean);
    existing.coveredStates = input.coveredStates.map((s) => s.trim()).filter(Boolean);
    existing.maxVehicleCapacityKg = input.maxVehicleCapacityKg ?? null;
    existing.claimWindowDays = input.claimWindowDays ?? null;
    existing.claimPolicyNotes = input.claimPolicyNotes?.trim() ?? "";
    existing.version += 1;
    await existing.save();

    await recordAuditLog({
      companyId: auth.companyId,
      actorUserId: auth.userId,
      actorRole: auth.role,
      action: "UPDATE_TRANSPORTER",
      resourceType: "Transporter",
      resourceId: String(existing._id),
      afterSnapshot: { name: existing.name, coveredStates: existing.coveredStates },
    });

    return existing;
  }

  const created = await TransporterModel.create({
    companyId: companyObjId,
    name: input.name.trim(),
    phone: input.phone.trim(),
    officeHours: input.officeHours?.trim() ?? "",
    coveredCities: input.coveredCities.map((c) => c.trim()).filter(Boolean),
    coveredStates: input.coveredStates.map((s) => s.trim()).filter(Boolean),
    maxVehicleCapacityKg: input.maxVehicleCapacityKg ?? null,
    claimWindowDays: input.claimWindowDays ?? null,
    claimPolicyNotes: input.claimPolicyNotes?.trim() ?? "",
    active: true,
  });

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "CREATE_TRANSPORTER",
    resourceType: "Transporter",
    resourceId: String(created._id),
    afterSnapshot: { name: created.name, coveredStates: created.coveredStates },
  });

  return created;
}

export async function listTransporters(auth: AuthContext) {
  requireRole(auth, ["DISPATCH_MANAGER", "COMPANY_OWNER", "TRANSPORTER"]);
  await connectToDatabase();
  const filter: Record<string, unknown> = {
    companyId: new mongoose.Types.ObjectId(auth.companyId),
    active: true,
  };
  if (auth.role === "TRANSPORTER") {
    if (!auth.linkedTransporterId) {
      throw new AuthorizationError("Transporter account is not linked to a transporter profile.");
    }
    filter._id = new mongoose.Types.ObjectId(auth.linkedTransporterId);
  }
  return TransporterModel.find(filter).sort({ name: 1 });
}

export async function createDealer(
  auth: AuthContext,
  input: {
    name: string;
    city: string;
    state: string;
    phone: string;
    email?: string;
    gstin?: string;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER"]);
  await connectToDatabase();

  const dealer = await DealerModel.create({
    companyId: new mongoose.Types.ObjectId(auth.companyId),
    name: input.name.trim(),
    city: input.city.trim(),
    state: input.state.trim(),
    phone: input.phone.trim(),
    email: input.email?.trim().toLowerCase() ?? "",
    gstin: input.gstin?.trim() ?? "",
  });

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "CREATE_DEALER",
    resourceType: "Dealer",
    resourceId: String(dealer._id),
    afterSnapshot: { name: dealer.name, city: dealer.city, state: dealer.state },
  });

  return dealer;
}

export async function listDealers(auth: AuthContext) {
  requireRole(auth, ["DISPATCH_MANAGER", "COMPANY_OWNER", "DEALER"]);
  await connectToDatabase();
  const filter: Record<string, unknown> = {
    companyId: new mongoose.Types.ObjectId(auth.companyId),
  };
  if (auth.role === "DEALER") {
    if (!auth.linkedDealerId) {
      throw new AuthorizationError("Dealer account is not linked to a dealer profile.");
    }
    filter._id = new mongoose.Types.ObjectId(auth.linkedDealerId);
  }
  return DealerModel.find(filter).sort({ name: 1 });
}
