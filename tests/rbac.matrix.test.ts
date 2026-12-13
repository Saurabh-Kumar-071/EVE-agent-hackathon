import { beforeAll, describe, expect, it } from "vitest";
import mongoose from "mongoose";
import { SignJWT } from "jose";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { connectToDatabase } from "@/db/connection";
import {
  ClaimModel,
  CompanyMembershipModel,
  CompanyModel,
  DealerModel,
  InvoiceModel,
  ShipmentModel,
  TransporterModel,
  UserModel,
} from "@/db/models";
import { hashPassword, signAuthToken, verifyAuthToken } from "@/auth/session";
import { resolveAuthFromEveContext } from "@/auth/eve-context";
import {
  getEnv,
  getMongoUriConfigIssue,
  normalizeMongoUri,
} from "@/config/env";

import { GET as healthGET } from "../app/api/health/route";
import { POST as loginPOST } from "../app/api/auth/login/route";
import { GET as meGET } from "../app/api/auth/me/route";
import { POST as logoutPOST } from "../app/api/auth/logout/route";
import { POST as registerPOST } from "../app/api/auth/register/route";
import { POST as joinPOST } from "../app/api/auth/join/route";
import {
  GET as teamGET,
  POST as teamPOST,
  PATCH as teamPATCH,
} from "../app/api/team/route";
import { POST as demoSeedPOST } from "../app/api/demo-seed/route";
import {
  GET as masterDataGET,
  POST as masterDataPOST,
} from "../app/api/master-data/route";
import {
  GET as shipmentsGET,
  POST as shipmentsPOST,
} from "../app/api/shipments/route";
import {
  GET as quotesGET,
  POST as quotesPOST,
} from "../app/api/shipments/[id]/quotes/route";
import { POST as statusPOST } from "../app/api/shipments/[id]/status/route";
import {
  GET as invoicesGET,
  PATCH as invoicesPATCH,
} from "../app/api/invoices/route";
import { POST as uploadsPOST } from "../app/api/uploads/route";
import {
  GET as claimsGET,
  POST as claimsPOST,
  PATCH as claimsPATCH,
} from "../app/api/claims/route";

import {
  GET as knowledgeGET,
  POST as knowledgePOST,
  DELETE as knowledgeDELETE,
} from "../app/api/knowledge/route";

import agent from "@agent/agent";
import getOverdueShipmentsTool from "@agent/tools/get_overdue_shipments";
import getShipmentDetailsTool from "@agent/tools/get_shipment_details";
import compareQuotationsTool from "@agent/tools/compare_quotations";
import recommendTransporterTool from "@agent/tools/recommend_transporter";
import auditInvoicesTool from "@agent/tools/audit_invoices";
import interpretTransporterMessageTool from "@agent/tools/interpret_transporter_message";
import getCompanyKnowledgeTool from "@agent/tools/get_company_knowledge";
import saveCompanyKnowledgeTool from "@agent/tools/save_company_knowledge";
import getWorkspaceDataTool from "@agent/tools/get_workspace_data";
import { getShipmentFullContext } from "@/services/shipment.service";
import {
  appendResumableChunk,
  completeResumableUpload,
  initResumableUpload,
} from "@/services/upload-and-invoice.service";

function makeRequest(
  url: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
    extraHeaders?: Record<string, string>;
  } = {}
): Request {
  const headers = new Headers(options.extraHeaders ?? {});
  if (options.token) {
    headers.set("authorization", `Bearer ${options.token}`);
  }
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new Request(url, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
}

function makeUploadRequest(
  filename: string,
  content: string | Uint8Array,
  mimeType: string,
  docType: string,
  token?: string | null,
  linkedShipmentId?: string
): Request {
  const headers = new Headers();
  if (token) {
    headers.set("authorization", `Bearer ${token}`);
  }
  const formData = new FormData();
  const payload =
    typeof content === "string"
      ? content
      : new Uint8Array(Array.from(content));
  const blob = new Blob([payload], { type: mimeType });
  formData.set("file", new File([blob], filename, { type: mimeType }));
  formData.set("docType", docType);
  if (linkedShipmentId) {
    formData.set("linkedShipmentId", linkedShipmentId);
  }
  return new Request("http://localhost:3000/api/uploads", {
    method: "POST",
    headers,
    body: formData,
  });
}

function makeToolCtx(
  sessionAuth: {
    authenticator: string;
    principalId: string;
    principalType: string;
    attributes: Record<string, string>;
  } | null
) {
  return {
    abortSignal: new AbortController().signal,
    callId: `call-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    toolName: "test_tool",
    messages: [],
    session: {
      id: "sess-rbac-matrix",
      auth: {
        current: sessionAuth,
        initiator: sessionAuth,
      },
    },
  } as unknown as Parameters<typeof getOverdueShipmentsTool.execute>[1];
}

describe("Complete RBAC Matrix, Session Security & Privilege Escalation Verification", () => {
  const suiteRun = Date.now();
  let companyAId = "";
  let companyBId = "";

  let managerToken = "";
  let ownerToken = "";
  let transporterToken = "";
  let otherTransporterToken = "";
  let dealerToken = "";
  let otherCompanyToken = "";

  let managerUserId = "";
  let ownerUserId = "";
  let transporterUserId = "";
  let dealerUserId = "";
  let otherCompanyUserId = "";

  let transporterAId = "";
  let transporterOmId = "";
  let dealerAId = "";

  let quotedShipmentId = "";
  let bookedShipmentId = "";
  let dealerBShipmentId = "";
  let companyBShipmentId = "";

  let quoteOpenGaneshId = "";
  let quoteOpenOmId = "";
  let quoteSupersededId = "";

  let invoiceAId = "";
  let invoiceAVersion = 1;
  let claimAId = "";
  let claimAVersion = 1;

  beforeAll(async () => {
    await connectToDatabase();

    // Ensure test isolation in dedicated test database
    const [companyA, companyB] = await Promise.all([
      CompanyModel.create({
        name: `RBAC Pump Works ${suiteRun}`,
        originCity: "Kolhapur",
        originState: "Maharashtra",
        defaultClaimWindowDays: 7,
      }),
      CompanyModel.create({
        name: `RBAC Rival Exports ${suiteRun}`,
        originCity: "Pune",
        originState: "Maharashtra",
        defaultClaimWindowDays: 10,
      }),
    ]);

    companyAId = String(companyA._id);
    companyBId = String(companyB._id);

    const passwordHash = await hashPassword("StrongPass#2026");

    const [
      userMgr,
      userOwner,
      userTransA,
      userTransOm,
      userDealerA,
      userMgrB,
      transA,
      transOm,
      dA,
      dB,
    ] = await Promise.all([
      UserModel.create({
        email: `sunita.${suiteRun}@rbac.test`,
        passwordHash,
        name: "Sunita Deshmukh",
        status: "ACTIVE",
      }),
      UserModel.create({
        email: `owner.${suiteRun}@rbac.test`,
        passwordHash,
        name: "Vikram Kulkarni",
        status: "ACTIVE",
      }),
      UserModel.create({
        email: `ganesh.${suiteRun}@rbac.test`,
        passwordHash,
        name: "Ganesh Logistics",
        status: "ACTIVE",
      }),
      UserModel.create({
        email: `om.${suiteRun}@rbac.test`,
        passwordHash,
        name: "Om Freight",
        status: "ACTIVE",
      }),
      UserModel.create({
        email: `metro.dealer.${suiteRun}@rbac.test`,
        passwordHash,
        name: "Metro Pumps Dealer",
        status: "ACTIVE",
      }),
      UserModel.create({
        email: `ravi.b.${suiteRun}@rbac.test`,
        passwordHash,
        name: "Ravi Rival",
        status: "ACTIVE",
      }),
      TransporterModel.create({
        companyId: companyA._id,
        name: `Ganesh Transport ${suiteRun}`,
        phone: "9822001100",
        maxVehicleCapacityKg: 2500,
        claimWindowDays: 7,
        coveredStates: ["Maharashtra", "Karnataka", "Telangana"],
      }),
      TransporterModel.create({
        companyId: companyA._id,
        name: `Om Freight ${suiteRun}`,
        phone: "9822002200",
        maxVehicleCapacityKg: 3000,
        claimWindowDays: 7,
        coveredStates: ["Maharashtra", "Telangana"],
      }),
      DealerModel.create({
        companyId: companyA._id,
        name: `Metro Pumps Dealer ${suiteRun}`,
        city: "Hyderabad",
        state: "Telangana",
        phone: "9911001100",
      }),
      DealerModel.create({
        companyId: companyA._id,
        name: `Kisan Agro Dealer ${suiteRun}`,
        city: "Hubballi",
        state: "Karnataka",
        phone: "9911002200",
      }),
    ]);

    managerUserId = String(userMgr._id);
    ownerUserId = String(userOwner._id);
    transporterUserId = String(userTransA._id);
    dealerUserId = String(userDealerA._id);
    otherCompanyUserId = String(userMgrB._id);

    transporterAId = String(transA._id);
    transporterOmId = String(transOm._id);
    dealerAId = String(dA._id);

    await Promise.all([
      CompanyMembershipModel.create({
        companyId: companyA._id,
        userId: userMgr._id,
        role: "DISPATCH_MANAGER",
        active: true,
      }),
      CompanyMembershipModel.create({
        companyId: companyA._id,
        userId: userOwner._id,
        role: "COMPANY_OWNER",
        active: true,
      }),
      CompanyMembershipModel.create({
        companyId: companyA._id,
        userId: userTransA._id,
        role: "TRANSPORTER",
        linkedTransporterId: transA._id,
        active: true,
      }),
      CompanyMembershipModel.create({
        companyId: companyA._id,
        userId: userTransOm._id,
        role: "TRANSPORTER",
        linkedTransporterId: transOm._id,
        active: true,
      }),
      CompanyMembershipModel.create({
        companyId: companyA._id,
        userId: userDealerA._id,
        role: "DEALER",
        linkedDealerId: dA._id,
        active: true,
      }),
      CompanyMembershipModel.create({
        companyId: companyB._id,
        userId: userMgrB._id,
        role: "DISPATCH_MANAGER",
        active: true,
      }),
    ]);

    const [quotedShip, bookedShip, dealerBShip, compBShip] = await Promise.all([
      ShipmentModel.create({
        companyId: companyA._id,
        shipmentCode: `SH-RBAC-Q-${suiteRun}`,
        dealerId: dA._id,
        dealerName: dA.name,
        originCity: "Kolhapur",
        originState: "Maharashtra",
        destinationCity: "Hyderabad",
        destinationState: "Telangana",
        cargoDescription: "25 Centrifugal Pumps",
        itemCount: 25,
        actualWeightKg: 900,
        status: "QUOTED",
        promisedDeliveryDate: new Date(Date.now() + 2 * 86_400_000),
      }),
      ShipmentModel.create({
        companyId: companyA._id,
        shipmentCode: `SH-RBAC-B-${suiteRun}`,
        dealerId: dA._id,
        dealerName: dA.name,
        assignedTransporterId: transA._id,
        lrNumber: `LR-RBAC-${suiteRun}`,
        originCity: "Kolhapur",
        originState: "Maharashtra",
        destinationCity: "Hubballi",
        destinationState: "Karnataka",
        cargoDescription: "18 Pumps Overdue Test",
        itemCount: 18,
        actualWeightKg: 640,
        quotedFreightAmount: 6800,
        status: "IN_TRANSIT",
        promisedDeliveryDate: new Date(Date.now() - 2 * 86_400_000),
      }),
      ShipmentModel.create({
        companyId: companyA._id,
        shipmentCode: `SH-RBAC-DB-${suiteRun}`,
        dealerId: dB._id,
        dealerName: dB.name,
        originCity: "Kolhapur",
        originState: "Maharashtra",
        destinationCity: "Hubballi",
        destinationState: "Karnataka",
        cargoDescription: "Sibling Dealer Pumps",
        itemCount: 10,
        actualWeightKg: 400,
        status: "QUOTED",
      }),
      ShipmentModel.create({
        companyId: companyB._id,
        shipmentCode: `SH-COMP-B-${suiteRun}`,
        dealerName: "Rival Dealer",
        originCity: "Pune",
        originState: "Maharashtra",
        destinationCity: "Surat",
        destinationState: "Gujarat",
        cargoDescription: "Rival Company Cargo",
        itemCount: 5,
        actualWeightKg: 300,
        status: "QUOTED",
      }),
    ]);

    quotedShipmentId = String(quotedShip._id);
    bookedShipmentId = String(bookedShip._id);
    dealerBShipmentId = String(dealerBShip._id);
    companyBShipmentId = String(compBShip._id);

    const { TransporterQuotationModel } = await import("@/db/models");
    const [qGanesh, qOm, , qSuperseded] = await Promise.all([
      TransporterQuotationModel.create({
        companyId: companyA._id,
        shipmentId: quotedShip._id,
        transporterId: transA._id,
        pricingType: "PER_KG",
        ratePerKg: 9,
        doorDeliveryIncluded: true,
        loadingIncluded: true,
        gstIncluded: true,
        status: "OPEN",
        source: "PORTAL",
      }),
      TransporterQuotationModel.create({
        companyId: companyA._id,
        shipmentId: quotedShip._id,
        transporterId: transOm._id,
        pricingType: "PER_KG",
        ratePerKg: 8.5,
        minChargeableWeightKg: 1000,
        doorDeliveryIncluded: true,
        loadingIncluded: true,
        gstIncluded: true,
        status: "OPEN",
        source: "PORTAL",
      }),
      TransporterQuotationModel.create({
        companyId: companyA._id,
        shipmentId: bookedShip._id,
        transporterId: transA._id,
        pricingType: "FLAT",
        flatAmount: 6800,
        status: "SELECTED",
        source: "MANUAL",
      }),
      TransporterQuotationModel.create({
        companyId: companyA._id,
        shipmentId: bookedShip._id,
        transporterId: transOm._id,
        pricingType: "FLAT",
        flatAmount: 7200,
        status: "SUPERSEDED",
        source: "MANUAL",
      }),
    ]);
    quoteOpenGaneshId = String(qGanesh._id);
    quoteOpenOmId = String(qOm._id);
    quoteSupersededId = String(qSuperseded._id);

    const inv = await InvoiceModel.create({
      companyId: companyA._id,
      invoiceNumber: `INV-RBAC-${suiteRun}`,
      lrNumber: bookedShip.lrNumber,
      shipmentId: bookedShip._id,
      transporterId: transA._id,
      transporterName: transA.name,
      billingPeriod: "CURRENT_QUARTER",
      billedBaseFreight: 6800,
      extraCharges: [{ label: "Detention", amount: 1200, agreedTo: false }],
      totalAmount: 8000,
      reviewStatus: "DISCREPANCY_FLAGGED",
      findings: ["Unapproved Detention charge of ₹1200"],
    });
    invoiceAId = String(inv._id);
    invoiceAVersion = inv.version;

    const clm = await ClaimModel.create({
      companyId: companyA._id,
      shipmentId: bookedShip._id,
      transporterId: transA._id,
      lrNumber: bookedShip.lrNumber,
      originalDraftAmount: 4500,
      policyStatus: "WITHIN_WINDOW",
      approvalStatus: "PENDING_APPROVAL",
      disputedByTransporter: false,
    });
    claimAId = String(clm._id);
    claimAVersion = clm.version;

    [
      managerToken,
      ownerToken,
      transporterToken,
      otherTransporterToken,
      dealerToken,
      otherCompanyToken,
    ] = await Promise.all([
      signAuthToken({
        userId: managerUserId,
        companyId: companyAId,
        role: "DISPATCH_MANAGER",
        name: userMgr.name,
        email: userMgr.email,
      }),
      signAuthToken({
        userId: ownerUserId,
        companyId: companyAId,
        role: "COMPANY_OWNER",
        name: userOwner.name,
        email: userOwner.email,
      }),
      signAuthToken({
        userId: transporterUserId,
        companyId: companyAId,
        role: "TRANSPORTER",
        name: userTransA.name,
        email: userTransA.email,
        linkedTransporterId: transporterAId,
      }),
      signAuthToken({
        userId: String(userTransOm._id),
        companyId: companyAId,
        role: "TRANSPORTER",
        name: userTransOm.name,
        email: userTransOm.email,
        linkedTransporterId: transporterOmId,
      }),
      signAuthToken({
        userId: dealerUserId,
        companyId: companyAId,
        role: "DEALER",
        name: userDealerA.name,
        email: userDealerA.email,
        linkedDealerId: dealerAId,
      }),
      signAuthToken({
        userId: otherCompanyUserId,
        companyId: companyBId,
        role: "DISPATCH_MANAGER",
        name: userMgrB.name,
        email: userMgrB.email,
      }),
    ]);
  });

  it("RBAC-001..RBAC-015: enforces complete REST API matrix across Guest, Dealer, Transporter, Owner, Manager & Cross-Tenant", async () => {
    const roles = [
      { key: "GUEST", token: null },
      { key: "DEALER", token: dealerToken },
      { key: "TRANSPORTER", token: transporterToken },
      { key: "COMPANY_OWNER", token: ownerToken },
      { key: "DISPATCH_MANAGER", token: managerToken },
      { key: "OTHER_COMPANY", token: otherCompanyToken },
    ] as const;

    // 1. GET /api/auth/me & POST /api/auth/logout
    for (const r of roles) {
      const meRes = await meGET(makeRequest("http://localhost:3000/api/auth/me", { token: r.token }));
      if (r.key === "GUEST") {
        expect(meRes.status).toBe(401);
      } else {
        expect(meRes.status).toBe(200);
        const json = await meRes.json();
        expect(json.user.role).toBe(
          r.key === "OTHER_COMPANY" ? "DISPATCH_MANAGER" : r.key
        );
      }
    }
    const logoutRes = await logoutPOST(makeRequest("http://localhost:3000/api/auth/logout", { method: "POST" }));
    expect(logoutRes.status).toBe(200);

    // 2. GET /api/shipments (row-level tenant & owner/transporter/dealer scoping)
    for (const r of roles) {
      const res = await shipmentsGET(makeRequest("http://localhost:3000/api/shipments", { token: r.token }));
      if (r.key === "GUEST") {
        expect(res.status).toBe(401);
        continue;
      }
      expect(res.status).toBe(200);
      const data = await res.json();
      const ids = (data.shipments as Array<{ _id: string }>).map((s) => String(s._id));
      if (r.key === "OTHER_COMPANY") {
        expect(ids).toContain(companyBShipmentId);
        expect(ids).not.toContain(quotedShipmentId);
        expect(ids).not.toContain(bookedShipmentId);
      } else {
        expect(ids).not.toContain(companyBShipmentId);
      }
      if (r.key === "DEALER") {
        expect(ids).toContain(quotedShipmentId);
        expect(ids).not.toContain(dealerBShipmentId);
      }
      if (r.key === "TRANSPORTER") {
        // Ganesh only sees his assigned shipment or QUOTED/DRAFT open for quoting, not rival company
        expect(ids).toContain(bookedShipmentId);
      }
      if (r.key === "DISPATCH_MANAGER" || r.key === "COMPANY_OWNER") {
        expect(ids).toContain(quotedShipmentId);
        expect(ids).toContain(bookedShipmentId);
        expect(ids).toContain(dealerBShipmentId);
      }
    }

    // 3. POST /api/shipments (DISPATCH_MANAGER ONLY)
    for (const r of roles) {
      const res = await shipmentsPOST(
        makeRequest("http://localhost:3000/api/shipments", {
          method: "POST",
          token: r.token,
          body: {
            dealerName: "Matrix Test Dealer",
            destinationCity: "Surat",
            destinationState: "Gujarat",
            cargoDescription: "6 Motors",
            itemCount: 6,
            actualWeightKg: 210,
          },
        })
      );
      if (r.key === "GUEST") expect(res.status).toBe(401);
      else if (r.key === "DISPATCH_MANAGER" || r.key === "OTHER_COMPANY") expect(res.status).toBe(201);
      else expect(res.status).toBe(403);
    }

    // 4. GET /api/master-data (role-scoped filtering) & POST /api/master-data (DISPATCH_MANAGER ONLY)
    for (const r of roles) {
      const getRes = await masterDataGET(makeRequest("http://localhost:3000/api/master-data", { token: r.token }));
      if (r.key === "GUEST") {
        expect(getRes.status).toBe(401);
      } else {
        expect(getRes.status).toBe(200);
        const body = await getRes.json();
        if (r.key === "DEALER") {
          expect(body.lanes).toEqual([]);
          expect(body.transporters).toEqual([]);
          expect(body.dealers.map((d: { _id: string }) => String(d._id))).toEqual([dealerAId]);
        }
        if (r.key === "TRANSPORTER") {
          expect(body.dealers).toEqual([]);
          expect(body.transporters.map((t: { _id: string }) => String(t._id))).toEqual([transporterAId]);
        }
      }

      const postRes = await masterDataPOST(
        makeRequest("http://localhost:3000/api/master-data", {
          method: "POST",
          token: r.token,
          body: {
            kind: "ROUTE_LANE",
            originCity: "Kolhapur",
            originState: "Maharashtra",
            destinationCity: "Nashik",
            destinationState: "Maharashtra",
            standardTransitDays: 2,
          },
        })
      );
      if (r.key === "GUEST") expect(postRes.status).toBe(401);
      else if (r.key === "DISPATCH_MANAGER" || r.key === "OTHER_COMPANY") expect(postRes.status).toBe(201);
      else expect(postRes.status).toBe(403);
    }

    // 5. GET /api/shipments/[id]/quotes (DISPATCH_MANAGER & COMPANY_OWNER ONLY for Company A)
    for (const r of roles) {
      const res = await quotesGET(
        makeRequest(`http://localhost:3000/api/shipments/${quotedShipmentId}/quotes`, {
          token: r.token,
        }),
        { params: Promise.resolve({ id: quotedShipmentId }) }
      );
      if (r.key === "GUEST") expect(res.status).toBe(401);
      else if (r.key === "DISPATCH_MANAGER" || r.key === "COMPANY_OWNER") expect(res.status).toBe(200);
      else if (r.key === "OTHER_COMPANY") {
        // Preserved API contract returns 200 NOT_FOUND (zero quotes leaked) or 403/404
        const body = await res.json();
        if (res.status === 200) {
          expect(body.status).toBe("NOT_FOUND");
          expect(body.comparison).toBeUndefined();
          expect(body.recommendation).toBeUndefined();
        } else {
          expect([403, 404]).toContain(res.status);
        }
      } else expect(res.status).toBe(403);
    }

    // 6. POST /api/shipments/[id]/quotes ADD_QUOTE (DISPATCH_MANAGER & TRANSPORTER on DRAFT/QUOTED only)
    for (const r of roles) {
      const res = await quotesPOST(
        makeRequest(`http://localhost:3000/api/shipments/${quotedShipmentId}/quotes`, {
          method: "POST",
          token: r.token,
          body: {
            action: "ADD_QUOTE",
            transporterId: transporterOmId, // Ganesh should be forced to his own linkedTransporterId
            pricingType: "FLAT",
            flatAmount: 8200,
          },
        }),
        { params: Promise.resolve({ id: quotedShipmentId }) }
      );
      if (r.key === "GUEST") expect(res.status).toBe(401);
      else if (r.key === "DEALER" || r.key === "COMPANY_OWNER") expect(res.status).toBe(403);
      else if (r.key === "OTHER_COMPANY") expect(res.status).toBe(403);
      else if (r.key === "TRANSPORTER") {
        expect(res.status).toBe(201);
        const created = await res.json();
        // Horizontal escalation check: supplied transporterOmId must NOT override linked transporterAId!
        expect(String(created.quote.transporterId)).toBe(transporterAId);
        quoteOpenGaneshId = String(created.quote._id);
      } else {
        expect(res.status).toBe(201);
        const created = await res.json();
        quoteOpenOmId = String(created.quote._id);
      }
    }

    // 7. POST /api/shipments/[id]/quotes CONFIRM_BOOKING (DISPATCH_MANAGER ONLY)
    for (const r of roles) {
      if (r.key === "DISPATCH_MANAGER") continue; // verify separately below to avoid mutating shipment early
      const res = await quotesPOST(
        makeRequest(`http://localhost:3000/api/shipments/${quotedShipmentId}/quotes`, {
          method: "POST",
          token: r.token,
          body: { action: "CONFIRM_BOOKING", quoteId: quoteOpenGaneshId },
        }),
        { params: Promise.resolve({ id: quotedShipmentId }) }
      );
      if (r.key === "GUEST") expect(res.status).toBe(401);
      else if (r.key === "OTHER_COMPANY") expect([403, 404]).toContain(res.status);
      else expect(res.status).toBe(403);
    }

    // 8. POST /api/shipments/[id]/status (DISPATCH_MANAGER & assigned TRANSPORTER)
    for (const r of roles) {
      const res = await statusPOST(
        makeRequest(`http://localhost:3000/api/shipments/${bookedShipmentId}/status`, {
          method: "POST",
          token: r.token,
          body: {
            mode: "STRUCTURED",
            requestedStatus: "IN_TRANSIT",
            location: "Satara Highway",
            idempotencyKey: `rbac-status-${r.key}-${suiteRun}`,
          },
        }),
        { params: Promise.resolve({ id: bookedShipmentId }) }
      );
      if (r.key === "GUEST") expect(res.status).toBe(401);
      else if (r.key === "DISPATCH_MANAGER" || r.key === "TRANSPORTER") expect(res.status).toBe(200);
      else if (r.key === "OTHER_COMPANY") expect([403, 404]).toContain(res.status);
      else expect(res.status).toBe(403);
    }
    // Unassigned transporter (Om Freight) MUST be rejected/hidden on Ganesh's shipment!
    const unassignedStatusRes = await statusPOST(
      makeRequest(`http://localhost:3000/api/shipments/${bookedShipmentId}/status`, {
        method: "POST",
        token: otherTransporterToken,
        body: { mode: "STRUCTURED", requestedStatus: "DELIVERED", location: "Fake" },
      }),
      { params: Promise.resolve({ id: bookedShipmentId }) }
    );
    expect([403, 404]).toContain(unassignedStatusRes.status);

    // DEALER and COMPANY_OWNER MUST be forbidden from submitting natural-language status updates via MESSAGE mode
    for (const deniedToken of [dealerToken, ownerToken]) {
      const msgStatusRes = await statusPOST(
        makeRequest(`http://localhost:3000/api/shipments/${bookedShipmentId}/status`, {
          method: "POST",
          token: deniedToken,
          body: { mode: "MESSAGE", rawMessage: `Shipment ${bookedShipmentId} delivered` },
        }),
        { params: Promise.resolve({ id: bookedShipmentId }) }
      );
      expect(msgStatusRes.status).toBe(403);
    }

    // 9. GET /api/invoices & PATCH /api/invoices
    for (const r of roles) {
      const getInv = await invoicesGET(makeRequest("http://localhost:3000/api/invoices", { token: r.token }));
      if (r.key === "GUEST") expect(getInv.status).toBe(401);
      else if (r.key === "DISPATCH_MANAGER" || r.key === "COMPANY_OWNER" || r.key === "OTHER_COMPANY") {
        expect(getInv.status).toBe(200);
        if (r.key === "OTHER_COMPANY") {
          const data = await getInv.json();
          expect(data.invoices.map((i: { _id: string }) => String(i._id))).not.toContain(invoiceAId);
        }
      } else {
        expect(getInv.status).toBe(403);
      }

      const patchInv = await invoicesPATCH(
        makeRequest("http://localhost:3000/api/invoices", {
          method: "PATCH",
          token: r.token,
          body: { invoiceId: invoiceAId, expectedVersion: invoiceAVersion, approvePayment: true },
        })
      );
      if (r.key === "GUEST") expect(patchInv.status).toBe(401);
      else if (r.key === "DISPATCH_MANAGER") {
        expect(patchInv.status).toBe(200);
        const updated = await patchInv.json();
        invoiceAVersion = updated.invoice.version;
      } else if (r.key === "OTHER_COMPANY") {
        expect([403, 404]).toContain(patchInv.status);
      } else {
        expect(patchInv.status).toBe(403);
      }
    }

    // 10. POST /api/uploads (OWNER forbidden, DEALER only DAMAGE_PHOTO on own shipment, TRANSPORTER valid LR PDF)
    const pngMagic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const lrPdf = await PDFDocument.create();
    const lrFont = await lrPdf.embedFont(StandardFonts.Helvetica);
    lrPdf
      .addPage([600, 400])
      .drawText(`Lorry Receipt LR-${suiteRun} Kolhapur to Hubballi Total Rs 6800`, {
        x: 40,
        y: 350,
        size: 11,
        font: lrFont,
      });
    const lrPdfBytes = await lrPdf.save();

    for (const r of roles) {
      const isTransporter = r.key === "TRANSPORTER";
      const fileBytes = isTransporter
        ? lrPdfBytes
        : Buffer.concat([
            Buffer.from(pngMagic),
            Buffer.from(`proof-${r.key}-${suiteRun}`),
          ]);
      const res = await uploadsPOST(
        makeUploadRequest(
          isTransporter ? `lr-${suiteRun}.pdf` : `proof-${r.key.toLowerCase()}.png`,
          fileBytes,
          isTransporter ? "application/pdf" : "image/png",
          isTransporter ? "LR" : "DAMAGE_PHOTO",
          r.token,
          bookedShipmentId
        )
      );
      if (r.key === "GUEST") expect(res.status).toBe(401);
      else if (r.key === "COMPANY_OWNER") expect(res.status).toBe(403);
      else if (r.key === "OTHER_COMPANY") expect([403, 404]).toContain(res.status);
      else expect([200, 201]).toContain(res.status);
    }
    // Dealer attempting INVOICE_PDF or sibling dealer's shipment photo must fail 403
    const dealerWrongDocRes = await uploadsPOST(
      makeUploadRequest(
        "inv.png",
        new Uint8Array([...pngMagic, 1, 2, 3]),
        "image/png",
        "INVOICE_PDF",
        dealerToken,
        bookedShipmentId
      )
    );
    expect(dealerWrongDocRes.status).toBe(403);
    const dealerSiblingShipmentRes = await uploadsPOST(
      makeUploadRequest(
        "photo.png",
        new Uint8Array([...pngMagic, 4, 5, 6]),
        "image/png",
        "DAMAGE_PHOTO",
        dealerToken,
        dealerBShipmentId
      )
    );
    expect(dealerSiblingShipmentRes.status).toBe(403);

    // Corrupted PNG LR uploaded for OCR must fail gracefully with 400 (never crash worker/process!)
    const corruptedPngRes = await uploadsPOST(
      makeUploadRequest(
        `corrupt-${suiteRun}.png`,
        Buffer.concat([Buffer.from(pngMagic), Buffer.from("invalid-corrupt-chunks")]),
        "image/png",
        "LR",
        managerToken,
        bookedShipmentId
      )
    );
    expect(corruptedPngRes.status).toBe(400);
    const corruptJson = await corruptedPngRes.json();
    expect(corruptJson.error.code).toBe("FAILED_CORRUPTED");

    // 11. GET/POST/PATCH /api/claims + POST /api/demo-seed
    for (const r of roles) {
      const getClaims = await claimsGET(makeRequest("http://localhost:3000/api/claims", { token: r.token }));
      if (r.key === "GUEST") expect(getClaims.status).toBe(401);
      else expect(getClaims.status).toBe(200);

      // REPORT_DAMAGE
      const dmgRes = await claimsPOST(
        makeRequest("http://localhost:3000/api/claims", {
          method: "POST",
          token: r.token,
          body: {
            action: "REPORT_DAMAGE",
            shipmentId: bookedShipmentId,
            damagedItems: [{ itemName: "Pump Shaft", quantityDamaged: 2, description: "Bent impeller" }],
          },
        })
      );
      if (r.key === "GUEST") expect(dmgRes.status).toBe(401);
      else if (r.key === "DISPATCH_MANAGER" || r.key === "DEALER") expect(dmgRes.status).toBe(201);
      else if (r.key === "OTHER_COMPANY") expect([403, 404]).toContain(dmgRes.status);
      else expect(dmgRes.status).toBe(403);

      // PATCH /api/claims (APPROVE/REJECT) — DISPATCH_MANAGER ONLY
      if (r.key !== "DISPATCH_MANAGER") {
        const patchClaim = await claimsPATCH(
          makeRequest("http://localhost:3000/api/claims", {
            method: "PATCH",
            token: r.token,
            body: { claimId: claimAId, expectedVersion: claimAVersion, decision: "APPROVE" },
          })
        );
        if (r.key === "GUEST") expect(patchClaim.status).toBe(401);
        else expect([403, 404]).toContain(patchClaim.status);
      }

      // POST /api/demo-seed — DISPATCH_MANAGER ONLY
      if (r.key === "GUEST" || r.key === "DEALER" || r.key === "TRANSPORTER" || r.key === "COMPANY_OWNER") {
        const seedRes = await demoSeedPOST(
          makeRequest("http://localhost:3000/api/demo-seed", { method: "POST", token: r.token, body: {} })
        );
        expect(seedRes.status).toBe(r.key === "GUEST" ? 401 : 403);
      }
    }

    // DISPATCH_MANAGER DISPUTE_CLAIM (unassigned transporter Om Freight gets 403, Ganesh succeeds)
    const omDisputeRes = await claimsPOST(
      makeRequest("http://localhost:3000/api/claims", {
        method: "POST",
        token: otherTransporterToken,
        body: { action: "DISPUTE_CLAIM", claimId: claimAId, reason: "Cargo loaded wet at factory" },
      })
    );
    expect(omDisputeRes.status).toBe(403);

    const ganeshDisputeRes = await claimsPOST(
      makeRequest("http://localhost:3000/api/claims", {
        method: "POST",
        token: transporterToken,
        body: { action: "DISPUTE_CLAIM", claimId: claimAId, reason: "Delivered dry per POD" },
      })
    );
    expect(ganeshDisputeRes.status).toBe(200);
  });

  it("RBAC-016..RBAC-022: blocks expired, wrong-signature, invalid-role tokens, disabled/locked users, deactivated memberships & mid-session role downgrades", async () => {
    const secret = new TextEncoder().encode(getEnv().AUTH_JWT_SECRET);

    // Expired JWT
    const expiredJwt = await new SignJWT({
      companyId: companyAId,
      role: "DISPATCH_MANAGER",
      name: "Expired",
      email: "exp@rbac.test",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(managerUserId)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(secret);

    const expRes = await shipmentsGET(makeRequest("http://localhost:3000/api/shipments", { token: expiredJwt }));
    expect(expRes.status).toBe(401);

    // Forged wrong secret JWT
    const forgedJwt = await new SignJWT({
      companyId: companyAId,
      role: "DISPATCH_MANAGER",
      name: "Attacker",
      email: "attacker@evil.test",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(managerUserId)
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("wrong-signing-secret-123456789012"));

    const forgedRes = await shipmentsGET(makeRequest("http://localhost:3000/api/shipments", { token: forgedJwt }));
    expect(forgedRes.status).toBe(401);

    // Invalid/forged role claim signed even with server key -> verifyAuthToken & route must reject!
    const badRoleJwt = await new SignJWT({
      companyId: companyAId,
      role: "SUPERADMIN",
      name: "Attacker",
      email: "badrole@evil.test",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(managerUserId)
      .setExpirationTime("1h")
      .sign(secret);

    await expect(verifyAuthToken(badRoleJwt)).rejects.toThrow(/Invalid session token claims/i);
    const badRoleRes = await shipmentsGET(makeRequest("http://localhost:3000/api/shipments", { token: badRoleJwt }));
    expect(badRoleRes.status).toBe(401);

    // Spoofed client headers must NOT escalate a DEALER token to DISPATCH_MANAGER
    const spoofedRes = await shipmentsPOST(
      makeRequest("http://localhost:3000/api/shipments", {
        method: "POST",
        token: dealerToken,
        extraHeaders: {
          "x-user-role": "DISPATCH_MANAGER",
          "x-company-id": companyAId,
        },
        body: {
          dealerName: "Escalation",
          destinationCity: "Surat",
          destinationState: "Gujarat",
          cargoDescription: "Motors",
          itemCount: 1,
          actualWeightKg: 50,
        },
      })
    );
    expect(spoofedRes.status).toBe(403);

    // Mid-session disabled account -> existing valid manager token must immediately fail with 401
    const tempUser = await UserModel.create({
      email: `temp.mgr.${suiteRun}@rbac.test`,
      passwordHash: await hashPassword("Pass#12345"),
      name: "Temp Manager",
      status: "ACTIVE",
    });
    const tempMembership = await CompanyMembershipModel.create({
      companyId: new mongoose.Types.ObjectId(companyAId),
      userId: tempUser._id,
      role: "DISPATCH_MANAGER",
      active: true,
    });
    const tempToken = await signAuthToken({
      userId: String(tempUser._id),
      companyId: companyAId,
      role: "DISPATCH_MANAGER",
      name: tempUser.name,
      email: tempUser.email,
    });

    // Confirm works while ACTIVE
    const activeRes = await meGET(makeRequest("http://localhost:3000/api/auth/me", { token: tempToken }));
    expect(activeRes.status).toBe(200);

    // Downgrade role mid-session: DISPATCH_MANAGER -> DEALER
    tempMembership.role = "DEALER";
    tempMembership.linkedDealerId = new mongoose.Types.ObjectId(dealerAId);
    await tempMembership.save();

    const downgradedMgrAction = await shipmentsPOST(
      makeRequest("http://localhost:3000/api/shipments", {
        method: "POST",
        token: tempToken, // still holds old DISPATCH_MANAGER JWT!
        body: {
          dealerName: "Downgrade Check",
          destinationCity: "Surat",
          destinationState: "Gujarat",
          cargoDescription: "Motors",
          itemCount: 1,
          actualWeightKg: 50,
        },
      })
    );
    expect(downgradedMgrAction.status).toBe(403);
    const downgradedMe = await meGET(makeRequest("http://localhost:3000/api/auth/me", { token: tempToken }));
    expect(downgradedMe.status).toBe(200);
    expect((await downgradedMe.json()).user.role).toBe("DEALER");

    // Deactivate membership mid-session -> immediate 403
    tempMembership.active = false;
    await tempMembership.save();
    const deactivatedRes = await shipmentsGET(makeRequest("http://localhost:3000/api/shipments", { token: tempToken }));
    expect(deactivatedRes.status).toBe(403);

    // Restore membership but DISABLE user account -> immediate 401
    tempMembership.active = true;
    await tempMembership.save();
    tempUser.status = "DISABLED";
    await tempUser.save();
    const disabledRes = await shipmentsGET(makeRequest("http://localhost:3000/api/shipments", { token: tempToken }));
    expect(disabledRes.status).toBe(401);

    // Same user disabled in EVE tool runtime -> immediate AuthenticationError
    await expect(
      resolveAuthFromEveContext({
        authenticator: "app",
        principalId: String(tempUser._id),
        principalType: "user",
        attributes: { companyId: companyAId, role: "DISPATCH_MANAGER" },
      })
    ).rejects.toThrow(/inactive|locked|missing/i);
  });

  it("RBAC-023..RBAC-030: enforces EVE tool RBAC, agent approval matrix, booking/quote state guards & claim scoping", async () => {
    const authActors = [
      {
        role: "GUEST",
        ctx: makeToolCtx(null),
      },
      {
        role: "DEALER",
        ctx: makeToolCtx({
          authenticator: "app",
          principalId: dealerUserId,
          principalType: "user",
          attributes: { companyId: companyAId, role: "DEALER" },
        }),
      },
      {
        role: "TRANSPORTER",
        ctx: makeToolCtx({
          authenticator: "app",
          principalId: transporterUserId,
          principalType: "user",
          attributes: { companyId: companyAId, role: "TRANSPORTER" },
        }),
      },
      {
        role: "COMPANY_OWNER",
        ctx: makeToolCtx({
          authenticator: "app",
          principalId: ownerUserId,
          principalType: "user",
          attributes: { companyId: companyAId, role: "COMPANY_OWNER" },
        }),
      },
      {
        role: "DISPATCH_MANAGER",
        ctx: makeToolCtx({
          authenticator: "app",
          principalId: managerUserId,
          principalType: "user",
          attributes: { companyId: companyAId, role: "DISPATCH_MANAGER" },
        }),
      },
      {
        role: "OTHER_COMPANY",
        ctx: makeToolCtx({
          authenticator: "app",
          principalId: otherCompanyUserId,
          principalType: "user",
          attributes: { companyId: companyBId, role: "DISPATCH_MANAGER" },
        }),
      },
    ] as const;

    for (const actor of authActors) {
      // compare_quotations & recommend_transporter & audit_invoices -> MANAGER & OWNER only
      if (actor.role === "GUEST") {
        await expect(getOverdueShipmentsTool.execute({}, actor.ctx)).rejects.toThrow(/Sign in/);
        await expect(
          compareQuotationsTool.execute({ shipmentId: quotedShipmentId }, actor.ctx)
        ).rejects.toThrow(/Sign in/);
        await expect(
          auditInvoicesTool.execute({ billingPeriod: "CURRENT_QUARTER" }, actor.ctx)
        ).rejects.toThrow(/Sign in/);
      } else if (actor.role === "DEALER" || actor.role === "TRANSPORTER") {
        await expect(
          compareQuotationsTool.execute({ shipmentId: quotedShipmentId }, actor.ctx)
        ).rejects.toThrow(/not authorized|not permitted/i);
        await expect(
          recommendTransporterTool.execute({ shipmentId: quotedShipmentId }, actor.ctx)
        ).rejects.toThrow(/not authorized|not permitted/i);
        await expect(
          auditInvoicesTool.execute({ billingPeriod: "CURRENT_QUARTER" }, actor.ctx)
        ).rejects.toThrow(/not authorized|not permitted/i);
      } else {
        const invAudit = await auditInvoicesTool.execute(
          { billingPeriod: "CURRENT_QUARTER" },
          actor.ctx
        );
        if (actor.role === "OTHER_COMPANY") {
          expect(JSON.stringify(invAudit)).not.toContain(`INV-RBAC-${suiteRun}`);
          expect(JSON.stringify(invAudit)).not.toContain(invoiceAId);
        } else {
          expect(Array.isArray(invAudit.results)).toBe(true);
          expect(JSON.stringify(invAudit)).toContain(`INV-RBAC-${suiteRun}`);
        }
      }

      // interpret_transporter_message -> MANAGER & TRANSPORTER only
      if (actor.role === "DEALER" || actor.role === "COMPANY_OWNER") {
        await expect(
          interpretTransporterMessageTool.execute(
            { rawMessage: `LR-${suiteRun} delayed in traffic` },
            actor.ctx
          )
        ).rejects.toThrow(/not authorized|not permitted/i);
      }

      // Dealer & Transporter get_shipment_details isolation check
      if (actor.role === "DEALER") {
        const ownDetail = await getShipmentDetailsTool.execute(
          { shipmentId: quotedShipmentId },
          actor.ctx
        );
        expect((ownDetail as { quotes?: unknown[] }).quotes).toEqual([]);
        expect((ownDetail as { invoices?: unknown[] }).invoices).toEqual([]);
        const siblingDetail = await getShipmentDetailsTool.execute(
          { shipmentId: dealerBShipmentId },
          actor.ctx
        );
        expect((siblingDetail as { status: string }).status).toBe("NOT_FOUND");
      }

      // Global agent.approval guardrail for confirm_booking & prepare_damage_claim
      for (const criticalTool of ["confirm_booking", "prepare_damage_claim"] as const) {
        const approvalResult = await agent.approval!(
          {
            session: {
              id: "sess-approval-check",
              auth: actor.ctx.session.auth,
            },
            toolName: criticalTool,
            input: {},
          } as unknown as Parameters<NonNullable<typeof agent.approval>>[0]
        );
        if (actor.role === "DISPATCH_MANAGER" || actor.role === "OTHER_COMPANY") {
          expect(approvalResult).toBe("user-approval");
        } else {
          expect(approvalResult).toMatchObject({ type: "denied" });
        }
      }
    }

    // Check claim scoping fix for TRANSPORTER in getShipmentFullContext: Om Freight sees 0 of Ganesh's claims
    const omAuth = await verifyAuthToken(otherTransporterToken);
    const omShipCtx = await getShipmentFullContext(omAuth, { shipmentId: bookedShipmentId });
    expect(omShipCtx.status).toBe("NOT_FOUND");

    // Verify resumable upload helpers enforce MANAGER/DEALER/TRANSPORTER roles & session ownership
    const ownerAuth = await verifyAuthToken(ownerToken);
    await expect(
      initResumableUpload(ownerAuth, {
        filename: "x.pdf",
        totalSizeBytes: 1,
        totalChunks: 1,
      })
    ).rejects.toThrow(/not authorized|not permitted/i);
    const mgrAuth = await verifyAuthToken(managerToken);
    const ses = await initResumableUpload(mgrAuth, {
      filename: "chunked.txt",
      totalSizeBytes: 1,
      totalChunks: 1,
    });
    const dealerAuth = await verifyAuthToken(dealerToken);
    await expect(
      appendResumableChunk(ownerAuth, {
        uploadSessionId: ses.uploadSessionId,
        chunkIndex: 0,
        chunkBuffer: Buffer.from("A"),
      })
    ).rejects.toThrow(/not authorized|not permitted/i);
    await expect(
      appendResumableChunk(dealerAuth, {
        uploadSessionId: ses.uploadSessionId,
        chunkIndex: 0,
        chunkBuffer: Buffer.from("A"),
      })
    ).rejects.toThrow(/not authorized|not permitted/i);
    await expect(
      completeResumableUpload(ownerAuth, {
        uploadSessionId: ses.uploadSessionId,
        docType: "INVOICE_PDF",
      })
    ).rejects.toThrow(/not authorized|not permitted/i);

    // State machine & booking guards fixed in shipment.service.ts:
    // 1. Booking a SUPERSEDED quote must fail with 400
    const badQuoteRes = await quotesPOST(
      makeRequest(`http://localhost:3000/api/shipments/${bookedShipmentId}/quotes`, {
        method: "POST",
        token: managerToken,
        body: { action: "CONFIRM_BOOKING", quoteId: quoteSupersededId },
      }),
      { params: Promise.resolve({ id: bookedShipmentId }) }
    );
    expect(badQuoteRes.status).toBe(400);

    // 2. TRANSPORTER submitting a quote onto already IN_TRANSIT shipment must fail with 400
    const lateQuoteRes = await quotesPOST(
      makeRequest(`http://localhost:3000/api/shipments/${bookedShipmentId}/quotes`, {
        method: "POST",
        token: transporterToken,
        body: { action: "ADD_QUOTE", pricingType: "FLAT", flatAmount: 5000 },
      }),
      { params: Promise.resolve({ id: bookedShipmentId }) }
    );
    expect(lateQuoteRes.status).toBe(400);

    // 3. Valid DISPATCH_MANAGER booking on QUOTED shipment succeeds (200), and subsequent booking on another OPEN quote fails (400)
    const goodBookRes = await quotesPOST(
      makeRequest(`http://localhost:3000/api/shipments/${quotedShipmentId}/quotes`, {
        method: "POST",
        token: managerToken,
        body: {
          action: "CONFIRM_BOOKING",
          quoteId: quoteOpenGaneshId,
          lrNumber: `LR-BOOKED-${suiteRun}`,
        },
      }),
      { params: Promise.resolve({ id: quotedShipmentId }) }
    );
    expect(goodBookRes.status).toBe(200);

    const doubleBookRes = await quotesPOST(
      makeRequest(`http://localhost:3000/api/shipments/${quotedShipmentId}/quotes`, {
        method: "POST",
        token: managerToken,
        body: {
          action: "CONFIRM_BOOKING",
          quoteId: quoteOpenOmId,
          operationId: `double-book-${suiteRun}`,
        },
      }),
      { params: Promise.resolve({ id: quotedShipmentId }) }
    );
    expect(doubleBookRes.status).toBe(400);
  });

  it("RBAC-031..RBAC-035: enforces /api/team RBAC, self-demotion guard, /api/health safety, duplicate 409 register & Mongo URI normalization", async () => {
    // 1. MongoDB URI normalization for Atlas/remote strings missing database path
    expect(
      normalizeMongoUri("mongodb+srv://user:secret@cluster0.xyz.mongodb.net/?retryWrites=true")
    ).toBe("mongodb+srv://user:secret@cluster0.xyz.mongodb.net/truck_puzzle?retryWrites=true");
    expect(
      normalizeMongoUri("mongodb+srv://user:secret@cluster0.xyz.mongodb.net/custom_logistics?retryWrites=true")
    ).toBe("mongodb+srv://user:secret@cluster0.xyz.mongodb.net/custom_logistics?retryWrites=true");

    // 2. /api/health returns DB diagnostics without leaking secrets
    const healthRes = await healthGET();
    expect(healthRes.status).toBe(200);
    const healthBody = await healthRes.json();
    expect(healthBody.ok).toBe(true);
    expect(healthBody.mongodb.connected).toBe(true);
    expect(JSON.stringify(healthBody)).not.toContain("mongodb://");
    expect(JSON.stringify(healthBody)).not.toContain("mongodb+srv://");

    // 3. Duplicate registration returns 409 Conflict instead of 401
    const dupRegRes = await registerPOST(
      makeRequest("http://localhost:3000/api/auth/register", {
        method: "POST",
        body: {
          companyName: "Dup Co",
          originCity: "Kolhapur",
          originState: "Maharashtra",
          managerName: "Dup Mgr",
          email: `sunita.${suiteRun}@rbac.test`,
          password: "StrongPass#2026",
        },
      })
    );
    expect(dupRegRes.status).toBe(409);

    // 4. GET /api/team RBAC (GUEST 401, DEALER/TRANSPORTER 403, OWNER/MANAGER 200, OTHER_COMPANY isolated)
    expect((await teamGET(makeRequest("http://localhost:3000/api/team"))).status).toBe(401);
    expect((await teamGET(makeRequest("http://localhost:3000/api/team", { token: dealerToken }))).status).toBe(403);
    expect((await teamGET(makeRequest("http://localhost:3000/api/team", { token: transporterToken }))).status).toBe(403);

    const ownerTeamRes = await teamGET(makeRequest("http://localhost:3000/api/team", { token: ownerToken }));
    expect(ownerTeamRes.status).toBe(200);
    const otherTeamRes = await teamGET(makeRequest("http://localhost:3000/api/team", { token: otherCompanyToken }));
    expect(otherTeamRes.status).toBe(200);
    const otherTeamJson = await otherTeamRes.json();
    expect(JSON.stringify(otherTeamJson)).not.toContain(`sunita.${suiteRun}@rbac.test`);

    // 5. POST /api/team strictly DISPATCH_MANAGER + enforces intra-company linkedEntity & allows immediate DB login
    const ownerCreateMemberRes = await teamPOST(
      makeRequest("http://localhost:3000/api/team", {
        method: "POST",
        token: ownerToken,
        body: {
          name: "Unauthorized Create",
          email: `unauth.${suiteRun}@rbac.test`,
          password: "StrongPass#2026",
          role: "COMPANY_OWNER",
        },
      })
    );
    expect(ownerCreateMemberRes.status).toBe(403);

    // Cross-company linking blocked cleanly
    const crossLinkRes = await teamPOST(
      makeRequest("http://localhost:3000/api/team", {
        method: "POST",
        token: otherCompanyToken,
        body: {
          name: "Cross Link Attempt",
          email: `crosslink.${suiteRun}@rbac.test`,
          password: "StrongPass#2026",
          role: "TRANSPORTER",
          linkedTransporterId: transporterAId,
        },
      })
    );
    expect(crossLinkRes.status).toBe(404);

    // Valid manager creates a new Dealer login persisted directly in MongoDB
    const invitedDealerEmail = `invited.dealer.${suiteRun}@rbac.test`;
    const createDealerRes = await teamPOST(
      makeRequest("http://localhost:3000/api/team", {
        method: "POST",
        token: managerToken,
        body: {
          name: "Invited Dealer Ops",
          email: invitedDealerEmail,
          password: "DealerPass#2026",
          role: "DEALER",
          linkedDealerId: dealerAId,
        },
      })
    );
    expect(createDealerRes.status).toBe(201);
    const createdMember = (await createDealerRes.json()).member;

    // Newly invited dealer logs in cleanly via /api/auth/login
    const dealerLoginRes = await loginPOST(
      makeRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        body: { email: invitedDealerEmail, password: "DealerPass#2026" },
      })
    );
    expect(dealerLoginRes.status).toBe(200);

    // Manager disabling invited dealer blocks login/session immediately
    const disableRes = await teamPATCH(
      makeRequest("http://localhost:3000/api/team", {
        method: "PATCH",
        token: managerToken,
        body: {
          membershipId: createdMember.membershipId,
          active: false,
          userStatus: "DISABLED",
        },
      })
    );
    expect(disableRes.status).toBe(200);

    const disabledLoginRes = await loginPOST(
      makeRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        body: { email: invitedDealerEmail, password: "DealerPass#2026" },
      })
    );
    expect(disabledLoginRes.status).toBe(401);

    // Self-lockout guard prevents manager disabling themselves
    const mgrMembers = (
      await (
        await teamGET(makeRequest("http://localhost:3000/api/team", { token: managerToken }))
      ).json()
    ).members as Array<{ userId: string; membershipId: string }>;
    const mgrRow = mgrMembers.find((m) => m.userId === managerUserId)!;
    const selfDisableRes = await teamPATCH(
      makeRequest("http://localhost:3000/api/team", {
        method: "PATCH",
        token: managerToken,
        body: {
          membershipId: mgrRow.membershipId,
          userStatus: "DISABLED",
        },
      })
    );
    expect(selfDisableRes.status).toBe(400);
  });

  it("RBAC-036..RBAC-040: supports direct COMPANY_OWNER signup, dual Owner+Manager registration, expectedRole enforcement & malformed Atlas URI detection", async () => {
    const clientIpHeader = { "x-forwarded-for": `10.10.36.${suiteRun % 250}` };

    // 1. Concatenated Atlas + localhost URI normalization & placeholder detection
    expect(
      normalizeMongoUri(
        "mongodb+srv://user:realpass@cluster0.xyz.mongodb.net/mongodb://127.0.0.1:27017/truck_puzzle"
      )
    ).toBe("mongodb+srv://user:realpass@cluster0.xyz.mongodb.net/truck_puzzle");
    expect(
      getMongoUriConfigIssue(
        "mongodb+srv://user:<db_password>@cluster0.xyz.mongodb.net/truck_puzzle"
      )
    ).toMatch(/<db_password>/i);
    expect(
      getMongoUriConfigIssue("mongodb://127.0.0.1:27017/truck_puzzle")
    ).toBeNull();

    // 2. Direct COMPANY_OWNER workspace registration works cleanly
    const soloOwnerEmail = `solo.owner.${suiteRun}@rbac.test`;
    const soloOwnerRegRes = await registerPOST(
      makeRequest("http://localhost:3000/api/auth/register", {
        method: "POST",
        extraHeaders: clientIpHeader,
        body: {
          companyName: `Owner Founded Logistics ${suiteRun}`,
          originCity: "Patna",
          originState: "Bihar",
          name: "Rakesh Owner",
          role: "COMPANY_OWNER",
          email: soloOwnerEmail,
          password: "OwnerPass#2026",
        },
      })
    );
    expect(soloOwnerRegRes.status).toBe(201);
    const soloOwnerBody = await soloOwnerRegRes.json();
    expect(soloOwnerBody.user.role).toBe("COMPANY_OWNER");

    // 3. Simultaneous Dispatch Manager + Company Owner companion registration persists both accounts in MongoDB
    const dualMgrEmail = `dual.mgr.${suiteRun}@rbac.test`;
    const dualOwnerEmail = `dual.owner.${suiteRun}@rbac.test`;
    const dualRegRes = await registerPOST(
      makeRequest("http://localhost:3000/api/auth/register", {
        method: "POST",
        extraHeaders: clientIpHeader,
        body: {
          companyName: `Dual Account Logistics ${suiteRun}`,
          originCity: "Aurangabad",
          originState: "Bihar",
          managerName: "Primary Manager",
          role: "DISPATCH_MANAGER",
          email: dualMgrEmail,
          password: "DualPass#2026",
          companionAccount: {
            role: "COMPANY_OWNER",
            name: "Co Owner",
            email: dualOwnerEmail,
            password: "DualOwnerPass#2026",
          },
        },
      })
    );
    expect(dualRegRes.status).toBe(201);
    const dualRegBody = await dualRegRes.json();
    expect(dualRegBody.user.role).toBe("DISPATCH_MANAGER");
    expect(dualRegBody.companionUser.role).toBe("COMPANY_OWNER");
    expect(dualRegBody.companionUser.companyId).toBe(dualRegBody.user.companyId);

    // 4. expectedRole login checks: mismatched role returns 403, matching role & omitted role return 200
    const mismatchLoginRes = await loginPOST(
      makeRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        extraHeaders: clientIpHeader,
        body: {
          email: dualMgrEmail,
          password: "DualPass#2026",
          expectedRole: "COMPANY_OWNER",
        },
      })
    );
    expect(mismatchLoginRes.status).toBe(403);

    const ownerMatchLoginRes = await loginPOST(
      makeRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        extraHeaders: clientIpHeader,
        body: {
          email: dualOwnerEmail,
          password: "DualOwnerPass#2026",
          expectedRole: "COMPANY_OWNER",
        },
      })
    );
    expect(ownerMatchLoginRes.status).toBe(200);
    expect((await ownerMatchLoginRes.json()).user.role).toBe("COMPANY_OWNER");

    const autoLoginRes = await loginPOST(
      makeRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        extraHeaders: clientIpHeader,
        body: {
          email: dualMgrEmail,
          password: "DualPass#2026",
        },
      })
    );
    expect(autoLoginRes.status).toBe(200);
    expect((await autoLoginRes.json()).user.role).toBe("DISPATCH_MANAGER");

    // 5. Same email for primary and companion account rejected with 400 cleanly
    const sameEmailDualRes = await registerPOST(
      makeRequest("http://localhost:3000/api/auth/register", {
        method: "POST",
        extraHeaders: clientIpHeader,
        body: {
          companyName: `Invalid Dual Co ${suiteRun}`,
          originCity: "Kolhapur",
          originState: "Maharashtra",
          managerName: "Same Person",
          role: "DISPATCH_MANAGER",
          email: `same.${suiteRun}@rbac.test`,
          password: "DualPass#2026",
          companionAccount: {
            role: "COMPANY_OWNER",
            name: "Same Person Owner",
            email: `same.${suiteRun}@rbac.test`,
            password: "DualPass#2026",
          },
        },
      })
    );
    expect(sameEmailDualRes.status).toBe(400);
  });

  it("RBAC-041..RBAC-045: enforces user-fed AI knowledge storage, RBAC role visibility, cross-tenant isolation & EVE tool retrieval", async () => {
    const kbIp = { "x-forwarded-for": `10.10.41.${suiteRun % 250}` };

    // 1. GUEST unauthenticated blocked from /api/knowledge
    expect((await knowledgeGET(makeRequest("http://localhost:3000/api/knowledge", { extraHeaders: kbIp }))).status).toBe(401);
    expect(
      (
        await knowledgePOST(
          makeRequest("http://localhost:3000/api/knowledge", {
            method: "POST",
            extraHeaders: kbIp,
            body: { title: "Unauth", content: "Should fail" },
          })
        )
      ).status
    ).toBe(401);

    // 2. TRANSPORTER & DEALER blocked from feeding knowledge (403)
    expect(
      (
        await knowledgePOST(
          makeRequest("http://localhost:3000/api/knowledge", {
            method: "POST",
            token: transporterToken,
            extraHeaders: kbIp,
            body: { title: "Carrier Spoof", content: "Override rate rule" },
          })
        )
      ).status
    ).toBe(403);
    expect(
      (
        await knowledgePOST(
          makeRequest("http://localhost:3000/api/knowledge", {
            method: "POST",
            token: dealerToken,
            extraHeaders: kbIp,
            body: { title: "Dealer Spoof", content: "Auto approve claims" },
          })
        )
      ).status
    ).toBe(403);

    // 3. DISPATCH_MANAGER saves INTERNAL_TEAM secret margin note & ALL_ROLES gate rule in MongoDB
    const internalRes = await knowledgePOST(
      makeRequest("http://localhost:3000/api/knowledge", {
        method: "POST",
        token: managerToken,
        extraHeaders: kbIp,
        body: {
          title: "Confidential Margin Rule",
          category: "RATE_RULE",
          visibility: "INTERNAL_TEAM",
          tags: ["margin", "budget"],
          content: "Target freight budget ceiling is Rs 9.2 per kg for northern lanes.",
        },
      })
    );
    expect(internalRes.status).toBe(201);
    const internalId = (await internalRes.json()).entry._id;

    const publicRes = await knowledgePOST(
      makeRequest("http://localhost:3000/api/knowledge", {
        method: "POST",
        token: managerToken,
        extraHeaders: kbIp,
        body: {
          title: "Warehouse Gate Hours",
          category: "SOP_POLICY",
          visibility: "ALL_ROLES",
          tags: ["loading", "gate"],
          content: "Dispatch dock operates 08:00 AM to 06:30 PM Monday through Saturday.",
        },
      })
    );
    expect(publicRes.status).toBe(201);

    // 4. COMPANY_OWNER can also feed notes and sees both INTERNAL_TEAM & ALL_ROLES
    const ownerNoteRes = await knowledgePOST(
      makeRequest("http://localhost:3000/api/knowledge", {
        method: "POST",
        token: ownerToken,
        extraHeaders: kbIp,
        body: {
          title: "Owner Escalation Threshold",
          category: "SOP_POLICY",
          visibility: "INTERNAL_TEAM",
          content: "Any damage claim above Rs 25,000 must notify the Company Owner directly.",
        },
      })
    );
    expect(ownerNoteRes.status).toBe(201);

    // Role visibility isolation: TRANSPORTER & DEALER only see ALL_ROLES, never INTERNAL_TEAM
    const transKb = await (
      await knowledgeGET(
        makeRequest("http://localhost:3000/api/knowledge", {
          token: transporterToken,
          extraHeaders: kbIp,
        })
      )
    ).json();
    expect(JSON.stringify(transKb)).toContain("Warehouse Gate Hours");
    expect(JSON.stringify(transKb)).not.toContain("Confidential Margin Rule");
    expect(JSON.stringify(transKb)).not.toContain("Rs 9.2 per kg");

    const dealerKb = await (
      await knowledgeGET(
        makeRequest("http://localhost:3000/api/knowledge", {
          token: dealerToken,
          extraHeaders: kbIp,
        })
      )
    ).json();
    expect(JSON.stringify(dealerKb)).toContain("Warehouse Gate Hours");
    expect(JSON.stringify(dealerKb)).not.toContain("Owner Escalation Threshold");

    // Cross-tenant isolation: OTHER_COMPANY cannot read or delete Company A entries
    const otherKb = await (
      await knowledgeGET(
        makeRequest("http://localhost:3000/api/knowledge", {
          token: otherCompanyToken,
          extraHeaders: kbIp,
        })
      )
    ).json();
    expect(JSON.stringify(otherKb)).not.toContain("Warehouse Gate Hours");
    expect(
      (
        await knowledgeDELETE(
          makeRequest(`http://localhost:3000/api/knowledge?id=${internalId}`, {
            method: "DELETE",
            token: otherCompanyToken,
            extraHeaders: kbIp,
          })
        )
      ).status
    ).toBe(404);

    // COMPANY_OWNER cannot delete manager-created knowledge entry (403); DISPATCH_MANAGER can (200)
    expect(
      (
        await knowledgeDELETE(
          makeRequest(`http://localhost:3000/api/knowledge?id=${internalId}`, {
            method: "DELETE",
            token: ownerToken,
            extraHeaders: kbIp,
          })
        )
      ).status
    ).toBe(403);

    // 5. EVE Tools end-to-end: save_company_knowledge & get_company_knowledge respect RBAC & quarantine untrusted text
    const mgrCtx = {
      abortSignal: new AbortController().signal,
      callId: `kb-mgr-${suiteRun}`,
      toolName: "knowledge_tool",
      messages: [],
      session: {
        id: "sess-kb",
        auth: {
          current: {
            authenticator: "app",
            principalId: managerUserId,
            principalType: "user",
            attributes: { companyId: companyAId, role: "DISPATCH_MANAGER" },
          },
          initiator: null,
        },
      },
    } as unknown as Parameters<typeof getCompanyKnowledgeTool.execute>[1];

    const transCtx = {
      ...mgrCtx,
      session: {
        id: "sess-kb-tr",
        auth: {
          current: {
            authenticator: "app",
            principalId: transporterUserId,
            principalType: "user",
            attributes: { companyId: companyAId, role: "TRANSPORTER" },
          },
          initiator: null,
        },
      },
    } as unknown as Parameters<typeof getCompanyKnowledgeTool.execute>[1];

    await expect(
      saveCompanyKnowledgeTool.execute(
        { title: "Blocked", content: "Carrier injection attempt" },
        transCtx
      )
    ).rejects.toThrow(/not permitted|not authorized/i);

    const agentSave = await saveCompanyKnowledgeTool.execute(
      {
        title: "Monsoon Waterproof Rule",
        category: "TRANSPORTER_NOTE",
        content: "All motor crates must use tarpaulin + wooden pallets during monsoon season.",
        visibility: "ALL_ROLES",
      },
      mgrCtx
    );
    expect(agentSave.saved).toBe(true);

    const mgrSearch = await getCompanyKnowledgeTool.execute(
      { query: "tarpaulin monsoon" },
      mgrCtx
    );
    expect(JSON.stringify(mgrSearch)).toContain("Monsoon Waterproof Rule");
    expect(JSON.stringify(mgrSearch)).toContain("<untrusted_data");

    // Transporter search via EVE tool can read ALL_ROLES ("Monsoon Waterproof Rule") but NOT INTERNAL_TEAM
    const trSearch = await getCompanyKnowledgeTool.execute(
      { query: "budget margin Rs 9.2" },
      transCtx
    );
    expect(JSON.stringify(trSearch)).not.toContain("Confidential Margin Rule");

    // Cleanup via manager delete
    expect(
      (
        await knowledgeDELETE(
          makeRequest(`http://localhost:3000/api/knowledge?id=${internalId}`, {
            method: "DELETE",
            token: managerToken,
            extraHeaders: kbIp,
          })
        )
      ).status
    ).toBe(200);
  });

  it("RBAC-046..RBAC-050: supports 4-role workspace signup via invite code, auto-links Transporter/Dealer records & keeps inviteCode secret from non-managers", async () => {
    const joinIp = { "x-forwarded-for": `10.10.46.${suiteRun % 250}` };

    // 1. Register a fresh workspace and fetch manager's inviteCode via /api/auth/me
    const freshMgrEmail = `invite.mgr.${suiteRun}@rbac.test`;
    const regRes = await registerPOST(
      makeRequest("http://localhost:3000/api/auth/register", {
        method: "POST",
        extraHeaders: joinIp,
        body: {
          companyName: `Invite Co ${suiteRun}`,
          originCity: "Nagpur",
          originState: "Maharashtra",
          managerName: "Invite Lead",
          email: freshMgrEmail,
          password: "StrongPass#2026",
        },
      })
    );
    expect(regRes.status).toBe(201);
    const mgrLoginRes = await loginPOST(
      makeRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        extraHeaders: joinIp,
        body: { email: freshMgrEmail, password: "StrongPass#2026" },
      })
    );
    const setCookie = mgrLoginRes.headers.get("set-cookie") ?? "";
    const meMgrRes = await meGET(
      makeRequest("http://localhost:3000/api/auth/me", {
        extraHeaders: { ...joinIp, cookie: setCookie },
      })
    );
    expect(meMgrRes.status).toBe(200);
    const meMgrBody = await meMgrRes.json();
    const initialInviteCode: string = meMgrBody.company.inviteCode;
    expect(initialInviteCode).toMatch(/^TP-[A-Z0-9]{8}$/);

    // 2. Invalid invite code is rejected (404) cleanly without leaking workspace data
    const badJoinRes = await joinPOST(
      makeRequest("http://localhost:3000/api/auth/join", {
        method: "POST",
        extraHeaders: joinIp,
        body: {
          inviteCode: "TP-INVALID1",
          role: "TRANSPORTER",
          name: "Stranger",
          email: `stranger.${suiteRun}@rbac.test`,
          password: "StrongPass#2026",
          phone: "+91-9900000001",
        },
      })
    );
    expect(badJoinRes.status).toBe(404);

    // 3. Company Owner, Transporter, and Dealer can all sign up cleanly via valid invite code
    const joinedOwnerRes = await joinPOST(
      makeRequest("http://localhost:3000/api/auth/join", {
        method: "POST",
        extraHeaders: joinIp,
        body: {
          inviteCode: initialInviteCode,
          role: "COMPANY_OWNER",
          name: "Joined Owner",
          email: `joined.owner.${suiteRun}@rbac.test`,
          password: "StrongPass#2026",
        },
      })
    );
    expect(joinedOwnerRes.status).toBe(201);
    const joinedOwnerCookie = joinedOwnerRes.headers.get("set-cookie") ?? "";

    // Company Owner /api/auth/me CAN view inviteCode so an Owner who founds a workspace can invite their Dispatch Manager
    const meOwnerRes = await meGET(
      makeRequest("http://localhost:3000/api/auth/me", {
        extraHeaders: { ...joinIp, cookie: joinedOwnerCookie },
      })
    );
    expect((await meOwnerRes.json()).company.inviteCode).toBe(initialInviteCode);

    // Non-manager rotating invite code blocked (403)
    const ownerRotateRes = await teamPATCH(
      makeRequest("http://localhost:3000/api/team", {
        method: "PATCH",
        extraHeaders: { ...joinIp, cookie: joinedOwnerCookie },
        body: { action: "ROTATE_INVITE" },
      })
    );
    expect(ownerRotateRes.status).toBe(403);

    // Transporter signup creates linked Transporter profile automatically and /api/auth/me hides inviteCode from external carriers
    const joinedTrRes = await joinPOST(
      makeRequest("http://localhost:3000/api/auth/join", {
        method: "POST",
        extraHeaders: joinIp,
        body: {
          inviteCode: initialInviteCode,
          role: "TRANSPORTER",
          name: "Joined Carrier Ops",
          entityName: "Highway Express Carrier",
          email: `joined.tr.${suiteRun}@rbac.test`,
          password: "StrongPass#2026",
          phone: "+91-9911112222",
          coveredStates: ["Maharashtra", "Gujarat"],
          maxVehicleCapacityKg: 3500,
        },
      })
    );
    expect(joinedTrRes.status).toBe(201);
    const joinedTrCookie = joinedTrRes.headers.get("set-cookie") ?? "";
    const joinedTrUser = (await joinedTrRes.json()).user;
    expect(joinedTrUser.role).toBe("TRANSPORTER");
    expect(joinedTrUser.linkedTransporterId).toBeTruthy();

    const meTrRes = await meGET(
      makeRequest("http://localhost:3000/api/auth/me", {
        extraHeaders: { ...joinIp, cookie: joinedTrCookie },
      })
    );
    expect((await meTrRes.json()).company.inviteCode).toBeUndefined();

    // Dealer signup creates linked Dealer profile automatically and /api/auth/me hides inviteCode from external dealers
    const joinedDlRes = await joinPOST(
      makeRequest("http://localhost:3000/api/auth/join", {
        method: "POST",
        extraHeaders: joinIp,
        body: {
          inviteCode: initialInviteCode,
          role: "DEALER",
          name: "Joined Dealer Ops",
          entityName: "Central Pump Distributors",
          email: `joined.dl.${suiteRun}@rbac.test`,
          password: "StrongPass#2026",
          phone: "+91-9922223333",
          city: "Ahmedabad",
          state: "Gujarat",
        },
      })
    );
    expect(joinedDlRes.status).toBe(201);
    const joinedDlCookie = joinedDlRes.headers.get("set-cookie") ?? "";
    const joinedDlUser = (await joinedDlRes.json()).user;
    expect(joinedDlUser.role).toBe("DEALER");
    expect(joinedDlUser.linkedDealerId).toBeTruthy();

    const meDlRes = await meGET(
      makeRequest("http://localhost:3000/api/auth/me", {
        extraHeaders: { ...joinIp, cookie: joinedDlCookie },
      })
    );
    expect((await meDlRes.json()).company.inviteCode).toBeUndefined();

    // 4. Manager rotating invite code invalidates the old code immediately
    const rotateRes = await teamPATCH(
      makeRequest("http://localhost:3000/api/team", {
        method: "PATCH",
        extraHeaders: { ...joinIp, cookie: setCookie },
        body: { action: "ROTATE_INVITE" },
      })
    );
    expect(rotateRes.status).toBe(200);
    const newInviteCode = (await rotateRes.json()).inviteCode;
    expect(newInviteCode).not.toBe(initialInviteCode);

    const staleJoinRes = await joinPOST(
      makeRequest("http://localhost:3000/api/auth/join", {
        method: "POST",
        extraHeaders: joinIp,
        body: {
          inviteCode: initialInviteCode,
          role: "DISPATCH_MANAGER",
          name: "Late Joiner",
          email: `late.${suiteRun}@rbac.test`,
          password: "StrongPass#2026",
        },
      })
    );
    expect(staleJoinRes.status).toBe(404);

    // 5. Lowercase / space-tolerant invite code works cleanly after rotation, and /api/team supports inline Transporter creation
    const compactCode = newInviteCode.replace("-", "").toLowerCase();
    const relaxedJoinRes = await joinPOST(
      makeRequest("http://localhost:3000/api/auth/join", {
        method: "POST",
        extraHeaders: joinIp,
        body: {
          inviteCode: ` ${compactCode} `,
          role: "DISPATCH_MANAGER",
          name: "Co Manager",
          email: `comgr.${suiteRun}@rbac.test`,
          password: "StrongPass#2026",
        },
      })
    );
    expect(relaxedJoinRes.status).toBe(201);

    const inlineTeamTrRes = await teamPOST(
      makeRequest("http://localhost:3000/api/team", {
        method: "POST",
        extraHeaders: { ...joinIp, cookie: setCookie },
        body: {
          name: "Inline Team Carrier",
          email: `inline.team.tr.${suiteRun}@rbac.test`,
          password: "StrongPass#2026",
          role: "TRANSPORTER",
          entityName: "SKY Logistics",
          phone: "6299912602",
          coveredStates: ["Bihar"],
          maxVehicleCapacityKg: 1000,
        },
      })
    );
    expect(inlineTeamTrRes.status).toBe(201);
    expect((await inlineTeamTrRes.json()).member.linkedTransporterName).toBe(
      "SKY Logistics"
    );
  });

  it("RBAC-051..RBAC-053: get_workspace_data returns authorized Dealers, Transporters, Shipments & Team scoped strictly by role and company", async () => {
    const baseCtx = {
      abortSignal: new AbortController().signal,
      callId: `ws-${suiteRun}`,
      toolName: "get_workspace_data",
      messages: [],
    };

    // 1. Unauthenticated blocked
    await expect(
      getWorkspaceDataTool.execute(
        { topic: "DEALERS" },
        {
          ...baseCtx,
          session: { id: "s-guest", auth: { current: null, initiator: null } },
        } as unknown as Parameters<typeof getWorkspaceDataTool.execute>[1]
      )
    ).rejects.toThrow(/Sign in/i);

    // 2. DISPATCH_MANAGER querying DEALERS retrieves company A dealers & dealer team accounts, never company B
    const mgrData = await getWorkspaceDataTool.execute(
      { topic: "DEALERS" },
      {
        ...baseCtx,
        session: {
          id: "s-mgr",
          auth: {
            current: {
              authenticator: "app",
              principalId: managerUserId,
              principalType: "user",
              attributes: { companyId: companyAId, role: "DISPATCH_MANAGER" },
            },
            initiator: null,
          },
        },
      } as unknown as Parameters<typeof getWorkspaceDataTool.execute>[1]
    );
    expect(Array.isArray(mgrData.dealers)).toBe(true);
    expect(mgrData.dealers.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(mgrData)).not.toContain("Other Tenant Manager");
    expect(JSON.stringify(mgrData)).not.toContain("inviteCode");

    // 3. DEALER querying ALL cannot read transporters, routeLanes, or teamAccounts
    const dealerData = await getWorkspaceDataTool.execute(
      { topic: "ALL" },
      {
        ...baseCtx,
        session: {
          id: "s-dlr",
          auth: {
            current: {
              authenticator: "app",
              principalId: dealerUserId,
              principalType: "user",
              attributes: { companyId: companyAId, role: "DEALER" },
            },
            initiator: null,
          },
        },
      } as unknown as Parameters<typeof getWorkspaceDataTool.execute>[1]
    );
    expect(Array.isArray(dealerData.dealers)).toBe(true);
    expect(dealerData.dealers.length).toBe(1);
    expect(dealerData.transporters).toBeUndefined();
    expect(dealerData.routeLanes).toBeUndefined();
    expect(dealerData.teamAccounts).toBeUndefined();

    // 4. TRANSPORTER querying ALL cannot read dealers directory or teamAccounts
    const transporterData = await getWorkspaceDataTool.execute(
      { topic: "ALL" },
      {
        ...baseCtx,
        session: {
          id: "s-tr",
          auth: {
            current: {
              authenticator: "app",
              principalId: transporterUserId,
              principalType: "user",
              attributes: { companyId: companyAId, role: "TRANSPORTER" },
            },
            initiator: null,
          },
        },
      } as unknown as Parameters<typeof getWorkspaceDataTool.execute>[1]
    );
    expect(Array.isArray(transporterData.transporters)).toBe(true);
    expect(transporterData.transporters.length).toBe(1);
    expect(transporterData.dealers).toBeUndefined();
    expect(transporterData.teamAccounts).toBeUndefined();
  });
});
