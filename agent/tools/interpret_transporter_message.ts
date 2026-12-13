import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Interpret an authorized transporter or dispatch status message (e.g., WhatsApp pickup/delay text), validate sender assignment, check state transitions, and record the shipment update or ask for missing fields.",
  inputSchema: z.object({
    rawMessage: z.string().min(1),
    reportedAt: z.string().optional(),
    idempotencyKey: z.string().optional(),
  }),
  async execute(input, ctx) {
    const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
    const { processInboundTransporterMessage } = await import(
      "@/services/message-intake.service"
    );

    const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
    const outcome = await processInboundTransporterMessage(auth, input);
    return JSON.parse(JSON.stringify(outcome));
  },
});
