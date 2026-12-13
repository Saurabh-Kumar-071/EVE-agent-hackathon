import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

export const DEFAULT_OPENROUTER_FREE_MODEL = "openrouter/free";
export const DEFAULT_LOCAL_MONGO_URI = "mongodb://127.0.0.1:27017/truck_puzzle";

let envFilesLoaded = false;

function parseDotEnvContent(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const cleaned = trimmed.startsWith("export ")
      ? trimmed.slice(7).trim()
      : trimmed;
    const eqIndex = cleaned.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = cleaned.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = cleaned.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

/**
 * Ensures both `.env` and `.env.local` are loaded even when running outside Next.js
 * (e.g. `eve dev`, `eve build`, or `tsx` CLI scripts). Existing OS env vars take precedence.
 */
function loadDotEnvFilesIfNeeded(): void {
  if (envFilesLoaded || process.env.NODE_ENV === "test") return;
  envFilesLoaded = true;

  const cwd = process.cwd();
  const baseEnv: Record<string, string> = {};
  for (const filename of [".env", ".env.local"]) {
    const filePath = path.join(cwd, filename);
    try {
      if (fs.existsSync(filePath)) {
        Object.assign(baseEnv, parseDotEnvContent(fs.readFileSync(filePath, "utf8")));
      }
    } catch {
      // Ignore unreadable env files cleanly
    }
  }
  for (const [k, v] of Object.entries(baseEnv)) {
    if (process.env[k] === undefined || process.env[k] === "") {
      process.env[k] = v;
    }
  }
}

/**
 * Normalizes MongoDB connection URIs so Atlas/cluster strings omitting a database path
 * write into `truck_puzzle` cleanly instead of MongoDB's anonymous default `test` DB.
 */
export function normalizeMongoUri(
  rawUri: string,
  defaultDbName = "truck_puzzle"
): string {
  const trimmed = rawUri.trim();
  if (!trimmed) return `mongodb://127.0.0.1:27017/${defaultDbName}`;
  const nestedMongoMatch = trimmed.match(
    /^(mongodb(?:\+srv)?:\/\/[^/?]+)\/(?:mongodb(?:\+srv)?:\/\/.*)$/i
  );
  if (nestedMongoMatch) {
    return `${nestedMongoMatch[1]}/${defaultDbName}`;
  }
  const noDbMatch = trimmed.match(/^(mongodb(?:\+srv)?:\/\/[^/?]+)(\/?)(\?.*)?$/i);
  if (noDbMatch) {
    return `${noDbMatch[1]}/${defaultDbName}${noDbMatch[3] ?? ""}`;
  }
  return trimmed;
}

/**
 * Extracts a safe host/port label from a MongoDB URI without exposing credentials.
 */
export function getSafeMongoHost(rawUri: string): string {
  const withoutScheme = rawUri.trim().replace(/^mongodb(?:\+srv)?:\/\//i, "");
  const afterCreds = withoutScheme.includes("@")
    ? (withoutScheme.split("@").pop() ?? "")
    : withoutScheme;
  return afterCreds.split("/")[0]?.split("?")[0] || "localhost";
}

/**
 * Detects common copy-paste configuration mistakes in MONGODB_URI (e.g. unreplaced
 * Atlas `<db_password>` placeholders) before attempting network connections.
 */
export function getMongoUriConfigIssue(rawUri: string): string | null {
  const trimmed = rawUri.trim();
  if (!trimmed) {
    return "MONGODB_URI is empty. Configure local MongoDB or Atlas URI in .env.local.";
  }
  const credMatch = trimmed.match(/^mongodb(?:\+srv)?:\/\/([^:/?#]+):([^@/?#]+)@/i);
  if (credMatch) {
    const user = credMatch[1] ?? "";
    const pass = credMatch[2] ?? "";
    if (/<[^>]+>/.test(user) || /<[^>]+>/.test(pass)) {
      return "MONGODB_URI still contains an unreplaced '<db_password>' placeholder. Replace it with your actual MongoDB Atlas password (and remove any duplicate mongodb:// suffix), or set mongodb://127.0.0.1:27017/truck_puzzle for local MongoDB, then restart the server.";
    }
  }
  return null;
}

const envSchema = z.object({
  MONGODB_URI: z
    .string()
    .min(1)
    .default("mongodb://127.0.0.1:27017/truck_puzzle"),
  MONGODB_TEST_URI: z
    .string()
    .min(1)
    .default("mongodb://127.0.0.1:27017/truck_puzzle_test"),
  AUTH_JWT_SECRET: z
    .string()
    .min(16)
    .default("dev-only-insecure-secret-change-in-env-local"),
  AUTH_COOKIE_NAME: z.string().min(1).default("tp_session"),
  AI_GATEWAY_API_KEY: z.string().optional().default(""),
  OPEN_ROUTER_API_KEY: z.string().optional().default(""),
  OPENROUTER_API_KEY: z.string().optional().default(""),
  OPEN_ROUTER_MODEL: z.string().min(1).default(DEFAULT_OPENROUTER_FREE_MODEL),
  OPEN_ROUTER_ALLOW_PAID: z.string().optional().default(""),
  OPENAI_API_KEY: z.string().optional().default(""),
  ANTHROPIC_API_KEY: z.string().optional().default(""),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional().default(""),
  EVE_MODEL: z.string().min(1).default("openai/gpt-4o-mini"),
  UPLOAD_STORAGE_DIR: z
    .string()
    .min(1)
    .default(
      process.env.VERCEL === "1"
        ? path.join(os.tmpdir(), "truck-puzzle-uploads")
        : "./storage/uploads"
    ),
  MAX_UPLOAD_FILE_MB: z.coerce.number().positive().default(15),
  MAX_UPLOAD_BATCH_MB: z.coerce.number().positive().default(50),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().positive().default(60_000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().positive().default(120),
  APPROVAL_EXPIRY_HOURS: z.coerce.number().positive().default(48),
  WHATSAPP_ACCESS_TOKEN: z.string().optional().default(""),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional().default(""),
  WHATSAPP_VERIFY_TOKEN: z.string().optional().default(""),
  WHATSAPP_APP_SECRET: z.string().optional().default(""),
  TWILIO_ACCOUNT_SID: z.string().optional().default(""),
  TWILIO_AUTH_TOKEN: z.string().optional().default(""),
  TWILIO_PHONE_NUMBER: z.string().optional().default(""),
  NODE_ENV: z.string().default("development"),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (cachedEnv) return cachedEnv;
  loadDotEnvFilesIfNeeded();
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(
      `Invalid environment configuration: ${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`
    );
  }
  if (
    parsed.data.NODE_ENV === "production" &&
    parsed.data.AUTH_JWT_SECRET.startsWith("dev-only-")
  ) {
    throw new Error(
      "AUTH_JWT_SECRET must be set to a strong secret in production."
    );
  }
  const rawUploadDir = parsed.data.UPLOAD_STORAGE_DIR;
  const effectiveUploadDir =
    process.env.VERCEL === "1" && !path.isAbsolute(rawUploadDir)
      ? path.join(os.tmpdir(), "truck-puzzle-uploads")
      : rawUploadDir;
  cachedEnv = {
    ...parsed.data,
    UPLOAD_STORAGE_DIR: effectiveUploadDir,
    MONGODB_URI: normalizeMongoUri(parsed.data.MONGODB_URI, "truck_puzzle"),
    MONGODB_TEST_URI: normalizeMongoUri(
      parsed.data.MONGODB_TEST_URI,
      "truck_puzzle_test"
    ),
  };
  return cachedEnv;
}

export function isCustomMongoUriConfigured(): boolean {
  loadDotEnvFilesIfNeeded();
  const raw = process.env.MONGODB_URI?.trim();
  return Boolean(raw && raw.length > 0);
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}

export function hasConfiguredLlmProvider(env: AppEnv = getEnv()): boolean {
  return Boolean(
    env.AI_GATEWAY_API_KEY ||
      env.OPEN_ROUTER_API_KEY ||
      env.OPENROUTER_API_KEY ||
      env.OPENAI_API_KEY ||
      env.ANTHROPIC_API_KEY ||
      env.GOOGLE_GENERATIVE_AI_API_KEY
  );
}

/**
 * Resolve the OpenRouter model ID safely so zero-credit accounts never accidentally
 * route paid models from EVE_MODEL or an old .env.example default.
 */
export function resolveOpenRouterModelId(
  env: Record<string, string | undefined> = process.env
): string {
  const configured = env.OPEN_ROUTER_MODEL?.trim();
  if (!configured) {
    return DEFAULT_OPENROUTER_FREE_MODEL;
  }

  const allowPaid = env.OPEN_ROUTER_ALLOW_PAID === "1";
  const isFreeModel =
    configured === "openrouter/free" || configured.endsWith(":free");

  if (!isFreeModel && !allowPaid) {
    console.warn(
      `[openrouter] Ignoring paid OPEN_ROUTER_MODEL="${configured}" (set OPEN_ROUTER_ALLOW_PAID=1 to enable paid models). Falling back to "${DEFAULT_OPENROUTER_FREE_MODEL}".`
    );
    return DEFAULT_OPENROUTER_FREE_MODEL;
  }

  return configured;
}

/**
 * Redact known secret patterns before writing logs or error messages.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/(sk-[A-Za-z0-9_-]{12,})/g, "[REDACTED_API_KEY]")
    .replace(/(Bearer\s+[A-Za-z0-9._-]{12,})/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/(mongodb(?:\+srv)?:\/\/[^:\s]+:)([^@\s]+)(@)/gi, "$1[REDACTED]$3");
}
