import { NextResponse } from "next/server";
import {
  getEnv,
  getSafeMongoHost,
  hasConfiguredLlmProvider,
  redactSecrets,
} from "@/config/env";
import { getDatabaseHealthStatus } from "@/db/connection";

export async function GET() {
  try {
    const db = await getDatabaseHealthStatus();
    return NextResponse.json(
      {
        ok: db.connected,
        mongodb: db,
        llmConfigured: hasConfiguredLlmProvider(),
      },
      {
        status: db.connected ? 200 : 503,
        headers: { "cache-control": "no-store" },
      }
    );
  } catch (err) {
    const rawMsg =
      err instanceof Error ? err.message : "Database health check failed.";
    let host = "unknown";
    try {
      const env = getEnv();
      const targetUri =
        env.NODE_ENV === "test" ? env.MONGODB_TEST_URI : env.MONGODB_URI;
      host = getSafeMongoHost(targetUri);
    } catch {
      // ignore env parsing failure while reporting health failure
    }
    return NextResponse.json(
      {
        ok: false,
        mongodb: { connected: false, host },
        error: redactSecrets(rawMsg),
      },
      {
        status: 503,
        headers: { "cache-control": "no-store" },
      }
    );
  }
}
