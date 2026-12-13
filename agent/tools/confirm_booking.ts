import { defineWorkflowTool, type WorkflowStepToolContext } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";

export default defineWorkflowTool({
  description:
    "Confirm and book a selected transporter quotation for a shipment after explicit Dispatch Manager approval.",
  inputSchema: z.object({
    shipmentId: z.string().min(1),
    quoteId: z.string().min(1),
    lrNumber: z.string().optional(),
    promisedDeliveryDate: z.string().optional(),
  }),
  approval: {
    request: always(),
    response: ({ response }) => {
      const role = response.principal.attributes?.role;
      const isAllowed =
        role === "DISPATCH_MANAGER" ||
        response.principal.principalType === "local-dev";
      return isAllowed
        ? { status: "allowed" }
        : {
            status: "rejected",
            reason: "Only an authorized Dispatch Manager can confirm bookings.",
          };
    },
  },
  async execute(input, ctx) {
    "use workflow";
    const answer = await ctx.ask({
      title: `Confirm transporter booking for shipment ${input.shipmentId}?`,
      prompt: `Assign quote ${input.quoteId}${input.lrNumber ? ` with LR ${input.lrNumber}` : ""}.`,
      display: "confirmation",
      options: [
        { id: "confirm", label: "Confirm Booking", style: "primary" },
        { id: "cancel", label: "Cancel", style: "danger" },
      ],
    });

    if (answer.status !== "answered" || answer.optionId !== "confirm") {
      return { status: "CANCELLED_BY_MANAGER" };
    }

    return await executeBookingStep(input, ctx);
  },
});

async function executeBookingStep(
  input: {
    shipmentId: string;
    quoteId: string;
    lrNumber?: string;
    promisedDeliveryDate?: string;
  },
  ctx: WorkflowStepToolContext
) {
  "use step";
  const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
  const { confirmTransporterBooking } = await import(
    "@/services/shipment.service"
  );
  const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
  const res = await confirmTransporterBooking(auth, {
    ...input,
    operationId: `booking-${input.shipmentId}-${input.quoteId}-${ctx.callId}`,
  });
  return JSON.parse(JSON.stringify(res));
}
