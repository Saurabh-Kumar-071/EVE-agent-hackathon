import crypto from "node:crypto";
import mongoose from "mongoose";
import { connectToDatabase } from "@/db/connection";
import {
  ClaimModel,
  CompanyModel,
  DamageReportModel,
  InvoiceModel,
  OutboundActionModel,
  ShipmentModel,
  ShipmentStatusUpdateModel,
  TransporterModel,
  TransporterQuotationModel,
  type IShipment,
} from "@/db/models";
import { recordAuditLog, updateWithOptimisticLock } from "@/db/optimistic";
import {
  assertSameCompany,
  buildShipmentScopeFilter,
  requireRole,
} from "@/auth/rbac";
import type { AuthContext } from "@/auth/types";
import {
  compareFreightQuotations,
  type FreightQuoteInput,
} from "@/engines/freight.engine";
import {
  recommendTransporters,
  type TransporterPerformanceRecord,
} from "@/engines/recommendation.engine";
import {
  validateShipmentTransition,
  type ShipmentStatus,
} from "@/engines/claim.engine";

import {
  parseOptionalDate,
  ResourceNotFoundError,
  toObjectId,
  ValidationError,
} from "@/lib/errors";

export { ResourceNotFoundError, ValidationError };

export async function createShipment(
  auth: AuthContext,
  input: {
    shipmentCode?: string;
    dealerId?: string | null;
    dealerName: string;
    originCity?: string;
    originState?: string;
    destinationCity: string;
    destinationState: string;
    cargoDescription: string;
    itemCount: number;
    actualWeightKg: number;
    volumetricWeightKg?: number | null;
    dispatchDate?: string | Date | null;
    promisedDeliveryDate?: string | Date | null;
    promisedDeliveryNote?: string;
    requiredByDate?: string | Date | null;
    requiredByStrictBefore?: boolean;
    assignedTransporterId?: string | null;
    lrNumber?: string | null;
    lrHasDamageRemark?: boolean;
    driverPhoneNote?: string;
    status?: ShipmentStatus;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER"]);
  await connectToDatabase();

  const company = await CompanyModel.findById(auth.companyId);
  if (!company) throw new ResourceNotFoundError("Company not found.");

  const code =
    input.shipmentCode?.trim().toUpperCase() ||
    `SH-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

  const dealerObjId = input.dealerId ? toObjectId(input.dealerId, "dealerId") : null;
  const transporterObjId = input.assignedTransporterId
    ? toObjectId(input.assignedTransporterId, "assignedTransporterId")
    : null;
  const dispatchDate = parseOptionalDate(input.dispatchDate, "dispatchDate");
  const promisedDeliveryDate = parseOptionalDate(
    input.promisedDeliveryDate,
    "promisedDeliveryDate"
  );
  const requiredByDate = parseOptionalDate(input.requiredByDate, "requiredByDate");

  const shipment = await ShipmentModel.create({
    companyId: new mongoose.Types.ObjectId(auth.companyId),
    shipmentCode: code,
    dealerId: dealerObjId,
    dealerName: input.dealerName.trim(),
    originCity: (input.originCity ?? company.originCity).trim(),
    originState: (input.originState ?? company.originState).trim(),
    destinationCity: input.destinationCity.trim(),
    destinationState: input.destinationState.trim(),
    cargoDescription: input.cargoDescription.trim(),
    itemCount: input.itemCount,
    actualWeightKg: input.actualWeightKg,
    volumetricWeightKg: input.volumetricWeightKg ?? null,
    status: input.status ?? (transporterObjId ? "BOOKED" : "DRAFT"),
    dispatchDate,
    promisedDeliveryDate,
    promisedDeliveryNote: input.promisedDeliveryNote?.trim() ?? "",
    requiredByDate,
    requiredByStrictBefore: input.requiredByStrictBefore ?? false,
    assignedTransporterId: transporterObjId,
    lrNumber: input.lrNumber?.trim().toUpperCase() || null,
    lrHasDamageRemark: input.lrHasDamageRemark ?? false,
    driverPhoneNote: input.driverPhoneNote?.trim() ?? "",
  });

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "CREATE_SHIPMENT",
    resourceType: "Shipment",
    resourceId: String(shipment._id),
    afterSnapshot: {
      shipmentCode: shipment.shipmentCode,
      destinationCity: shipment.destinationCity,
      actualWeightKg: shipment.actualWeightKg,
    },
  });

  return shipment;
}

export async function listShipments(
  auth: AuthContext,
  filters?: { status?: string; destinationCity?: string }
) {
  await connectToDatabase();
  const scope = buildShipmentScopeFilter(auth);
  if (filters?.status) scope.status = filters.status;
  if (filters?.destinationCity) {
    scope.destinationCity = new RegExp(
      `^${filters.destinationCity.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
      "i"
    );
  }
  return ShipmentModel.find(scope).sort({ createdAt: -1 }).lean();
}

export async function resolveAuthorizedShipment(
  auth: AuthContext,
  identifier: {
    shipmentId?: string;
    shipmentCode?: string;
    lrNumber?: string;
    destinationCity?: string;
  }
): Promise<
  | { status: "FOUND"; shipment: IShipment }
  | { status: "NOT_FOUND"; message: string }
  | {
      status: "AMBIGUOUS";
      message: string;
      candidates: Array<{ shipmentCode: string; destinationCity: string; lrNumber: string | null }>;
    }
> {
  await connectToDatabase();
  const scope = buildShipmentScopeFilter(auth);

  if (identifier.shipmentId) {
    if (!mongoose.isValidObjectId(identifier.shipmentId)) {
      return {
        status: "NOT_FOUND",
        message: `Invalid shipment ID format '${identifier.shipmentId}'.`,
      };
    }
    const found = await ShipmentModel.findOne({
      ...scope,
      _id: new mongoose.Types.ObjectId(identifier.shipmentId),
    });
    if (!found) {
      return {
        status: "NOT_FOUND",
        message: "Shipment does not exist or you are not authorized to access it.",
      };
    }
    return { status: "FOUND", shipment: found };
  }

  if (identifier.shipmentCode) {
    const found = await ShipmentModel.findOne({
      ...scope,
      shipmentCode: identifier.shipmentCode.trim().toUpperCase(),
    });
    if (found) {
      return { status: "FOUND", shipment: found };
    }
    if (!identifier.lrNumber && !identifier.destinationCity) {
      return {
        status: "NOT_FOUND",
        message: `No authorized shipment found for code '${identifier.shipmentCode}'.`,
      };
    }
  }

  if (identifier.lrNumber) {
    const matches = await ShipmentModel.find({
      ...scope,
      lrNumber: identifier.lrNumber.trim().toUpperCase(),
    });
    if (matches.length === 1) {
      return { status: "FOUND", shipment: matches[0]! };
    }
    if (matches.length > 1) {
      return {
        status: "AMBIGUOUS",
        message: `Ambiguous LR: ${matches.length} shipments share LR '${identifier.lrNumber.trim().toUpperCase()}'. Please specify shipmentCode.`,
        candidates: matches.map((m) => ({
          shipmentCode: m.shipmentCode,
          destinationCity: m.destinationCity,
          lrNumber: m.lrNumber ?? null,
        })),
      };
    }
    if (!identifier.destinationCity) {
      return {
        status: "NOT_FOUND",
        message: `No authorized shipment found with LR '${identifier.lrNumber}'.`,
      };
    }
  }

  if (identifier.destinationCity) {
    const matches = await ShipmentModel.find({
      ...scope,
      destinationCity: new RegExp(
        `^${identifier.destinationCity.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
        "i"
      ),
    });
    if (matches.length === 0) {
      return {
        status: "NOT_FOUND",
        message: `No authorized shipment found for destination '${identifier.destinationCity}'.`,
      };
    }
    if (matches.length > 1) {
      return {
        status: "AMBIGUOUS",
        message: `Multiple shipments match '${identifier.destinationCity}'. Please specify shipmentCode.`,
        candidates: matches.map((m) => ({
          shipmentCode: m.shipmentCode,
          destinationCity: m.destinationCity,
          lrNumber: m.lrNumber ?? null,
        })),
      };
    }
    return { status: "FOUND", shipment: matches[0]! };
  }

  return {
    status: "NOT_FOUND",
    message: "Provide shipmentId, shipmentCode, lrNumber, or destinationCity.",
  };
}

export async function getShipmentFullContext(
  auth: AuthContext,
  identifier: {
    shipmentId?: string;
    shipmentCode?: string;
    lrNumber?: string;
    destinationCity?: string;
  }
) {
  const resolved = await resolveAuthorizedShipment(auth, identifier);
  if (resolved.status !== "FOUND") return resolved;

  const shipment = resolved.shipment;
  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);

  const [transporter, quotes, updates, damageReports, claims] = await Promise.all([
    shipment.assignedTransporterId
      ? TransporterModel.findById(shipment.assignedTransporterId).lean()
      : Promise.resolve(null),
    auth.role === "DEALER"
      ? Promise.resolve([])
      : TransporterQuotationModel.find({
          companyId: companyObjId,
          shipmentId: shipment._id,
          ...(auth.role === "TRANSPORTER" && auth.linkedTransporterId
            ? { transporterId: new mongoose.Types.ObjectId(auth.linkedTransporterId) }
            : {}),
        }).lean(),
    ShipmentStatusUpdateModel.find({
      companyId: companyObjId,
      shipmentId: shipment._id,
    })
      .sort({ reportedAt: -1 })
      .lean(),
    DamageReportModel.find({
      companyId: companyObjId,
      shipmentId: shipment._id,
    }).lean(),
    auth.role === "DEALER"
      ? Promise.resolve([])
      : ClaimModel.find({
          companyId: companyObjId,
          shipmentId: shipment._id,
          ...(auth.role === "TRANSPORTER" && auth.linkedTransporterId
            ? { transporterId: new mongoose.Types.ObjectId(auth.linkedTransporterId) }
            : {}),
        }).lean(),
  ]);

  const invoices =
    auth.role === "DISPATCH_MANAGER" || auth.role === "COMPANY_OWNER"
      ? await InvoiceModel.find({
          companyId: companyObjId,
          $or: [
            { shipmentId: shipment._id },
            ...(shipment.lrNumber ? [{ lrNumber: shipment.lrNumber }] : []),
          ],
        }).lean()
      : [];

  return {
    status: "FOUND" as const,
    shipment: shipment.toObject(),
    transporter,
    quotes,
    updates,
    damageReports,
    claims,
    invoices,
  };
}

function utcDayTimestamp(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export async function getOverdueAndAttentionShipments(
  auth: AuthContext,
  now: Date = new Date()
) {
  await connectToDatabase();
  const scope = buildShipmentScopeFilter(auth);
  const openShipments = await ShipmentModel.find({
    ...scope,
    status: { $nin: ["DELIVERED", "CLOSED"] },
    actualDeliveryDate: null,
  })
    .populate("assignedTransporterId", "name phone officeHours")
    .lean();

  const overdue: Array<{
    shipmentCode: string;
    destinationCity: string;
    destinationState: string;
    lrNumber: string | null;
    transporterName: string | null;
    driverPhoneNote: string;
    promisedDeliveryDate: string;
    daysOverdue: number;
    promisedDeliveryNote: string;
  }> = [];

  const missingPromisedDate: Array<{
    shipmentCode: string;
    destinationCity: string;
    status: string;
    promisedDeliveryNote: string;
  }> = [];

  const onSchedule: Array<{
    shipmentCode: string;
    destinationCity: string;
    promisedDeliveryDate: string;
  }> = [];

  for (const s of openShipments) {
    if (!s.promisedDeliveryDate) {
      missingPromisedDate.push({
        shipmentCode: s.shipmentCode,
        destinationCity: s.destinationCity,
        status: s.status,
        promisedDeliveryNote: s.promisedDeliveryNote || "No promised date recorded",
      });
      continue;
    }

    const promised = new Date(s.promisedDeliveryDate);
    const promisedDay = utcDayTimestamp(promised);
    const todayDay = utcDayTimestamp(now);
    const diffDays = Math.floor((todayDay - promisedDay) / 86_400_000);
    const transporterDoc = s.assignedTransporterId as
      | { name?: string; phone?: string }
      | null
      | undefined;

    if (promisedDay < todayDay) {
      overdue.push({
        shipmentCode: s.shipmentCode,
        destinationCity: s.destinationCity,
        destinationState: s.destinationState,
        lrNumber: s.lrNumber ?? null,
        transporterName: transporterDoc?.name ?? null,
        driverPhoneNote: s.driverPhoneNote || "",
        promisedDeliveryDate: promised.toISOString().slice(0, 10),
        daysOverdue: Math.max(1, diffDays),
        promisedDeliveryNote: s.promisedDeliveryNote || "",
      });
    } else {
      onSchedule.push({
        shipmentCode: s.shipmentCode,
        destinationCity: s.destinationCity,
        promisedDeliveryDate: promised.toISOString().slice(0, 10),
      });
    }
  }

  return {
    checkedAt: now.toISOString(),
    overdue,
    missingPromisedDate,
    onSchedule,
  };
}

export async function addTransporterQuotation(
  auth: AuthContext,
  input: {
    shipmentId: string;
    transporterId?: string;
    pricingType: "PER_KG" | "FLAT";
    ratePerKg?: number | null;
    flatAmount?: number | null;
    minChargeableWeightKg?: number | null;
    minFlatCharge?: number | null;
    doorDeliveryIncluded?: boolean;
    doorDeliveryCharge?: number | null;
    loadingIncluded?: boolean;
    loadingCharge?: number | null;
    unloadingIncluded?: boolean;
    unloadingCharge?: number | null;
    gstIncluded?: boolean;
    gstRatePercent?: number | null;
    departureDate?: string | Date | null;
    transitMinDays?: number | null;
    transitMaxDays?: number | null;
    validUntil?: string | Date | null;
    source?: "MANUAL" | "PORTAL" | "WHATSAPP";
    notes?: string;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER", "TRANSPORTER"]);
  await connectToDatabase();

  const resolvedTransporterId =
    auth.role === "TRANSPORTER"
      ? auth.linkedTransporterId
      : input.transporterId;

  if (!resolvedTransporterId) {
    throw new ValidationError("transporterId is required.");
  }

  if (input.pricingType === "PER_KG" && (input.ratePerKg == null || input.ratePerKg < 0)) {
    throw new ValidationError("ratePerKg is required for PER_KG quotations.");
  }
  if (input.pricingType === "FLAT" && (input.flatAmount == null || input.flatAmount < 0)) {
    throw new ValidationError("flatAmount is required for FLAT quotations.");
  }

  const shipmentObjId = toObjectId(input.shipmentId, "shipmentId");
  const transporterObjId = toObjectId(resolvedTransporterId, "transporterId");
  const departureDate = parseOptionalDate(input.departureDate, "departureDate");
  const validUntil = parseOptionalDate(input.validUntil, "validUntil");

  const shipment = await ShipmentModel.findById(shipmentObjId);
  if (!shipment) throw new ResourceNotFoundError("Shipment not found.");
  assertSameCompany(auth, shipment.companyId);

  if (shipment.status !== "DRAFT" && shipment.status !== "QUOTED") {
    throw new ValidationError(
      `Cannot submit quotation when shipment status is '${shipment.status}'.`
    );
  }

  const transporter = await TransporterModel.findById(transporterObjId);
  if (!transporter) throw new ResourceNotFoundError("Transporter not found.");
  assertSameCompany(auth, transporter.companyId);

  const previous = await TransporterQuotationModel.findOne({
    companyId: shipment.companyId,
    shipmentId: shipment._id,
    transporterId: transporter._id,
    status: "OPEN",
  }).sort({ quoteVersion: -1 });

  let quoteVersion = 1;
  let previousRatePerKg: number | null = null;
  let previousFlatAmount: number | null = null;

  if (previous) {
    quoteVersion = previous.quoteVersion + 1;
    previousRatePerKg = previous.ratePerKg ?? null;
    previousFlatAmount = previous.flatAmount ?? null;
    previous.status = "SUPERSEDED";
    await previous.save();
  }

  const quote = await TransporterQuotationModel.create({
    companyId: shipment.companyId,
    shipmentId: shipment._id,
    transporterId: transporter._id,
    pricingType: input.pricingType,
    ratePerKg: input.ratePerKg ?? null,
    flatAmount: input.flatAmount ?? null,
    minChargeableWeightKg: input.minChargeableWeightKg ?? null,
    minFlatCharge: input.minFlatCharge ?? null,
    doorDeliveryIncluded: input.doorDeliveryIncluded ?? true,
    doorDeliveryCharge: input.doorDeliveryCharge ?? null,
    loadingIncluded: input.loadingIncluded ?? true,
    loadingCharge: input.loadingCharge ?? null,
    unloadingIncluded: input.unloadingIncluded ?? true,
    unloadingCharge: input.unloadingCharge ?? null,
    gstIncluded: input.gstIncluded ?? false,
    gstRatePercent: input.gstRatePercent ?? null,
    departureDate,
    transitMinDays: input.transitMinDays ?? null,
    transitMaxDays: input.transitMaxDays ?? null,
    validUntil,
    quoteVersion,
    previousRatePerKg,
    previousFlatAmount,
    status: "OPEN",
    source: input.source ?? (auth.role === "TRANSPORTER" ? "PORTAL" : "MANUAL"),
    notes: input.notes?.trim() ?? "",
  });

  if (shipment.status === "DRAFT") {
    shipment.status = "QUOTED";
    shipment.version += 1;
    await shipment.save();
  }

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "ADD_QUOTATION",
    resourceType: "TransporterQuotation",
    resourceId: String(quote._id),
    afterSnapshot: {
      shipmentCode: shipment.shipmentCode,
      transporterName: transporter.name,
      pricingType: quote.pricingType,
      quoteVersion,
    },
  });

  return quote;
}

export async function compareAndRecommendForShipment(
  auth: AuthContext,
  identifier: { shipmentId?: string; shipmentCode?: string; destinationCity?: string },
  strictDeadline = false
) {
  requireRole(auth, ["DISPATCH_MANAGER", "COMPANY_OWNER"]);
  const resolved = await resolveAuthorizedShipment(auth, identifier);
  if (resolved.status !== "FOUND") return resolved;

  const shipment = resolved.shipment;
  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);

  const [quotes, transporters, historicalShipments, damageReports] =
    await Promise.all([
      TransporterQuotationModel.find({
        companyId: companyObjId,
        shipmentId: shipment._id,
        status: { $in: ["OPEN", "SELECTED"] },
      }).lean(),
      TransporterModel.find({ companyId: companyObjId }).lean(),
      ShipmentModel.find({
        companyId: companyObjId,
        status: { $in: ["DELIVERED", "DAMAGED_REPORTED", "CLOSED"] },
        assignedTransporterId: { $ne: null },
      }).lean(),
      DamageReportModel.find({ companyId: companyObjId }).lean(),
    ]);

  const damagedShipmentIds = new Set(
    damageReports.map((d) => String(d.shipmentId))
  );
  const transporterMap = new Map(transporters.map((t) => [String(t._id), t]));

  const quoteInputs: FreightQuoteInput[] = quotes.map((q) => {
    const t = transporterMap.get(String(q.transporterId));
    return {
      quoteId: String(q._id),
      transporterId: String(q.transporterId),
      transporterName: t?.name ?? "Unknown Transporter",
      pricingType: q.pricingType,
      ratePerKg: q.ratePerKg,
      flatAmount: q.flatAmount,
      minChargeableWeightKg: q.minChargeableWeightKg,
      minFlatCharge: q.minFlatCharge,
      doorDeliveryIncluded: q.doorDeliveryIncluded,
      doorDeliveryCharge: q.doorDeliveryCharge,
      loadingIncluded: q.loadingIncluded,
      loadingCharge: q.loadingCharge,
      unloadingIncluded: q.unloadingIncluded,
      unloadingCharge: q.unloadingCharge,
      otherExtras: q.otherExtras,
      gstIncluded: q.gstIncluded,
      gstRatePercent: q.gstRatePercent,
      departureDate: q.departureDate,
      transitMinDays: q.transitMinDays,
      transitMaxDays: q.transitMaxDays,
      validUntil: q.validUntil,
      quoteVersion: q.quoteVersion,
      previousRatePerKg: q.previousRatePerKg,
      previousFlatAmount: q.previousFlatAmount,
    };
  });

  const perfRecords: TransporterPerformanceRecord[] = transporters.map((t) => {
    const tid = String(t._id);
    const done = historicalShipments.filter(
      (s) => String(s.assignedTransporterId) === tid
    );
    const onTime = done.filter((s) => {
      if (!s.promisedDeliveryDate || !s.actualDeliveryDate) return false;
      return (
        utcDayTimestamp(new Date(s.actualDeliveryDate)) <=
        utcDayTimestamp(new Date(s.promisedDeliveryDate))
      );
    }).length;
    const delayed = done.filter((s) => {
      if (!s.promisedDeliveryDate || !s.actualDeliveryDate) return false;
      return (
        utcDayTimestamp(new Date(s.actualDeliveryDate)) >
        utcDayTimestamp(new Date(s.promisedDeliveryDate))
      );
    }).length;
    const damaged = done.filter((s) => damagedShipmentIds.has(String(s._id))).length;

    return {
      transporterId: tid,
      transporterName: t.name,
      coveredCities: t.coveredCities,
      coveredStates: t.coveredStates,
      maxVehicleCapacityKg: t.maxVehicleCapacityKg,
      totalCompletedShipments: done.length,
      onTimeDeliveries: onTime,
      delayedDeliveries: delayed,
      damagedShipments: damaged,
      active: t.active,
    };
  });

  const consignment = {
    actualWeightKg: shipment.actualWeightKg,
    volumetricWeightKg: shipment.volumetricWeightKg,
    requiredByDate: shipment.requiredByDate,
    requiredByStrictBefore: shipment.requiredByStrictBefore,
  };

  const comparison = compareFreightQuotations(consignment, quoteInputs);
  const recommendation = recommendTransporters({
    destinationCity: shipment.destinationCity,
    destinationState: shipment.destinationState,
    consignment,
    quotes: quoteInputs,
    transporters: perfRecords,
    strictDeadline,
  });

  return {
    status: "FOUND" as const,
    shipment: {
      shipmentId: String(shipment._id),
      shipmentCode: shipment.shipmentCode,
      shipmentStatus: shipment.status,
      destinationCity: shipment.destinationCity,
      destinationState: shipment.destinationState,
      actualWeightKg: shipment.actualWeightKg,
      requiredByDate: shipment.requiredByDate,
    },
    comparison,
    recommendation,
  };
}

export async function recordShipmentStatusUpdate(
  auth: AuthContext,
  input: {
    shipmentId?: string;
    shipmentCode?: string;
    lrNumber?: string;
    requestedStatus: ShipmentStatus;
    location?: string;
    delayReason?: string;
    estimatedDeliveryDate?: string | Date | null;
    rawMessage?: string;
    reportedAt?: string | Date;
    idempotencyKey?: string;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER", "TRANSPORTER"]);
  const resolved = await resolveAuthorizedShipment(auth, {
    shipmentId: input.shipmentId,
    shipmentCode: input.shipmentCode,
    lrNumber: input.lrNumber,
  });
  if (resolved.status !== "FOUND") return resolved;

  const shipment = resolved.shipment;
  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);

  if (input.idempotencyKey) {
    const existingDup = await ShipmentStatusUpdateModel.findOne({
      companyId: companyObjId,
      idempotencyKey: input.idempotencyKey,
    });
    if (existingDup) {
      return {
        status: "IDEMPOTENT_REPLAY" as const,
        update: existingDup,
        shipment,
      };
    }
  }

  const eventTs = parseOptionalDate(input.reportedAt, "reportedAt") ?? new Date();
  const estDelivery = parseOptionalDate(
    input.estimatedDeliveryDate,
    "estimatedDeliveryDate"
  );
  const transition = validateShipmentTransition({
    currentStatus: shipment.status,
    requestedStatus: input.requestedStatus,
    eventTimestamp: eventTs,
    latestEventTimestamp: shipment.latestEventAt,
  });

  const updateDoc = await ShipmentStatusUpdateModel.create({
    companyId: companyObjId,
    shipmentId: shipment._id,
    reportedByUserId: new mongoose.Types.ObjectId(auth.userId),
    reportedByRole: auth.role,
    rawMessage: input.rawMessage ?? "",
    extractedStatus: input.requestedStatus,
    location: input.location?.trim() ?? "",
    delayReason: input.delayReason?.trim() ?? "",
    estimatedDeliveryDate: estDelivery,
    reportedAt: eventTs,
    outOfOrderFlag: transition.outOfOrderFlag,
    idempotencyKey: input.idempotencyKey,
  });

  let updatedShipment = shipment;
  if (transition.allowed && !transition.outOfOrderFlag) {
    const setFields: Record<string, unknown> = {
      status: transition.effectiveNewStatus,
      latestEventAt: eventTs,
    };
    if (transition.effectiveNewStatus === "DELIVERED") {
      setFields.actualDeliveryDate = eventTs;
    }
    if (estDelivery && !shipment.promisedDeliveryDate) {
      setFields.promisedDeliveryDate = estDelivery;
    }
    updatedShipment = await updateWithOptimisticLock(
      ShipmentModel,
      { _id: shipment._id, companyId: companyObjId },
      shipment.version,
      { $set: setFields }
    );
  }

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "RECORD_SHIPMENT_UPDATE",
    resourceType: "Shipment",
    resourceId: String(shipment._id),
    beforeSnapshot: { status: shipment.status },
    afterSnapshot: {
      status: updatedShipment.status,
      outOfOrderFlag: transition.outOfOrderFlag,
    },
    metadata: { reason: transition.reason },
  });

  return {
    status: transition.allowed
      ? ("UPDATED" as const)
      : ("REJECTED_TRANSITION" as const),
    reason: transition.reason,
    outOfOrderFlag: transition.outOfOrderFlag,
    update: updateDoc,
    shipment: updatedShipment,
  };
}

export async function confirmTransporterBooking(
  auth: AuthContext,
  input: {
    shipmentId: string;
    quoteId: string;
    lrNumber?: string;
    promisedDeliveryDate?: string | Date | null;
    operationId?: string;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER"]);
  await connectToDatabase();

  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);
  const opId =
    input.operationId ?? `book-${input.shipmentId}-${input.quoteId}`;

  const existingOp = await OutboundActionModel.findOne({
    companyId: companyObjId,
    operationId: opId,
  });
  if (existingOp) {
    return { status: "IDEMPOTENT_REPLAY" as const, outboundAction: existingOp };
  }

  const shipmentObjId = toObjectId(input.shipmentId, "shipmentId");
  const quoteObjId = toObjectId(input.quoteId, "quoteId");
  const promisedDate = parseOptionalDate(
    input.promisedDeliveryDate,
    "promisedDeliveryDate"
  );

  const shipment = await ShipmentModel.findOne({
    _id: shipmentObjId,
    companyId: companyObjId,
  });
  if (!shipment) throw new ResourceNotFoundError("Shipment not found.");

  const quote = await TransporterQuotationModel.findOne({
    _id: quoteObjId,
    companyId: companyObjId,
    shipmentId: shipment._id,
  });
  if (!quote) throw new ResourceNotFoundError("Quotation not found.");

  if (quote.status !== "OPEN") {
    throw new ValidationError(
      `Cannot confirm booking for quotation with status '${quote.status}'. Only OPEN quotations may be booked.`
    );
  }
  if (quote.validUntil && new Date(quote.validUntil).getTime() < Date.now()) {
    throw new ValidationError(
      "Cannot confirm booking for an expired quotation. Request a fresh quotation first."
    );
  }
  if (shipment.status !== "DRAFT" && shipment.status !== "QUOTED") {
    throw new ValidationError(
      `Cannot confirm booking when shipment status is '${shipment.status}'.`
    );
  }

  const transporter = await TransporterModel.findById(quote.transporterId);
  if (!transporter) throw new ResourceNotFoundError("Transporter not found.");

  await TransporterQuotationModel.updateMany(
    { companyId: companyObjId, shipmentId: shipment._id, _id: { $ne: quote._id } },
    { $set: { status: "SUPERSEDED" } }
  );
  quote.status = "SELECTED";
  await quote.save();

  const updatedShipment = await updateWithOptimisticLock(
    ShipmentModel,
    { _id: shipment._id, companyId: companyObjId },
    shipment.version,
    {
      $set: {
        assignedTransporterId: transporter._id,
        status: "BOOKED",
        lrNumber: input.lrNumber?.trim().toUpperCase() ?? shipment.lrNumber ?? null,
        promisedDeliveryDate: promisedDate ?? shipment.promisedDeliveryDate,
      },
    }
  );

  const outboundAction = await OutboundActionModel.create({
    companyId: companyObjId,
    operationId: opId,
    actionType: "BOOKING_CONFIRMATION",
    targetId: String(shipment._id),
    recipientContact: transporter.phone,
    messageBody: `Booking confirmed for ${shipment.shipmentCode} (${shipment.cargoDescription}, ${shipment.actualWeightKg} kg) to ${shipment.destinationCity}.`,
    status: "SENT",
    attempts: 1,
    createdByUserId: new mongoose.Types.ObjectId(auth.userId),
    approvedByUserId: new mongoose.Types.ObjectId(auth.userId),
  });

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "CONFIRM_BOOKING",
    resourceType: "Shipment",
    resourceId: String(shipment._id),
    afterSnapshot: {
      assignedTransporter: transporter.name,
      quoteId: String(quote._id),
      operationId: opId,
    },
  });

  return {
    status: "CONFIRMED" as const,
    shipment: updatedShipment,
    transporter,
    outboundAction,
  };
}
