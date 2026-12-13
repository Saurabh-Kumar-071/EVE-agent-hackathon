import mongoose from "mongoose";
import {
  getEnv,
  getMongoUriConfigIssue,
  getSafeMongoHost,
  isCustomMongoUriConfigured,
  normalizeMongoUri,
  redactSecrets,
} from "@/config/env";

interface GlobalMongooseCache {
  conn: typeof mongoose | null;
  promise: Promise<typeof mongoose> | null;
  uri: string | null;
}

const globalForMongoose = globalThis as unknown as {
  __truckPuzzleMongoose?: GlobalMongooseCache;
};

const cache: GlobalMongooseCache = globalForMongoose.__truckPuzzleMongoose ?? {
  conn: null,
  promise: null,
  uri: null,
};

globalForMongoose.__truckPuzzleMongoose = cache;

export class DatabaseUnavailableError extends Error {
  readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = "DatabaseUnavailableError";
  }
}

export async function connectToDatabase(
  overrideUri?: string
): Promise<typeof mongoose> {
  const env = getEnv();
  const rawTargetUri =
    overrideUri ??
    (env.NODE_ENV === "test" ? env.MONGODB_TEST_URI : env.MONGODB_URI);
  const configIssue = getMongoUriConfigIssue(rawTargetUri);
  if (configIssue) {
    throw new DatabaseUnavailableError(configIssue);
  }
  const targetUri = normalizeMongoUri(
    rawTargetUri,
    env.NODE_ENV === "test" ? "truck_puzzle_test" : "truck_puzzle"
  );

  if (cache.conn && cache.uri === targetUri && mongoose.connection.readyState === 1) {
    return cache.conn;
  }

  if (cache.promise && cache.uri === targetUri) {
    return cache.promise;
  }

  const previousUri = cache.uri;
  cache.uri = targetUri;
  const maxAttempts = 3;

  cache.promise = (async () => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        if (mongoose.connection.readyState !== 0 && previousUri !== targetUri) {
          await mongoose.disconnect();
        }
        const instance = await mongoose.connect(targetUri, {
          serverSelectionTimeoutMS: 5000,
          maxPoolSize: 10,
        });
        cache.conn = instance;
        return instance;
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 250 * attempt));
        }
      }
    }
    cache.promise = null;
    cache.conn = null;
    const msg =
      lastError instanceof Error ? redactSecrets(lastError.message) : "Unknown DB error";
    throw new DatabaseUnavailableError(
      `MongoDB is currently unavailable (${msg}). Please verify the database service and try again.`
    );
  })();

  return cache.promise;
}

export async function disconnectDatabase(): Promise<void> {
  cache.promise = null;
  cache.conn = null;
  cache.uri = null;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

export async function getDatabaseHealthStatus(): Promise<{
  connected: boolean;
  database: string;
  host: string;
  usingEnvUri: boolean;
}> {
  const env = getEnv();
  const rawTargetUri =
    env.NODE_ENV === "test" ? env.MONGODB_TEST_URI : env.MONGODB_URI;
  await connectToDatabase();
  const dbName = mongoose.connection.name || "truck_puzzle";
  const host = mongoose.connection.host || getSafeMongoHost(rawTargetUri);
  return {
    connected: mongoose.connection.readyState === 1,
    database: dbName,
    host,
    usingEnvUri: isCustomMongoUriConfigured(),
  };
}
