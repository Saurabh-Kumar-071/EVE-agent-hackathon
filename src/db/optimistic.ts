import type { Model, Document, FilterQuery, UpdateQuery } from "mongoose";
import mongoose from "mongoose";
import { AuditLogModel } from "./models";

export class ConcurrencyConflictError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = "ConcurrencyConflictError";
  }
}

export async function updateWithOptimisticLock<T extends Document & { version: number }>(
  model: Model<T>,
  filter: FilterQuery<T>,
  expectedVersion: number,
  update: UpdateQuery<T>
): Promise<T> {
  const updated = await model.findOneAndUpdate(
    { ...filter, version: expectedVersion } as FilterQuery<T>,
    {
      ...update,
      $inc: { ...(update.$inc as Record<string, number> | undefined), version: 1 },
    },
    { new: true }
  );

  if (!updated) {
    throw new ConcurrencyConflictError(
      `Concurrent modification detected (expected version ${expectedVersion}). Reload the latest record and retry.`
    );
  }
  return updated;
}

export async function recordAuditLog(params: {
  companyId: string | mongoose.Types.ObjectId;
  actorUserId?: string | mongoose.Types.ObjectId | null;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string;
  beforeSnapshot?: Record<string, unknown> | null;
  afterSnapshot?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  await AuditLogModel.create({
    companyId: new mongoose.Types.ObjectId(String(params.companyId)),
    actorUserId: params.actorUserId
      ? new mongoose.Types.ObjectId(String(params.actorUserId))
      : null,
    actorRole: params.actorRole,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    beforeSnapshot: params.beforeSnapshot ?? null,
    afterSnapshot: params.afterSnapshot ?? null,
    metadata: params.metadata ?? {},
  });
}
