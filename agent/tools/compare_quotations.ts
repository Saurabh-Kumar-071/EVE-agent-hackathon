import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Deterministically calculate and compare freight quotations for a shipment, accounting for minimum chargeable weight, minimum flat charges, missing extras (like door delivery), GST, and delivery deadline feasibility.",
  inputSchema: z.object({
    shipmentId: z
      .string()
      .optional()
      .describe("Internal shipment ID if explicitly provided."),
    shipmentCode: z
      .string()
      .optional()
      .describe(
        "Exact shipment code if provided. Omit this field if the user only named a destination city."
      ),
    destinationCity: z
      .string()
      .optional()
      .describe("Destination city name if provided."),
    strictDeadline: z.boolean().optional(),
  }),
  async execute(input, ctx) {
    const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
    const { compareAndRecommendForShipment } = await import(
      "@/services/shipment.service"
    );

    const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
    const result = await compareAndRecommendForShipment(
      auth,
      {
        shipmentId: input.shipmentId,
        shipmentCode: input.shipmentCode,
        destinationCity: input.destinationCity,
      },
      input.strictDeadline ?? false
    );
    if (result.status !== "FOUND") return result;
    return JSON.parse(
      JSON.stringify({
        shipment: result.shipment,
        comparison: result.comparison,
      })
    );
  },
});
