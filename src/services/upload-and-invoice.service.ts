import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { connectToDatabase } from "@/db/connection";
import {
  CompanyModel,
  DocumentRecordModel,
  InvoiceModel,
  ShipmentModel,
  TransporterModel,
  TransporterQuotationModel,
  UploadSessionModel,
} from "@/db/models";
import { recordAuditLog, updateWithOptimisticLock } from "@/db/optimistic";
import {
  assertSameCompany,
  buildInvoiceScopeFilter,
  requireRole,
} from "@/auth/rbac";
import { AuthorizationError, type AuthContext } from "@/auth/types";
import {
  auditInvoiceBatch,
  verifySingleInvoice,
  type ExpectedQuoteBenchmark,
  type InvoiceRecordInput,
} from "@/engines/invoice.engine";
import { calculateFreightQuote } from "@/engines/freight.engine";
import {
  parseHistoricalSpreadsheet,
  processImageWithOcr,
  processPdfInvoiceBuffer,
  type PdfExtractionOutcome,
} from "@/ingest/document-processor";
import {
  saveBufferSafely,
  validateUploadedBuffer,
} from "@/ingest/file-validator";
import { ResourceNotFoundError, toObjectId, ValidationError } from "@/lib/errors";

export async function ingestUploadedDocument(
  auth: AuthContext,
  params: {
    filename: string;
    mimeType?: string;
    buffer: Buffer;
    docType: "INVOICE_PDF" | "LR" | "QUOTATION" | "EXCEL_HISTORY" | "DAMAGE_PHOTO";
    linkedShipmentId?: string | null;
    billingPeriod?: string;
    storageRoot?: string;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER", "DEALER", "TRANSPORTER"]);
  if (
    (auth.role === "DEALER" && params.docType !== "DAMAGE_PHOTO") ||
    (auth.role === "TRANSPORTER" &&
      !["LR", "QUOTATION", "DAMAGE_PHOTO"].includes(params.docType))
  ) {
    throw new AuthorizationError(
      `Role '${auth.role}' cannot upload document type '${params.docType}'.`
    );
  }

  await connectToDatabase();
  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);

  let linkedShipmentObjId: mongoose.Types.ObjectId | null = null;
  if (params.linkedShipmentId) {
    linkedShipmentObjId = toObjectId(params.linkedShipmentId, "linkedShipmentId");
    const shipment = await ShipmentModel.findById(linkedShipmentObjId);
    if (!shipment) throw new ResourceNotFoundError("Linked shipment not found.");
    assertSameCompany(auth, shipment.companyId);
    if (
      auth.role === "DEALER" &&
      String(shipment.dealerId) !== String(auth.linkedDealerId)
    ) {
      throw new AuthorizationError(
        "Dealers can only upload damage photos for their own shipments."
      );
    }
    if (
      auth.role === "TRANSPORTER" &&
      String(shipment.assignedTransporterId) !== String(auth.linkedTransporterId)
    ) {
      throw new AuthorizationError(
        "Transporters can only upload documents for shipments assigned to them."
      );
    }
  }

  const validation = validateUploadedBuffer({
    filename: params.filename,
    mimeType: params.mimeType,
    buffer: params.buffer,
  });

  if (!validation.ok) {
    return {
      accepted: false as const,
      error: validation.error,
    };
  }

  // SHA-256 duplicate upload detection (Category 1 #6)
  const existingDoc = await DocumentRecordModel.findOne({
    companyId: companyObjId,
    sha256Hash: validation.sha256Hash,
  });
  if (existingDoc) {
    return {
      accepted: false as const,
      duplicateUpload: true,
      existingDocumentId: String(existingDoc._id),
      error: {
        code: "DUPLICATE_UPLOAD",
        message: `Duplicate file detected: '${params.filename}' matches previously uploaded '${existingDoc.originalFilename}' (SHA-256 ${validation.sha256Hash.slice(0, 12)}).`,
      },
    };
  }

  const storagePath = await saveBufferSafely({
    companyId: auth.companyId,
    sha256Hash: validation.sha256Hash,
    safeFilename: validation.safeFilename,
    buffer: params.buffer,
    storageRoot: params.storageRoot,
  });

  if (validation.kind === "XLSX" || validation.kind === "CSV") {
    const parsed = await parseHistoricalSpreadsheet(params.buffer, validation.kind);
    const docRecord = await DocumentRecordModel.create({
      companyId: companyObjId,
      uploadedByUserId: new mongoose.Types.ObjectId(auth.userId),
      docType: params.docType,
      originalFilename: validation.safeFilename,
      mimeType: validation.mimeType,
      sizeBytes: validation.sizeBytes,
      sha256Hash: validation.sha256Hash,
      storagePath,
      processingStatus: parsed.invalidCount > 0 ? "NEEDS_REVIEW" : "EXTRACTED",
      pageCount: 1,
      splitChildCount: parsed.rows.length,
      linkedShipmentId: linkedShipmentObjId,
    });

    const company = await CompanyModel.findById(companyObjId).lean();
    const createdShipments: string[] = [];
    for (const row of parsed.rows) {
      if (row.errors.length > 0 || !row.destinationCity) continue;
      const code =
        row.shipmentCode?.toUpperCase() ||
        `HIST-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
      const exists = await ShipmentModel.findOne({
        companyId: companyObjId,
        shipmentCode: code,
      });
      if (exists) continue;
      const created = await ShipmentModel.create({
        companyId: companyObjId,
        shipmentCode: code,
        dealerName: row.dealerName ?? "Imported Dealer",
        originCity: company?.originCity ?? "Origin",
        originState: company?.originState ?? "Unspecified",
        destinationCity: row.destinationCity,
        destinationState: row.destinationState ?? "Unspecified",
        cargoDescription: row.cargoDescription ?? "Imported consignment",
        itemCount: row.itemCount ?? 1,
        actualWeightKg: row.weightKg ?? 100,
        lrNumber: row.lrNumber?.toUpperCase() ?? null,
        promisedDeliveryDate: row.promisedDate ? new Date(row.promisedDate) : null,
        status: "DELIVERED",
      });
      createdShipments.push(created.shipmentCode);
    }

    await recordAuditLog({
      companyId: auth.companyId,
      actorUserId: auth.userId,
      actorRole: auth.role,
      action: "INGEST_SPREADSHEET",
      resourceType: "DocumentRecord",
      resourceId: String(docRecord._id),
      afterSnapshot: {
        rowsTotal: parsed.rows.length,
        invalidCount: parsed.invalidCount,
        createdShipmentsCount: createdShipments.length,
      },
    });

    return {
      accepted: true as const,
      document: docRecord,
      spreadsheetSummary: {
        totalRows: parsed.rows.length,
        invalidCount: parsed.invalidCount,
        createdShipments,
        rows: parsed.rows,
      },
      createdInvoices: [],
    };
  }

  if (params.docType === "DAMAGE_PHOTO") {
    const docRecord = await DocumentRecordModel.create({
      companyId: companyObjId,
      uploadedByUserId: new mongoose.Types.ObjectId(auth.userId),
      docType: "DAMAGE_PHOTO",
      originalFilename: validation.safeFilename,
      mimeType: validation.mimeType,
      sizeBytes: validation.sizeBytes,
      sha256Hash: validation.sha256Hash,
      storagePath,
      processingStatus: "EXTRACTED",
      pageCount: 1,
      linkedShipmentId: linkedShipmentObjId,
    });
    return {
      accepted: true as const,
      document: docRecord,
      createdInvoices: [],
    };
  }

  // PDF or scanned image invoice extraction
  const outcome: PdfExtractionOutcome =
    validation.kind === "PDF"
      ? await processPdfInvoiceBuffer(params.buffer)
      : await processImageWithOcr(params.buffer);

  const docRecord = await DocumentRecordModel.create({
    companyId: companyObjId,
    uploadedByUserId: new mongoose.Types.ObjectId(auth.userId),
    docType: params.docType,
    originalFilename: validation.safeFilename,
    mimeType: validation.mimeType,
    sizeBytes: validation.sizeBytes,
    sha256Hash: validation.sha256Hash,
    storagePath,
    processingStatus: outcome.status,
    pageCount: outcome.pageCount,
    splitChildCount: outcome.invoices.length,
    ocrConfidence: outcome.invoices[0]?.ocrConfidence ?? null,
    rawTextSnippet: outcome.rawText.slice(0, 1000),
    failureReason: outcome.failureReason ?? "",
    linkedShipmentId: params.linkedShipmentId
      ? new mongoose.Types.ObjectId(params.linkedShipmentId)
      : null,
  });

  if (outcome.promptInjectionSignals.length > 0) {
    await recordAuditLog({
      companyId: auth.companyId,
      actorUserId: auth.userId,
      actorRole: auth.role,
      action: "PROMPT_INJECTION_SIGNAL_IN_DOCUMENT",
      resourceType: "DocumentRecord",
      resourceId: String(docRecord._id),
      metadata: { signals: outcome.promptInjectionSignals },
    });
  }

  if (
    outcome.status === "FAILED_CORRUPTED" ||
    outcome.status === "FAILED_PASSWORD_PROTECTED" ||
    outcome.status === "FAILED_POOR_QUALITY"
  ) {
    return {
      accepted: false as const,
      document: docRecord,
      error: {
        code: outcome.status,
        message: outcome.failureReason || "Document processing failed.",
      },
    };
  }

  const createdInvoices = [];
  if (params.docType === "INVOICE_PDF") {
    const [existingInvoicesRaw, shipmentsWithLr, companyTransporters, benchmarksByLr] =
      await Promise.all([
        InvoiceModel.find({ companyId: companyObjId })
          .select("lrNumber invoiceNumber")
          .lean(),
        ShipmentModel.find({ companyId: companyObjId, lrNumber: { $ne: null } })
          .select("_id lrNumber assignedTransporterId")
          .lean(),
        TransporterModel.find({ companyId: companyObjId })
          .select("_id name")
          .lean(),
        buildBenchmarksByLr(companyObjId),
      ]);

    const existingInvoices: Array<{ lrNumber?: string | null; invoiceNumber: string }> =
      existingInvoicesRaw.map((e) => ({
        lrNumber: e.lrNumber,
        invoiceNumber: e.invoiceNumber,
      }));
    const shipmentByLr = new Map(
      shipmentsWithLr
        .filter((s) => Boolean(s.lrNumber))
        .map((s) => [s.lrNumber!.toUpperCase(), s])
    );

    const parseSafeDate = (raw: string | null): Date | null => {
      if (!raw) return null;
      const d = new Date(raw);
      return Number.isNaN(d.getTime()) ? null : d;
    };

    for (const draft of outcome.invoices) {
      const normalizedLr = draft.lrNumber?.toUpperCase() ?? null;
      const linkedShipment = normalizedLr ? shipmentByLr.get(normalizedLr) ?? null : null;
      const draftTransporterLower = draft.transporterName?.trim().toLowerCase() ?? "";
      const matchedTransporter = draftTransporterLower
        ? companyTransporters.find((t) =>
            t.name.toLowerCase().includes(draftTransporterLower)
          ) ?? null
        : null;

      const dupNums = normalizedLr
        ? [
            ...existingInvoices
              .filter((e) => e.lrNumber === normalizedLr)
              .map((e) => e.invoiceNumber),
            draft.invoiceNumber,
          ]
        : [];

      const verification = verifySingleInvoice(
        {
          invoiceId: "draft",
          invoiceNumber: draft.invoiceNumber,
          lrNumber: normalizedLr,
          shipmentId: linkedShipment ? String(linkedShipment._id) : null,
          billedBaseFreight: draft.billedBaseFreight,
          extraCharges: draft.extraCharges,
          gstShown: draft.gstShown,
          cgst: draft.cgst,
          sgst: draft.sgst,
          igst: draft.igst,
          totalAmount: draft.totalAmount,
          ocrConfidence: draft.ocrConfidence,
          handwrittenDetected: draft.handwrittenDetected,
        },
        {
          benchmark: normalizedLr ? benchmarksByLr.get(normalizedLr) ?? null : null,
          duplicateInvoiceNumbersForLr: dupNums,
        }
      );

      const savedInv = await InvoiceModel.create({
        companyId: companyObjId,
        documentId: docRecord._id,
        splitIndex: draft.splitIndex,
        invoiceNumber: draft.invoiceNumber,
        lrNumber: normalizedLr,
        shipmentId: linkedShipment?._id ?? null,
        transporterId: matchedTransporter?._id ?? linkedShipment?.assignedTransporterId ?? null,
        transporterName: draft.transporterName ?? "",
        billingPeriod: params.billingPeriod ?? "CURRENT_QUARTER",
        invoiceDate: parseSafeDate(draft.invoiceDate),
        deliveryDate: parseSafeDate(draft.deliveryDate),
        billedBaseFreight: draft.billedBaseFreight,
        extraCharges: draft.extraCharges,
        gstShown: draft.gstShown,
        cgst: draft.cgst,
        sgst: draft.sgst,
        igst: draft.igst,
        totalAmount: draft.totalAmount,
        ocrConfidence: draft.ocrConfidence,
        handwrittenDetected: draft.handwrittenDetected,
        reviewStatus: verification.suggestedStatus,
        anomalyFlags: verification.anomalyFlags,
        findings: [...draft.warnings, ...verification.findings],
      });
      createdInvoices.push(savedInv);
      existingInvoices.push({
        lrNumber: savedInv.lrNumber,
        invoiceNumber: savedInv.invoiceNumber,
      });
    }
  }

  return {
    accepted: true as const,
    document: docRecord,
    createdInvoices,
    promptInjectionSignals: outcome.promptInjectionSignals,
  };
}

async function buildBenchmarksByLr(
  companyObjId: mongoose.Types.ObjectId
): Promise<Map<string, ExpectedQuoteBenchmark>> {
  const shipments = await ShipmentModel.find({
    companyId: companyObjId,
    lrNumber: { $ne: null },
  }).lean();
  const quotes = await TransporterQuotationModel.find({
    companyId: companyObjId,
    status: "SELECTED",
  }).lean();
  const quoteByShipment = new Map(quotes.map((q) => [String(q.shipmentId), q]));
  const map = new Map<string, ExpectedQuoteBenchmark>();

  for (const s of shipments) {
    if (!s.lrNumber) continue;
    const q = quoteByShipment.get(String(s._id));
    if (!q) continue;
    const calc = calculateFreightQuote(
      { actualWeightKg: s.actualWeightKg, volumetricWeightKg: s.volumetricWeightKg },
      {
        quoteId: String(q._id),
        transporterId: String(q.transporterId),
        transporterName: "Selected",
        pricingType: q.pricingType,
        ratePerKg: q.ratePerKg,
        flatAmount: q.flatAmount,
        minChargeableWeightKg: q.minChargeableWeightKg,
        minFlatCharge: q.minFlatCharge,
        doorDeliveryIncluded: q.doorDeliveryIncluded,
        doorDeliveryCharge: q.doorDeliveryCharge,
        loadingIncluded: q.loadingIncluded,
        loadingCharge: q.loadingCharge,
        gstIncluded: q.gstIncluded,
        gstRatePercent: q.gstRatePercent,
      }
    );
    const allowedExtraLabels: string[] = [];
    if (q.doorDeliveryIncluded === false && q.doorDeliveryCharge != null) {
      allowedExtraLabels.push("door delivery");
    }
    if (q.loadingIncluded === false && q.loadingCharge != null) {
      allowedExtraLabels.push("loading");
    }
    if (q.unloadingIncluded === false && q.unloadingCharge != null) {
      allowedExtraLabels.push("unloading");
    }
    for (const ex of q.otherExtras ?? []) {
      if (!ex.included && ex.amount != null && ex.label) {
        allowedExtraLabels.push(ex.label.trim().toLowerCase());
      }
    }
    map.set(s.lrNumber.toUpperCase(), {
      shipmentId: String(s._id),
      lrNumber: s.lrNumber.toUpperCase(),
      expectedBaseFreight: calc.baseFreight,
      allowedExtraLabels,
    });
  }
  return map;
}

export async function reviewAndCorrectInvoice(
  auth: AuthContext,
  input: {
    invoiceId: string;
    expectedVersion: number;
    lrNumber?: string | null;
    billedBaseFreight?: number;
    totalAmount?: number;
    approvePayment?: boolean;
    markExtraChargesAgreed?: Array<{ label: string; agreedTo: boolean }>;
  }
) {
  requireRole(auth, ["DISPATCH_MANAGER"]);
  await connectToDatabase();

  const companyObjId = new mongoose.Types.ObjectId(auth.companyId);
  const current = await InvoiceModel.findOne({
    _id: toObjectId(input.invoiceId, "invoiceId"),
    companyId: companyObjId,
  });
  if (!current) throw new ResourceNotFoundError("Invoice not found.");

  const nextExtras = current.extraCharges.map((ex) => {
    const override = input.markExtraChargesAgreed?.find(
      (o) => o.label.trim().toLowerCase() === ex.label.trim().toLowerCase()
    );
    return {
      label: ex.label,
      amount: ex.amount,
      agreedTo: override ? override.agreedTo : ex.agreedTo ?? null,
    };
  });

  const nextBase = input.billedBaseFreight ?? current.billedBaseFreight;
  const nextTotal = input.totalAmount ?? current.totalAmount;
  const nextLr = input.lrNumber !== undefined ? input.lrNumber : current.lrNumber;
  const normalizedNextLr = nextLr ? nextLr.trim().toUpperCase() : null;

  const [sameLrInvoices, benchmarksByLr] = await Promise.all([
    normalizedNextLr
      ? InvoiceModel.find({
          companyId: companyObjId,
          lrNumber: normalizedNextLr,
        })
          .select("invoiceNumber")
          .lean()
      : Promise.resolve([]),
    normalizedNextLr ? buildBenchmarksByLr(companyObjId) : Promise.resolve(new Map()),
  ]);

  const verification = verifySingleInvoice(
    {
      invoiceId: String(current._id),
      invoiceNumber: current.invoiceNumber,
      lrNumber: normalizedNextLr,
      billedBaseFreight: nextBase,
      extraCharges: nextExtras,
      gstShown: current.gstShown,
      cgst: current.cgst,
      sgst: current.sgst,
      igst: current.igst,
      totalAmount: nextTotal,
      ocrConfidence: 1,
      handwrittenDetected: false,
    },
    {
      benchmark: normalizedNextLr ? benchmarksByLr.get(normalizedNextLr) ?? null : null,
      duplicateInvoiceNumbersForLr: sameLrInvoices.map((i) => i.invoiceNumber),
    }
  );

  const nextStatus = input.approvePayment
    ? "APPROVED"
    : verification.suggestedStatus;

  const updated = await updateWithOptimisticLock(
    InvoiceModel,
    { _id: current._id, companyId: companyObjId },
    input.expectedVersion,
    {
      $set: {
        lrNumber: nextLr ? nextLr.trim().toUpperCase() : null,
        billedBaseFreight: nextBase,
        totalAmount: nextTotal,
        extraCharges: nextExtras,
        reviewStatus: nextStatus,
        anomalyFlags: verification.anomalyFlags,
        findings: verification.findings,
      },
    }
  );

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "REVIEW_INVOICE",
    resourceType: "Invoice",
    resourceId: String(updated._id),
    beforeSnapshot: {
      totalAmount: current.totalAmount,
      reviewStatus: current.reviewStatus,
    },
    afterSnapshot: {
      totalAmount: updated.totalAmount,
      reviewStatus: updated.reviewStatus,
    },
  });

  return updated;
}

export async function runCompanyInvoiceAudit(
  auth: AuthContext,
  options?: {
    billingPeriod?: string;
    previousPeriod?: string;
  }
) {
  await connectToDatabase();
  const scope = buildInvoiceScopeFilter(auth);
  const companyObjId = scope.companyId as mongoose.Types.ObjectId;

  const previousPeriodLabel = options?.previousPeriod?.trim() || "PRIOR_QUARTER";
  const currentFilter: Record<string, unknown> = { companyId: companyObjId };
  if (options?.billingPeriod?.trim()) {
    currentFilter.billingPeriod = options.billingPeriod.trim();
  } else {
    currentFilter.billingPeriod = { $ne: previousPeriodLabel };
  }

  const [invoices, previousInvoices, benchmarksByLr] = await Promise.all([
    InvoiceModel.find(currentFilter).sort({ createdAt: -1 }).lean(),
    InvoiceModel.find({
      companyId: companyObjId,
      billingPeriod: previousPeriodLabel,
    }).lean(),
    buildBenchmarksByLr(companyObjId),
  ]);

  const mapped: InvoiceRecordInput[] = invoices.map((inv) => ({
    invoiceId: String(inv._id),
    invoiceNumber: inv.invoiceNumber,
    lrNumber: inv.lrNumber,
    shipmentId: inv.shipmentId ? String(inv.shipmentId) : null,
    transporterId: inv.transporterId ? String(inv.transporterId) : null,
    transporterName: inv.transporterName,
    invoiceDate: inv.invoiceDate,
    deliveryDate: inv.deliveryDate,
    billedBaseFreight: inv.billedBaseFreight,
    extraCharges: inv.extraCharges.map((e) => ({
      label: e.label,
      amount: e.amount,
      agreedTo: e.agreedTo,
    })),
    gstShown: inv.gstShown,
    cgst: inv.cgst,
    sgst: inv.sgst,
    igst: inv.igst,
    totalAmount: inv.totalAmount,
    ocrConfidence: inv.ocrConfidence,
    handwrittenDetected: inv.handwrittenDetected,
  }));

  const prevTotal =
    previousInvoices.length > 0
      ? previousInvoices.reduce((s, x) => s + x.totalAmount, 0)
      : null;

  return auditInvoiceBatch({
    invoices: mapped,
    benchmarksByLr,
    previousPeriodTotal: prevTotal,
    previousPeriodCount: previousInvoices.length > 0 ? previousInvoices.length : null,
  });
}

// Resumable chunked uploads (Category 1 #9)
export async function initResumableUpload(
  auth: AuthContext,
  params: { filename: string; totalSizeBytes: number; totalChunks: number }
) {
  requireRole(auth, ["DISPATCH_MANAGER", "DEALER", "TRANSPORTER"]);
  await connectToDatabase();
  const uploadSessionId = `up-${crypto.randomUUID()}`;
  const tempDir = path.join(os.tmpdir(), "truck-puzzle-chunks", uploadSessionId);
  await fs.mkdir(tempDir, { recursive: true });

  const session = await UploadSessionModel.create({
    companyId: new mongoose.Types.ObjectId(auth.companyId),
    userId: new mongoose.Types.ObjectId(auth.userId),
    uploadSessionId,
    originalFilename: params.filename,
    totalSizeBytes: params.totalSizeBytes,
    totalChunks: params.totalChunks,
    receivedChunks: [],
    tempDir,
    status: "IN_PROGRESS",
  });
  return session;
}

async function resolveAuthorizedUploadSession(
  auth: AuthContext,
  uploadSessionId: string
) {
  requireRole(auth, ["DISPATCH_MANAGER", "DEALER", "TRANSPORTER"]);
  await connectToDatabase();
  const session = await UploadSessionModel.findOne({
    uploadSessionId,
    companyId: new mongoose.Types.ObjectId(auth.companyId),
  });
  if (!session) throw new ResourceNotFoundError("Upload session not found.");
  if (
    String(session.userId) !== auth.userId &&
    auth.role !== "DISPATCH_MANAGER"
  ) {
    throw new AuthorizationError(
      "You are not authorized to access another user's upload session."
    );
  }
  return session;
}

export async function appendResumableChunk(
  auth: AuthContext,
  params: { uploadSessionId: string; chunkIndex: number; chunkBuffer: Buffer }
) {
  const session = await resolveAuthorizedUploadSession(
    auth,
    params.uploadSessionId
  );
  if (params.chunkIndex < 0 || params.chunkIndex >= session.totalChunks) {
    throw new ValidationError("Invalid chunk index.");
  }

  await fs.writeFile(
    path.join(session.tempDir, `chunk_${params.chunkIndex}`),
    params.chunkBuffer
  );
  if (!session.receivedChunks.includes(params.chunkIndex)) {
    session.receivedChunks.push(params.chunkIndex);
    await session.save();
  }
  return {
    uploadSessionId: session.uploadSessionId,
    receivedCount: session.receivedChunks.length,
    totalChunks: session.totalChunks,
    missingChunks: Array.from({ length: session.totalChunks }, (_, i) => i).filter(
      (i) => !session.receivedChunks.includes(i)
    ),
  };
}

export async function completeResumableUpload(
  auth: AuthContext,
  params: {
    uploadSessionId: string;
    docType: "INVOICE_PDF" | "LR" | "QUOTATION" | "EXCEL_HISTORY" | "DAMAGE_PHOTO";
    storageRoot?: string;
  }
) {
  const session = await resolveAuthorizedUploadSession(
    auth,
    params.uploadSessionId
  );
  if (session.receivedChunks.length !== session.totalChunks) {
    throw new ValidationError(
      `Upload incomplete: received ${session.receivedChunks.length}/${session.totalChunks} chunks.`
    );
  }

  const buffers: Buffer[] = [];
  for (let i = 0; i < session.totalChunks; i++) {
    buffers.push(await fs.readFile(path.join(session.tempDir, `chunk_${i}`)));
  }
  const merged = Buffer.concat(buffers);
  session.status = "COMPLETED";
  await session.save();
  await fs.rm(session.tempDir, { recursive: true, force: true });

  return ingestUploadedDocument(auth, {
    filename: session.originalFilename,
    buffer: merged,
    docType: params.docType,
    storageRoot: params.storageRoot,
  });
}
