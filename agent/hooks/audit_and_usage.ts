import { defineHook } from "eve/hooks";

export default defineHook({
  events: {
    async "session.started"(_event, ctx) {
      try {
        const companyId = ctx.session.auth.current?.attributes?.companyId;
        if (typeof companyId !== "string") return;
        const { connectToDatabase } = await import("@/db/connection");
        const { recordAuditLog } = await import("@/db/optimistic");
        await connectToDatabase();
        await recordAuditLog({
          companyId,
          actorUserId: ctx.session.auth.current?.principalId ?? null,
          actorRole: String(ctx.session.auth.current?.attributes?.role ?? "SYSTEM"),
          action: "EVE_SESSION_STARTED",
          resourceType: "EveSession",
          resourceId: ctx.session.id,
          metadata: { idempotencyKey: ctx.occurrence.idempotencyKey },
        });
      } catch (err) {
        console.warn("Non-fatal audit hook warning (session.started):", err);
      }
    },
    async "call.settled"(event, ctx) {
      try {
        const companyId = ctx.session.auth.current?.attributes?.companyId;
        if (typeof companyId !== "string") return;
        const { connectToDatabase } = await import("@/db/connection");
        const { recordAuditLog } = await import("@/db/optimistic");
        await connectToDatabase();
        await recordAuditLog({
          companyId,
          actorUserId: ctx.session.auth.current?.principalId ?? null,
          actorRole: String(ctx.session.auth.current?.attributes?.role ?? "SYSTEM"),
          action: "EVE_TOOL_SETTLED",
          resourceType: "EveToolCall",
          resourceId: event.data.callId,
          metadata: {
            sessionId: ctx.session.id,
            outcome: event.data.outcome,
            idempotencyKey: ctx.occurrence.idempotencyKey,
          },
        });
      } catch (err) {
        console.warn("Non-fatal audit hook warning (call.settled):", err);
      }
    },
    async "turn.settled"(event, ctx) {
      try {
        const companyId = ctx.session.auth.current?.attributes?.companyId;
        if (typeof companyId !== "string") return;
        const { connectToDatabase } = await import("@/db/connection");
        const { recordAuditLog } = await import("@/db/optimistic");
        await connectToDatabase();
        await recordAuditLog({
          companyId,
          actorUserId: ctx.session.auth.current?.principalId ?? null,
          actorRole: String(ctx.session.auth.current?.attributes?.role ?? "SYSTEM"),
          action: "EVE_TURN_SETTLED",
          resourceType: "EveTurn",
          resourceId: event.data.turnId,
          metadata: {
            sessionId: ctx.session.id,
            outcome: event.data.outcome,
          },
        });
      } catch (err) {
        console.warn("Non-fatal audit hook warning (turn.settled):", err);
      }
    },
  },
});
