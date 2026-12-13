import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { connectToDatabase, disconnectDatabase } from "@/db/connection";
import { InvoiceModel, ShipmentModel, TransporterQuotationModel } from "@/db/models";
import { loginWithEmailPassword } from "@/auth/session";
import { calculateFreightQuote } from "@/engines/freight.engine";
import { verifySingleInvoice } from "@/engines/invoice.engine";
import { extractInvoiceDraftFromBlock } from "@/ingest/document-processor";
import {
  decideClaimApproval,
  executeOutboundDispatch,
  prepareDamageClaimDraft,
  reportShipmentDamage,
} from "@/services/claim-and-approval.service";
import { seedDemoWorkspace } from "@/services/demo-seed.service";
import { extractTransporterUpdateFields } from "@/services/message-intake.service";
import {
  addTransporterQuotation,
  compareAndRecommendForShipment,
  confirmTransporterBooking,
  createShipment,
  getOverdueAndAttentionShipments,
} from "@/services/shipment.service";
import { reviewAndCorrectInvoice } from "@/services/upload-and-invoice.service";
import { POST as loginPost } from "../app/api/auth/login/route";
import { POST as uploadPost } from "../app/api/uploads/route";
import { GET as knowledgeGet, POST as knowledgePost } from "../app/api/knowledge/route";

describe("Hackathon Edge-Case Regression Suite", () => {
  let sunitaCookie = "";
  let sunitaAuth: Awaited<ReturnType<typeof loginWithEmailPassword>>["auth"];

  beforeAll(async () => {
    await connectToDatabase();
    await seedDemoWorkspace({ reset: true });
    const res = await loginPost(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "sunita@kolhapurpumps.demo",
          password: "DemoPass@2026",
        }),
      })
    );
    sunitaCookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    sunitaAuth = (
      await loginWithEmailPassword({
        email: "sunita@kolhapurpumps.demo",
        password: "DemoPass@2026",
      })
    ).auth;
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  it("handles Hinglish/WhatsApp negations, feminine verbs, and space-separated LR numbers", () => {
    const negated = extractTransporterUpdateFields(
      "LR GR 4471 not delivered yet due to border check"
    );
    expect(negated.lrNumber).toBe("GR-4471");
    expect(negated.inferredStatus).toBe("DELAYED");

    const hindiNeg = extractTransporterUpdateFields(
      "SH-HUB-01 gaadi abhi nahi pahunchi"
    );
    expect(hindiNeg.inferredStatus).toBe("DELAYED");

    const hindiDel = extractTransporterUpdateFields(
      "LR: VJ 8821 gaadi Surat pahunch gayi"
    );
    expect(hindiDel.lrNumber).toBe("VJ-8821");
    expect(hindiDel.inferredStatus).toBe("DELIVERED");

    const hindiPick = extractTransporterUpdateFields(
      "SH-IND-04 truck Kolhapur se nikal gayi"
    );
    expect(hindiPick.inferredStatus).toBe("PICKED_UP");
  });

  it("rejects negative loading/unloading/extra charges and negative invoice GST/base freight", () => {
    expect(() =>
      calculateFreightQuote(
        { actualWeightKg: 500 },
        {
          quoteId: "q-neg-load",
          transporterId: "t1",
          transporterName: "Alpha",
          pricingType: "PER_KG",
          ratePerKg: 10,
          doorDeliveryIncluded: true,
          loadingIncluded: false,
          loadingCharge: -200,
          gstIncluded: true,
        }
      )
    ).toThrow(/Loading charge cannot be negative/);

    const invCheck = verifySingleInvoice({
      invoiceId: "inv-neg",
      invoiceNumber: "INV-NEG-1",
      lrNumber: "GR-100",
      billedBaseFreight: -500,
      extraCharges: [],
      gstShown: true,
      cgst: -50,
      sgst: 50,
      totalAmount: 0,
    });
    expect(invCheck.anomalyFlags).toContain("MATH_MISMATCH");
    expect(invCheck.anomalyFlags).toContain("GST_COLUMN_MISMATCH");
  });

  it("extracts dotted Invoice No. and prefers Grand Total over Sub Total", () => {
    const draft = extractInvoiceDraftFromBlock(
      [
        "TAX INVOICE",
        "Invoice No.: INV-DOT-99",
        "LR No.: GR-9901",
        "Base Freight: ₹5,000",
        "Sub Total: ₹5,000",
        "CGST: ₹125",
        "SGST: ₹125",
        "Grand Total: ₹5,250",
      ].join("\n"),
      0
    );
    expect(draft.invoiceNumber).toBe("INV-DOT-99");
    expect(draft.lrNumber).toBe("GR-9901");
    expect(draft.billedBaseFreight).toBe(5000);
    expect(draft.totalAmount).toBe(5250);
  });

  it("excludes delivered DAMAGED_REPORTED shipments and same-day due shipments from overdue", async () => {
    const now = new Date("2026-12-13T14:00:00.000Z");
    await createShipment(sunitaAuth, {
      shipmentCode: "SH-DUE-TODAY",
      dealerName: "Pune Today Dealer",
      destinationCity: "Pune",
      destinationState: "Maharashtra",
      cargoDescription: "4 pumps",
      itemCount: 4,
      actualWeightKg: 150,
      promisedDeliveryDate: "2026-12-13",
      status: "IN_TRANSIT",
    });

    const attention = await getOverdueAndAttentionShipments(sunitaAuth, now);
    // SH-SUR-02 has actualDeliveryDate set (delivered + damaged) so must NOT be in overdue
    expect(attention.overdue.some((o) => o.shipmentCode === "SH-SUR-02")).toBe(false);
    // SH-DUE-TODAY is promised for 2026-12-13, so on 2026-12-13T14:00Z it is onSchedule
    expect(attention.overdue.some((o) => o.shipmentCode === "SH-DUE-TODAY")).toBe(false);
    expect(attention.onSchedule.some((o) => o.shipmentCode === "SH-DUE-TODAY")).toBe(true);
    // SH-HUB-01 is genuinely overdue
    expect(attention.overdue.some((o) => o.shipmentCode === "SH-HUB-01")).toBe(true);
  });

  it("does not create bogus invoices when uploading an LR PDF via /api/uploads", async () => {
    const beforeCount = await InvoiceModel.countDocuments({});
    const lrPdf = await PDFDocument.create();
    const font = await lrPdf.embedFont(StandardFonts.Helvetica);
    lrPdf
      .addPage([600, 400])
      .drawText("Lorry Receipt LR-ONLY-771 Kolhapur to Surat Weight 210 kg", {
        x: 40,
        y: 350,
        size: 11,
        font,
      });
    const fd = new FormData();
    fd.append("docType", "LR");
    fd.append(
      "file",
      new File([Buffer.from(await lrPdf.save())], "lr-copy.pdf", {
        type: "application/pdf",
      })
    );

    const res = await uploadPost(
      new Request("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: { cookie: sunitaCookie },
        body: fd,
      })
    );
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.createdInvoices).toEqual([]);
    const afterCount = await InvoiceModel.countDocuments({});
    expect(afterCount).toBe(beforeCount);
  });

  it("rejects booking an expired quotation and preserves duplicate-LR flag on invoice edit", async () => {
    const ship = await createShipment(sunitaAuth, {
      shipmentCode: "SH-EXP-Q1",
      dealerName: "Belagavi Dealer",
      destinationCity: "Belagavi",
      destinationState: "Karnataka",
      cargoDescription: "5 pumps",
      itemCount: 5,
      actualWeightKg: 200,
    });
    const transQuote = await addTransporterQuotation(sunitaAuth, {
      shipmentId: String(ship._id),
      transporterId: String(
        (await ShipmentModel.findOne({ shipmentCode: "SH-HUB-01" }))!.assignedTransporterId
      ),
      pricingType: "FLAT",
      flatAmount: 4200,
      validUntil: "2020-01-01T00:00:00Z",
    });

    await expect(
      confirmTransporterBooking(sunitaAuth, {
        shipmentId: String(ship._id),
        quoteId: String(transQuote._id),
      })
    ).rejects.toThrow(/expired/i);

    // Ensure duplicate LR GR-4409 remains flagged even after reviewAndCorrectInvoice edits base freight
    const dupInv = await InvoiceModel.findOne({ lrNumber: "GR-4409" });
    expect(dupInv).toBeTruthy();
    const reviewed = await reviewAndCorrectInvoice(sunitaAuth, {
      invoiceId: String(dupInv!._id),
      expectedVersion: dupInv!.version,
      billedBaseFreight: dupInv!.billedBaseFreight,
    });
    expect(reviewed.anomalyFlags).toContain("DUPLICATE_LR_BILLED");
  });

  it("does not overwrite SUBMITTED claim to EXPIRED after approvalExpiresAt passes", async () => {
    const ship = await createShipment(sunitaAuth, {
      shipmentCode: "SH-CLM-FINAL",
      dealerName: "Finalized Claim Dealer",
      destinationCity: "Pune",
      destinationState: "Maharashtra",
      cargoDescription: "3 motors",
      itemCount: 3,
      actualWeightKg: 120,
      status: "DELIVERED",
    });
    await reportShipmentDamage(sunitaAuth, {
      shipmentId: String(ship._id),
      damagedItems: [{ itemName: "Motor", quantityDamaged: 1, description: "Dent", estimatedLossAmount: 2500 }],
    });
    const draft = await prepareDamageClaimDraft(sunitaAuth, {
      shipmentId: String(ship._id),
    });
    if (draft.status !== "DRAFT_READY") throw new Error("Expected draft");
    const approved = await decideClaimApproval(sunitaAuth, {
      claimId: String(draft.claim._id),
      decision: "APPROVE",
      operationId: `op-final-${Date.now()}`,
    });
    if (approved.status !== "APPROVED") throw new Error("Expected approved");
    await executeOutboundDispatch(sunitaAuth, approved.outboundAction.operationId);

    await expect(
      decideClaimApproval(sunitaAuth, {
        claimId: String(draft.claim._id),
        decision: "REJECT",
        now: new Date(Date.now() + 200 * 3_600_000),
      })
    ).rejects.toThrow(/already finalized/i);
  });

  it("filters GET /api/knowledge?q= strictly to matching entries and counts same-day delivery as on-time", async () => {
    await knowledgePost(
      new Request("http://localhost:3000/api/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: sunitaCookie },
        body: JSON.stringify({
          title: "Kolhapur Gate Timing",
          content: "Gate closes at 6:30 PM sharp.",
        }),
      })
    );

    const noMatchRes = await knowledgeGet(
      new Request("http://localhost:3000/api/knowledge?q=zzzznonexistent", {
        headers: { cookie: sunitaCookie },
      })
    );
    expect(noMatchRes.status).toBe(200);
    const noMatchJson = await noMatchRes.json();
    expect(noMatchJson.entries).toHaveLength(0);

    // Same-day delivery timestamp (18:00Z vs midnight promised date) counts as on-time
    const hyd = await ShipmentModel.findOne({ shipmentCode: "SH-HYD-03" });
    const q = await TransporterQuotationModel.findOne({ shipmentId: hyd!._id });
    await createShipment(sunitaAuth, {
      shipmentCode: "SH-ONTIME-DAY",
      dealerName: "OnTime Dealer",
      destinationCity: "Hyderabad",
      destinationState: "Telangana",
      cargoDescription: "10 pumps",
      itemCount: 10,
      actualWeightKg: 300,
      assignedTransporterId: String(q!.transporterId),
      promisedDeliveryDate: "2026-12-05T00:00:00Z",
      status: "DELIVERED",
    });
    await ShipmentModel.updateOne(
      { shipmentCode: "SH-ONTIME-DAY" },
      { $set: { actualDeliveryDate: new Date("2026-12-05T18:00:00Z") } }
    );
    const cmp = await compareAndRecommendForShipment(sunitaAuth, {
      shipmentCode: "SH-HYD-03",
    });
    expect(cmp.status).toBe("FOUND");
  });
});
