import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectToDatabase, disconnectDatabase } from "@/db/connection";
import { seedDemoWorkspace } from "@/services/demo-seed.service";
import { POST as registerPost } from "../app/api/auth/register/route";
import { POST as loginPost } from "../app/api/auth/login/route";
import { POST as masterPost, GET as masterGet } from "../app/api/master-data/route";
import { POST as shipmentsPost, GET as shipmentsGet } from "../app/api/shipments/route";
import { POST as uploadPost } from "../app/api/uploads/route";
import { GET as invoicesGet } from "../app/api/invoices/route";
import { POST as claimsPost, PATCH as claimsPatch } from "../app/api/claims/route";
import compareQuotationsTool from "../agent/tools/compare_quotations";
import getOverdueTool from "../agent/tools/get_overdue_shipments";
import auditInvoicesTool from "../agent/tools/audit_invoices";
import { resolveAuthFromEveContext } from "@/auth/eve-context";
import { AuthorizationError } from "@/auth/types";

describe("Next.js API Routes + EVE Tools Security & End-to-End Flow", () => {
  beforeAll(async () => {
    await connectToDatabase();
    await seedDemoWorkspace({ reset: true });
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  it("blocks unauthenticated API requests with 401 and allows registered manager to feed custom state/shipments", async () => {
    const unauthShipments = await shipmentsGet(
      new Request("http://localhost:3000/api/shipments")
    );
    expect(unauthShipments.status).toBe(401);

    const regRes = await registerPost(
      new Request("http://localhost:3000/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyName: "Nashik Motors Mfg",
          originCity: "Nashik",
          originState: "Maharashtra",
          managerName: "Priya Joshi",
          email: "priya@nashikmotors.in",
          password: "SecurePassword@9",
        }),
      })
    );
    expect(regRes.status).toBe(201);
    const setCookie = regRes.headers.get("set-cookie") ?? "";
    const cookieHeader = setCookie.split(";")[0] ?? "";
    expect(cookieHeader).toContain("tp_session=");

    // Feed custom destination state (Rajasthan) dynamically
    const laneRes = await masterPost(
      new Request("http://localhost:3000/api/master-data", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: cookieHeader,
        },
        body: JSON.stringify({
          kind: "ROUTE_LANE",
          originCity: "Nashik",
          originState: "Maharashtra",
          destinationCity: "Jaipur",
          destinationState: "Rajasthan",
          standardTransitDays: 4,
        }),
      })
    );
    expect(laneRes.status).toBe(201);

    const masterDataRes = await masterGet(
      new Request("http://localhost:3000/api/master-data", {
        headers: { cookie: cookieHeader },
      })
    );
    const masterJson = await masterDataRes.json();
    expect(masterJson.lanes[0]?.destinationState).toBe("Rajasthan");

    // Create shipment in Nashik company
    const shipCreate = await shipmentsPost(
      new Request("http://localhost:3000/api/shipments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: cookieHeader,
        },
        body: JSON.stringify({
          dealerName: "Pink City Pumps",
          destinationCity: "Jaipur",
          destinationState: "Rajasthan",
          cargoDescription: "15 borewell motors",
          itemCount: 15,
          actualWeightKg: 540,
        }),
      })
    );
    expect(shipCreate.status).toBe(201);
  });

  it("enforces HTTP 400 on spoofed .exe uploads and HTTP 403 on cross-role invoice/claim endpoints", async () => {
    const dealerLogin = await loginPost(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "surat@dealer.demo",
          password: "DemoPass@2026",
        }),
      })
    );
    const dealerCookie = (dealerLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    // Dealer blocked from /api/invoices
    const dealerInv = await invoicesGet(
      new Request("http://localhost:3000/api/invoices", {
        headers: { cookie: dealerCookie },
      })
    );
    expect(dealerInv.status).toBe(403);

    // Sunita uploads spoofed .exe disguised as .pdf -> 400
    const sunitaLogin = await loginPost(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "sunita@kolhapurpumps.demo",
          password: "DemoPass@2026",
        }),
      })
    );
    const sunitaData = await sunitaLogin.json();
    const sunitaCookie = (sunitaLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const fd = new FormData();
    fd.append("docType", "INVOICE_PDF");
    fd.append(
      "file",
      new File([Buffer.from("MZ\x90\x00evil")], "invoice.pdf", {
        type: "application/pdf",
      })
    );
    const uploadRes = await uploadPost(
      new Request("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: { cookie: sunitaCookie },
        body: fd,
      })
    );
    expect(uploadRes.status).toBe(400);
    const uploadJson = await uploadRes.json();
    expect(uploadJson.error.code).toBe("EXECUTABLE_BLOCKED");

    // Verify EVE tools run cleanly under Sunita's verified EVE principal and reject dealer on invoice audit
    const sunitaPrincipal = {
      authenticator: "app",
      principalId: sunitaData.user.userId,
      principalType: "user" as const,
      attributes: {
        companyId: sunitaData.user.companyId,
        role: sunitaData.user.role,
      },
    };
    const fakeCtx = (principal: typeof sunitaPrincipal) =>
      ({
        session: {
          id: "sess-test",
          turn: { id: "turn-1", sequence: 1 },
          auth: { current: principal, initiator: principal },
        },
      }) as unknown as Parameters<typeof compareQuotationsTool.execute>[1];

    const hydToolOut = (await compareQuotationsTool.execute(
      { shipmentCode: "SH-HYD-03" },
      fakeCtx(sunitaPrincipal)
    )) as { comparison: { completeQuotes: Array<{ postGstKnownTotal: number }> } };
    expect(hydToolOut.comparison.completeQuotes[0]?.postGstKnownTotal).toBe(8100);

    // Free models sometimes guess descriptive shipmentCode alongside destinationCity
    const hydFallbackOut = (await compareQuotationsTool.execute(
      {
        shipmentCode: "Hyderabad 25 pumps (900 kg)",
        destinationCity: "Hyderabad",
      },
      fakeCtx(sunitaPrincipal)
    )) as { comparison: { completeQuotes: Array<{ postGstKnownTotal: number }> } };
    expect(hydFallbackOut.comparison.completeQuotes[0]?.postGstKnownTotal).toBe(8100);

    const overdueOut = (await getOverdueTool.execute(
      {},
      fakeCtx(sunitaPrincipal)
    )) as { overdue: Array<{ lrNumber: string }> };
    expect(overdueOut.overdue.some((o) => o.lrNumber === "GR-4471")).toBe(true);

    const auditOut = (await auditInvoicesTool.execute(
      { billingPeriod: "LAST_QUARTER", previousPeriod: "PRIOR_QUARTER" },
      fakeCtx(sunitaPrincipal)
    )) as { totalInvoices: number };
    expect(auditOut.totalInvoices).toBe(42);

    const defaultAuditOut = (await auditInvoicesTool.execute(
      {},
      fakeCtx(sunitaPrincipal)
    )) as { totalInvoices: number };
    expect(defaultAuditOut.totalInvoices).toBe(42);

    // Dealer EVE principal blocked by backend service inside EVE context
    const dealerMe = await loginPost(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "surat@dealer.demo",
          password: "DemoPass@2026",
        }),
      })
    );
    const dealerJson = await dealerMe.json();
    const dealerPrincipal = {
      authenticator: "app",
      principalId: dealerJson.user.userId,
      principalType: "user" as const,
      attributes: {
        companyId: dealerJson.user.companyId,
        role: dealerJson.user.role,
      },
    };
    await expect(
      auditInvoicesTool.execute({}, fakeCtx(dealerPrincipal))
    ).rejects.toBeInstanceOf(AuthorizationError);

    // Also verify Sunita can prepare & reject a claim via HTTP API and dealer cannot approve
    const prepRes = await claimsPost(
      new Request("http://localhost:3000/api/claims", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: sunitaCookie },
        body: JSON.stringify({ action: "PREPARE_DRAFT", shipmentCode: "SH-SUR-02" }),
      })
    );
    expect(prepRes.status).toBe(201);
    const prepJson = await prepRes.json();

    const dealerApproveAttempt = await claimsPatch(
      new Request("http://localhost:3000/api/claims", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", cookie: dealerCookie },
        body: JSON.stringify({
          claimId: prepJson.claim._id,
          decision: "APPROVE",
        }),
      })
    );
    expect(dealerApproveAttempt.status).toBe(403);

    // Confirm resolveAuthFromEveContext rejects null principal
    await expect(resolveAuthFromEveContext(null)).rejects.toThrow();
  });
});
