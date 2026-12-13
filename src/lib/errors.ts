import mongoose from "mongoose";

export class ResourceNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = "ResourceNotFoundError";
  }
}

export class ValidationError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export class ConflictError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

/**
 * Validates and converts a string identifier into a MongoDB ObjectId,
 * throwing a clean HTTP 400 ValidationError on malformed IDs.
 */
export function toObjectId(
  value: string,
  fieldLabel = "id"
): mongoose.Types.ObjectId {
  const trimmed = value.trim();
  if (!mongoose.isValidObjectId(trimmed)) {
    throw new ValidationError(`Invalid ${fieldLabel} format '${value}'.`);
  }
  return new mongoose.Types.ObjectId(trimmed);
}

/**
 * Parses an optional date string/Date safely, throwing ValidationError on invalid dates.
 */
export function parseOptionalDate(
  value: string | Date | null | undefined,
  fieldLabel = "date"
): Date | null {
  if (value == null) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError(`Invalid ${fieldLabel} value.`);
  }
  return parsed;
}
