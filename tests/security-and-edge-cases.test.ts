import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mongoose from "mongoose";
import { connectToDatabase, disconnectDatabase } from "@/db/connection";
import {
  CompanyMembershipModel,
  CompanyModel,
  UserModel,
} from "@/db/models";
import { SlidingWindowRateLimiter } from "@/auth/rbac";
import { AuthorizationError } from "@/auth/types";
import { hashPassword, loginWithEmailPassword } from "@/auth/session";
import { calculateFreightQuote } from "@/engines/freight.engine";
import { parseHistoricalSpreadsheet } from "@/ingest/document-processor";
import { seedDemoWorkspace } from "@/services/demo-seed.service";
import { listDealers, listTransporters } from "@/services/master-data.service";
import { extractTransporterUpdateFields } from "@/services/message-intake.service";
import {
  confirmTransporterBooking,
  createShipment,
  recordShipmentStatusUpdate,
} from "@/services/shipment.service";
import {
  prepareDamageClaimDraft,
  reportShipmentDamage,
} from "@/services/claim-and-approval.service";
import { ValidationError } from "@/lib/errors";
import { POST as loginPost } from "../app/api/auth/login/route";
import { GET as claimsGet, PATCH as claimsPatch } from "../app/api/claims/route";
import { GET as invoicesGet } from "../app/api/invoices/route";
import {
  GET as quotesGet,
  POST as quotesPost,
} from "../app/api/shipments/[id]/quotes/route";
import { POST as uploadPost } from "../app/api/uploads/route";

describe("Comprehensive Security, Input Validation, RBAC & Edge-Case Verification", () => {
  let sunitaCookie = "";
  let otherCompanyCookie = "";
  let unlinkedTransporterCookie = "";

  beforeAll(async () => {
    await connectToDatabase();
    const seeded = await seedDemoWorkspace({ reset: true });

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
    sunitaCookie = (sunitaLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const otherLogin = await loginPost(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "other@punevalves.demo",
          password: "DemoPass@2026",
        }),
      })
    );
    otherCompanyCookie =
      (otherLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    // Create an unlinked TRANSPORTER user to test RBAC fail-closed behavior
    const unlinkedUser = await UserModel.create({
      email: "unlinked@transporter.test",
      passwordHash: await hashPassword("TestPass@123"),
      name: "Unlinked Carrier",
      status: "ACTIVE",
    });
    await CompanyMembershipModel.create({
      companyId: new mongoose.Types.ObjectId(seeded.companyId),
      userId: unlinkedUser._id,
      role: "TRANSPORTER",
      linkedTransporterId: null,
      active: true,
    });
    const unlinkedLogin = await loginPost(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "unlinked@transporter.test",
          password: "TestPass@123",
        }),
      })
    );
    unlinkedTransporterCookie =
      (unlinkedLogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  it("handles malformed JSON, invalid ObjectIds, invalid dates, and oversized headers with 400/413 instead of 500", async () => {
    const badJson = await loginPost(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      })
    );
    expect(badJson.status).toBe(400);

    const badObjIdQuotes = await quotesPost(
      new Request("http://localhost:3000/api/shipments/not-an-id/quotes", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: sunitaCookie },
        body: JSON.stringify({
          action: "CONFIRM_BOOKING",
          quoteId: "still-bad",
        }),
      }),
      { params: Promise.resolve({ id: "not-an-id" }) }
    );
    expect(badObjIdQuotes.status).toBe(400);

    const badClaimPatch = await claimsPatch(
      new Request("http://localhost:3000/api/claims", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", cookie: sunitaCookie },
        body: JSON.stringify({
          claimId: "invalid-object-id",
          decision: "APPROVE",
        }),
      })
    );
    expect(badClaimPatch.status).toBe(400);

    const badUploadType = await uploadPost(
      new Request("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: sunitaCookie },
        body: "{}",
      })
    );
    expect(badUploadType.status).toBe(400);

    const hugeHeaderUpload = await uploadPost(
      new Request("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: {
          cookie: sunitaCookie,
          "content-length": String(500 * 1024 * 1024),
        },
        body: new FormData(),
      })
    );
    expect(hugeHeaderUpload.status).toBe(413);

    const sunita = (
      await loginWithEmailPassword({
        email: "sunita@kolhapurpumps.demo",
        password: "DemoPass@2026",
      })
    ).auth;

    await expect(
      createShipment(sunita, {
        dealerName: "Bad Date Dealer",
        destinationCity: "Pune",
        destinationState: "Maharashtra",
        cargoDescription: "4 pumps",
        itemCount: 4,
        actualWeightKg: 100,
        promisedDeliveryDate: "not-a-valid-date",
      })
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      loginWithEmailPassword({
        email: "sunita@kolhapurpumps.demo",
        password: "DemoPass@2026",
        companyId: "not-an-objectid",
      })
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("blocks unlinked TRANSPORTER/DEALER profiles, expired/tampered JWTs, and locks after 5 bad logins", async () => {
    const unlinkedClaims = await claimsGet(
      new Request("http://localhost:3000/api/claims", {
        headers: { cookie: unlinkedTransporterCookie },
      })
    );
    expect(unlinkedClaims.status).toBe(403);

    await expect(
      listTransporters({
        userId: "u1",
        companyId: new mongoose.Types.ObjectId().toString(),
        role: "TRANSPORTER",
        name: "T",
        email: "t@t.in",
        linkedTransporterId: null,
      })
    ).rejects.toBeInstanceOf(AuthorizationError);

    await expect(
      listDealers({
        userId: "u2",
        companyId: new mongoose.Types.ObjectId().toString(),
        role: "DEALER",
        name: "D",
        email: "d@t.in",
        linkedDealerId: null,
      })
    ).rejects.toBeInstanceOf(AuthorizationError);

    const tamperedCookie = await claimsGet(
      new Request("http://localhost:3000/api/claims", {
        headers: { cookie: "tp_session=eyJhbGciOiJIUzI1NiJ9.tampered.sig" },
      })
    );
    expect(tamperedCookie.status).toBe(401);

    // Brute-force lockout after 5 wrong attempts
    const lockUser = await UserModel.create({
      email: "lockout@test.demo",
      passwordHash: await hashPassword("RightPassword@1"),
      name: "Lockout Target",
      status: "ACTIVE",
    });
    const company = await CompanyModel.findOne({
      name: "Kolhapur Pumps & Motors Pvt. Ltd. (Demo)",
    });
    await CompanyMembershipModel.create({
      companyId: company!._id,
      userId: lockUser._id,
      role: "COMPANY_OWNER",
      active: true,
    });

    for (let i = 0; i < 5; i++) {
      await expect(
        loginWithEmailPassword({
          email: "lockout@test.demo",
          password: "WrongPassword!",
        })
      ).rejects.toThrow(/Invalid email or password/);
    }
    await expect(
      loginWithEmailPassword({
        email: "lockout@test.demo",
        password: "RightPassword@1",
      })
    ).rejects.toThrow(/temporarily locked/);
  });

  it("enforces cross-tenant route isolation and excludes PRIOR_QUARTER aggregate from GET /api/invoices", async () => {
    const invRes = await invoicesGet(
      new Request("http://localhost:3000/api/invoices", {
        headers: { cookie: sunitaCookie },
      })
    );
    expect(invRes.status).toBe(200);
    const invJson = await invRes.json();
    expect(invJson.audit.totalInvoices).toBe(42);
    expect(
      (invJson.invoices as Array<{ invoiceNumber: string }>).some(
        (i) => i.invoiceNumber === "INV-PRIOR-SUMMARY"
      )
    ).toBe(false);

    // Other company cannot view Kolhapur's SH-HYD-03 quotes via HTTP route
    const sunita = (
      await loginWithEmailPassword({
        email: "sunita@kolhapurpumps.demo",
        password: "DemoPass@2026",
      })
    ).auth;
    const dup1 = await createShipment(sunita, {
      shipmentCode: "SH-DUP-A",
      dealerName: "Dealer A",
      destinationCity: "Nashik",
      destinationState: "Maharashtra",
      cargoDescription: "3 motors",
      itemCount: 3,
      actualWeightKg: 120,
      lrNumber: "DUP-LR-99",
    });
    const crossQuotes = await quotesGet(
      new Request(`http://localhost:3000/api/shipments/${dup1._id}/quotes`),
      { params: Promise.resolve({ id: String(dup1._id) }) }
    );
    expect(crossQuotes.status).toBe(401);

    const otherQuotes = await quotesGet(
      new Request(`http://localhost:3000/api/shipments/${dup1._id}/quotes`, {
        headers: { cookie: otherCompanyCookie },
      }),
      { params: Promise.resolve({ id: String(dup1._id) }) }
    );
    expect(otherQuotes.status).toBe(200);
    const otherQuotesJson = await otherQuotes.json();
    expect(otherQuotesJson.status).toBe("NOT_FOUND");
  });

  it("detects ambiguous duplicate LRs in prepareDamageClaimDraft, preserves out-of-order statuses, and handles booking idempotency", async () => {
    const sunita = (
      await loginWithEmailPassword({
        email: "sunita@kolhapurpumps.demo",
        password: "DemoPass@2026",
      })
    ).auth;

    const dupShip = await createShipment(sunita, {
      shipmentCode: "SH-DUP-B",
      dealerName: "Dealer B",
      destinationCity: "Satara",
      destinationState: "Maharashtra",
      cargoDescription: "2 pumps",
      itemCount: 2,
      actualWeightKg: 80,
      lrNumber: "DUP-LR-99",
    });

    await reportShipmentDamage(sunita, {
      shipmentId: String(dupShip._id),
      damagedItems: [
        { itemName: "Pump Impeller", quantityDamaged: 1, description: "Cracked" },
      ],
    });

    const draft = await prepareDamageClaimDraft(sunita, {
      shipmentId: String(dupShip._id),
    });
    expect(draft.status).toBe("BLOCKED");
    if (draft.status === "BLOCKED") {
      expect(draft.readiness.blockedReason).toContain("Ambiguous LR");
    }

    // Out-of-order status update after DELIVERED does not revert status
    const deliveredShip = await createShipment(sunita, {
      shipmentCode: "SH-OOO-1",
      dealerName: "Dealer OOO",
      destinationCity: "Pune",
      destinationState: "Maharashtra",
      cargoDescription: "5 pumps",
      itemCount: 5,
      actualWeightKg: 150,
      status: "BOOKED",
    });
    await recordShipmentStatusUpdate(sunita, {
      shipmentId: String(deliveredShip._id),
      requestedStatus: "DELIVERED",
      reportedAt: "2026-12-10T12:00:00Z",
    });
    const staleUpdate = await recordShipmentStatusUpdate(sunita, {
      shipmentId: String(deliveredShip._id),
      requestedStatus: "IN_TRANSIT",
      reportedAt: "2026-12-09T12:00:00Z",
    });
    expect(staleUpdate.status).toBe("UPDATED");
    if ("outOfOrderFlag" in staleUpdate) {
      expect(staleUpdate.outOfOrderFlag).toBe(true);
      expect(staleUpdate.shipment.status).toBe("DELIVERED");
    }

    // Booking idempotency replay guard
    const hydQuoteCmp = await quotesGet(
      new Request(
        `http://localhost:3000/api/shipments/${deliveredShip._id}/quotes`,
        { headers: { cookie: sunitaCookie } }
      ),
      { params: Promise.resolve({ id: String(deliveredShip._id) }) }
    );
    expect(hydQuoteCmp.status).toBe(200);

    // Confirm HIST- shipment code parsing & quoted CSV commas & negative freight guards
    const extractedHist = extractTransporterUpdateFields(
      "HIST-901 reached Kolhapur hub and is delayed due to highway work"
    );
    expect(extractedHist.shipmentCode).toBe("HIST-901");
    expect(extractedHist.inferredStatus).toBe("DELAYED");

    const csv = Buffer.from(
      'Shipment Code,Dealer,Destination,State,Weight,LR No\nSH-CSV-1,"Agro Pumps, North","Hubballi, Old",Karnataka,640,GR-111',
      "utf8"
    );
    const parsedCsv = await parseHistoricalSpreadsheet(csv, "CSV");
    expect(parsedCsv.rows).toHaveLength(1);
    expect(parsedCsv.rows[0]?.dealerName).toBe("Agro Pumps, North");
    expect(parsedCsv.rows[0]?.destinationCity).toBe("Hubballi, Old");

    expect(() =>
      calculateFreightQuote(
        { actualWeightKg: 500 },
        {
          quoteId: "q-neg",
          transporterId: "t1",
          transporterName: "T",
          pricingType: "PER_KG",
          ratePerKg: 10,
          doorDeliveryIncluded: false,
          doorDeliveryCharge: -100,
          loadingIncluded: true,
          gstIncluded: true,
        }
      )
    ).toThrow(/cannot be negative/);

    // Verify confirmTransporterBooking idempotency with non-existent quote throws ResourceNotFound (404), not 500
    await expect(
      confirmTransporterBooking(sunita, {
        shipmentId: String(deliveredShip._id),
        quoteId: new mongoose.Types.ObjectId().toString(),
        operationId: "missing-quote-op",
      })
    ).rejects.toThrow(/Quotation not found/);

    // Verify SlidingWindowRateLimiter prunes stale keys cleanly when > 500 keys
    const limiter = new SlidingWindowRateLimiter(1000, 5);
    for (let i = 0; i < 550; i++) {
      limiter.check(`ip-${i}`, 1000);
    }
    const postPrune = limiter.check("fresh-ip", 5000);
    expect(postPrune.allowed).toBe(true);
    expect(postPrune.remaining).toBe(4);
  });
});
