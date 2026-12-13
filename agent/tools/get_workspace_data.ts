import { defineTool } from "eve/tools";
import mongoose from "mongoose";
import { z } from "zod";

export default defineTool({
  description:
    "Retrieve authorized workspace records stored in the backend database: dealers, transporters, route lanes, shipments, damage claims/reports, and (for Managers/Owners) team accounts. Always use this tool when the user asks about dealers, transporters, carriers, routes, shipments, claims, or workspace directory data.",
  inputSchema: z.object({
    topic: z
      .enum([
        "ALL",
        "DEALERS",
        "TRANSPORTERS",
        "LANES",
        "SHIPMENTS",
        "CLAIMS",
        "TEAM",
      ])
      .optional()
      .describe("Filter which operational entity group to return (default ALL)."),
    search: z
      .string()
      .optional()
      .describe("Optional name, city, phone, code, or email filter."),
  }),
  async execute(input, ctx) {
    const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
    const { buildShipmentScopeFilter } = await import("@/auth/rbac");
    const { connectToDatabase } = await import("@/db/connection");
    const { ClaimModel, DamageReportModel } = await import("@/db/models");
    const {
      listDealers,
      listRouteLanes,
      listTransporters,
    } = await import("@/services/master-data.service");
    const { listShipments } = await import("@/services/shipment.service");
    const { listCompanyTeamMembers } = await import("@/services/team.service");

    const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
    const topic = input.topic ?? "ALL";
    const search = input.search?.trim().toLowerCase() ?? "";

    const matchesSearch = (obj: unknown) =>
      !search || JSON.stringify(obj).toLowerCase().includes(search);

    const payload: Record<string, unknown> = {
      viewerRole: auth.role,
      topic,
    };

    if (
      (topic === "ALL" || topic === "DEALERS") &&
      (auth.role === "DISPATCH_MANAGER" ||
        auth.role === "COMPANY_OWNER" ||
        auth.role === "DEALER")
    ) {
      const dealers = await listDealers(auth);
      payload.dealers = dealers.filter(matchesSearch);
    }

    if (
      (topic === "ALL" || topic === "TRANSPORTERS") &&
      (auth.role === "DISPATCH_MANAGER" ||
        auth.role === "COMPANY_OWNER" ||
        auth.role === "TRANSPORTER")
    ) {
      const transporters = await listTransporters(auth);
      payload.transporters = transporters.filter(matchesSearch);
    }

    if (
      (topic === "ALL" || topic === "LANES") &&
      (auth.role === "DISPATCH_MANAGER" ||
        auth.role === "COMPANY_OWNER" ||
        auth.role === "TRANSPORTER")
    ) {
      const lanes = await listRouteLanes(auth);
      payload.routeLanes = lanes.filter(matchesSearch);
    }

    if (topic === "ALL" || topic === "SHIPMENTS") {
      const shipments = await listShipments(auth);
      payload.shipments = shipments.filter(matchesSearch);
    }

    if (topic === "ALL" || topic === "CLAIMS") {
      await connectToDatabase();
      const companyObjId = new mongoose.Types.ObjectId(auth.companyId);
      if (auth.role === "DEALER") {
        buildShipmentScopeFilter(auth);
        const reports = await DamageReportModel.find({
          companyId: companyObjId,
          reportedByUserId: new mongoose.Types.ObjectId(auth.userId),
        })
          .sort({ createdAt: -1 })
          .lean();
        payload.claims = [];
        payload.damageReports = reports.filter(matchesSearch);
      } else {
        const claimFilter: Record<string, unknown> = { companyId: companyObjId };
        if (auth.role === "TRANSPORTER") {
          const scope = buildShipmentScopeFilter(auth);
          claimFilter.transporterId = scope.assignedTransporterId;
        }
        const [claims, reports] = await Promise.all([
          ClaimModel.find(claimFilter).sort({ createdAt: -1 }).lean(),
          auth.role === "TRANSPORTER"
            ? Promise.resolve([])
            : DamageReportModel.find({ companyId: companyObjId })
                .sort({ createdAt: -1 })
                .lean(),
        ]);
        payload.claims = claims.filter(matchesSearch);
        payload.damageReports = reports.filter(matchesSearch);
      }
    }

    if (
      (topic === "ALL" ||
        topic === "TEAM" ||
        topic === "DEALERS" ||
        topic === "TRANSPORTERS") &&
      (auth.role === "DISPATCH_MANAGER" || auth.role === "COMPANY_OWNER")
    ) {
      const team = await listCompanyTeamMembers(auth);
      const scopedTeam =
        topic === "DEALERS"
          ? team.filter((m) => m.role === "DEALER")
          : topic === "TRANSPORTERS"
            ? team.filter((m) => m.role === "TRANSPORTER")
            : team;
      payload.teamAccounts = scopedTeam.filter(matchesSearch);
    }

    return JSON.parse(JSON.stringify(payload));
  },
});
