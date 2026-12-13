import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "List all open shipments past their promised delivery date, shipments missing a promised delivery date, and shipments currently on schedule for the authorized user.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
    const { getOverdueAndAttentionShipments } = await import(
      "@/services/shipment.service"
    );

    const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
    const result = await getOverdueAndAttentionShipments(auth);
    return JSON.parse(JSON.stringify(result));
  },
});
