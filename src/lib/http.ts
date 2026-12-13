import { NextResponse } from "next/server";
import { ZodError, type z } from "zod";
import { getEnv, redactSecrets } from "@/config/env";
import { SlidingWindowRateLimiter } from "@/auth/rbac";
import { AuthenticationError, AuthorizationError } from "@/auth/types";
import { DatabaseUnavailableError } from "@/db/connection";
import { ConcurrencyConflictError } from "@/db/optimistic";
import { StorageUnavailableError } from "@/ingest/file-validator";
import {
  ConflictError,
  ResourceNotFoundError,
  ValidationError,
} from "@/lib/errors";
import { ApprovalExpiredError } from "@/services/claim-and-approval.service";

const globalLimiter = globalThis as unknown as {
  __tpRateLimiter?: SlidingWindowRateLimiter;
};

export function checkRateLimit(request: Request): NextResponse | null {
  const env = getEnv();
  const limiter =
    globalLimiter.__tpRateLimiter ??
    (globalLimiter.__tpRateLimiter = new SlidingWindowRateLimiter(
      env.RATE_LIMIT_WINDOW_MS,
      env.RATE_LIMIT_MAX_REQUESTS
    ));

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "local-client";
  const result = limiter.check(ip);
  if (!result.allowed) {
    return NextResponse.json(
      { ok: false, error: "Too many requests. Please slow down and retry shortly." },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }
  return null;
}

/**
 * Parses and validates a JSON request body cleanly, converting malformed/empty JSON
 * into a 400 ValidationError instead of a 500 SyntaxError.
 */
export async function parseJsonBody<S extends z.ZodTypeAny>(
  request: Request,
  schema: S
): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ValidationError("Request body must be valid JSON.");
  }
  return schema.parse(raw);
}

function isSecureRequest(request: Request): boolean {
  try {
    const url = new URL(request.url);
    return (
      url.protocol === "https:" ||
      request.headers.get("x-forwarded-proto") === "https"
    );
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

export function setAuthCookie(
  res: NextResponse,
  token: string,
  request: Request
): void {
  res.cookies.set(getEnv().AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
    maxAge: 60 * 60 * 12,
  });
}

export function clearAuthCookie(res: NextResponse, request: Request): void {
  res.cookies.set(getEnv().AUTH_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
    maxAge: 0,
  });
}

export function handleApiError(err: unknown): NextResponse {
  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        ok: false,
        code: "VALIDATION_ERROR",
        error: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      },
      { status: 400 }
    );
  }

  if (
    err instanceof AuthenticationError ||
    err instanceof AuthorizationError ||
    err instanceof ResourceNotFoundError ||
    err instanceof ValidationError ||
    err instanceof ConflictError ||
    err instanceof ConcurrencyConflictError ||
    err instanceof ApprovalExpiredError ||
    err instanceof DatabaseUnavailableError ||
    err instanceof StorageUnavailableError
  ) {
    return NextResponse.json(
      { ok: false, code: err.name, error: err.message },
      { status: err.statusCode }
    );
  }

  const rawMsg = err instanceof Error ? err.message : "Unexpected server error.";
  return NextResponse.json(
    { ok: false, code: "INTERNAL_ERROR", error: redactSecrets(rawMsg) },
    { status: 500 }
  );
}
