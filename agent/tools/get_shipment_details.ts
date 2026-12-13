import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Retrieve authorized shipment details, assigned transporter, quotes, status history, damage reports, and linked invoices by shipmentCode, lrNumber, or destinationCity.",
  inputSchema: z.object({
    shipmentId: z
      .string()
      .optional()
      .describe("Internal shipment ID if explicitly provided."),
    shipmentCode: z
      .string()
      .optional()
      .describe(
        "Exact shipment code if provided. Omit this field if the user only provided an LR number or city."
      ),
    lrNumber: z
      .string()
      .optional()
      .describe("Lorry Receipt (LR) number if provided."),
    destinationCity: z
      .string()
      .optional()
      .describe("Destination city name if provided."),
  }),
  async execute(input, ctx) {
    const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
    const { getShipmentFullContext } = await import("@/services/shipment.service");

    const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
    const result = await getShipmentFullContext(auth, input);
    return JSON.parse(JSON.stringify(result));
  },
});
