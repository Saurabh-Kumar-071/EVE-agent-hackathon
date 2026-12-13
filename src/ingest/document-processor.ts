import { PDFDocument } from "pdf-lib";
import ExcelJS from "exceljs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { sanitizeUntrustedContent } from "@/engines/security.engine";

export interface ExtractedInvoiceDraft {
  splitIndex: number;
  invoiceNumber: string;
  lrNumber: string | null;
  transporterName: string | null;
  invoiceDate: string | null;
  deliveryDate: string | null;
  billedBaseFreight: number;
  extraCharges: Array<{ label: string; amount: number; agreedTo: boolean | null }>;
  gstShown: boolean;
  cgst: number | null;
  sgst: number | null;
  igst: number | null;
  totalAmount: number;
  ocrConfidence: number;
  handwrittenDetected: boolean;
  warnings: string[];
  rawSnippet: string;
}

export interface PdfExtractionOutcome {
  status:
    | "EXTRACTED"
    | "NEEDS_REVIEW"
    | "FAILED_CORRUPTED"
    | "FAILED_PASSWORD_PROTECTED"
    | "FAILED_POOR_QUALITY";
  pageCount: number;
  rawText: string;
  wrappedUntrustedText: string;
  promptInjectionSignals: string[];
  invoices: ExtractedInvoiceDraft[];
  failureReason?: string;
}

function parseIndianNumber(raw: string): number | null {
  const cleaned = raw.replace(/[₹,\s]/g, "");
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function parseDateMatch(text: string, regex: RegExp): string | null {
  const m = text.match(regex);
  if (!m?.[1]) return null;
  const candidate = m[1].trim();
  // Support YYYY-MM-DD or DD/MM/YYYY or DD-MM-YYYY
  if (/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return candidate;
  const dmy = candidate.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    const day = dmy[1]!.padStart(2, "0");
    const month = dmy[2]!.padStart(2, "0");
    return `${dmy[3]}-${month}-${day}`;
  }
  return candidate;
}

/**
 * Splits a multi-invoice text stream (e.g. 20 invoices in 1 PDF) into individual invoice blocks.
 */
export function splitMultiInvoiceText(fullText: string): string[] {
  const normalized = fullText.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  // Split right before repeated Invoice No / Tax Invoice headers
  const markerRegex = /(?=(?:^|\n)\s*(?:TAX\s+INVOICE|FREIGHT\s+INVOICE|INVOICE\s*(?:NO|NUMBER|#)\s*[:\-]))/gi;
  const parts = normalized
    .split(markerRegex)
    .map((p) => p.trim())
    .filter((p) => p.length > 20);

  if (parts.length <= 1) return [normalized];

  // Merge tiny stray headers with the following block
  const merged: string[] = [];
  for (const part of parts) {
    if (
      merged.length > 0 &&
      /^TAX\s+INVOICE$/i.test(merged[merged.length - 1]!)
    ) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}\n${part}`;
    } else {
      merged.push(part);
    }
  }
  return merged;
}

export function extractInvoiceDraftFromBlock(
  blockText: string,
  splitIndex: number,
  ocrConfidence = 0.92
): ExtractedInvoiceDraft {
  const warnings: string[] = [];

  const invMatch = blockText.match(
    /(?:Invoice\s*(?:No\.?|Number|#)|Bill\s*No\.?)\s*[:\-]?\s*([A-Z0-9\/\-]+)/i
  );
  const invoiceNumber = invMatch?.[1]?.trim() || `UNNUMBERED-${splitIndex + 1}`;
  if (!invMatch) {
    warnings.push("Invoice number missing or unclear; assigned temporary ID.");
  }

  const lrMatch = blockText.match(
    /(?:LR\s*(?:No\.?|Number|#)?|L\.R\.?\s*No\.?|GR\s*(?:No\.?|Number)?)\s*[:\-]?\s*([A-Z0-9\-\/]+)/i
  );
  let lrNumber: string | null = lrMatch?.[1]?.trim().toUpperCase() ?? null;
  if (lrNumber && /^(N\/A|NONE|BLANK|MISSING|-)$/i.test(lrNumber)) {
    lrNumber = null;
  }
  if (!lrNumber) {
    warnings.push("LR number is blank/missing; human verification required.");
  }

  const transporterMatch = blockText.match(
    /(?:Transporter|Carrier|Transport)\s*[:\-]\s*([^\n\r]+)/i
  );
  const transporterName = transporterMatch?.[1]?.trim() ?? null;

  const invoiceDate = parseDateMatch(
    blockText,
    /(?:Invoice\s*Date|Bill\s*Date)\s*[:\-]?\s*([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}[\/\-][0-9]{1,2}[\/\-][0-9]{4})/i
  );
  const deliveryDate = parseDateMatch(
    blockText,
    /(?:Delivery\s*Date|Delivered\s*On)\s*[:\-]?\s*([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}[\/\-][0-9]{1,2}[\/\-][0-9]{4})/i
  );

  const baseMatch = blockText.match(
    /(?:Base\s*Freight|Freight\s*Charges?|Basic\s*Freight)\s*[:\-]?\s*(?:₹|Rs\.?|INR)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
  );
  const billedBaseFreight = baseMatch?.[1]
    ? (parseIndianNumber(baseMatch[1]) ?? 0)
    : 0;
  if (!baseMatch) {
    warnings.push("Could not confidently detect base freight line item.");
  }

  const extraCharges: ExtractedInvoiceDraft["extraCharges"] = [];
  const extraLineRegex =
    /(detention|halting|door\s*delivery|loading|unloading|hamali|waiting)\s*(?:charges?)?\s*[:\-]?\s*(?:₹|Rs\.?|INR)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/gi;
  let extraMatch: RegExpExecArray | null;
  while ((extraMatch = extraLineRegex.exec(blockText)) !== null) {
    const label = extraMatch[1]!.replace(/\s+/g, " ").trim();
    const amount = parseIndianNumber(extraMatch[2]!) ?? 0;
    if (amount > 0) {
      extraCharges.push({ label, amount, agreedTo: null });
    }
  }

  const cgstMatch = blockText.match(
    /CGST(?:\s*@\s*[0-9.]+%?)?\s*[:\-]?\s*(?:₹|Rs\.?|INR)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
  );
  const sgstMatch = blockText.match(
    /SGST(?:\s*@\s*[0-9.]+%?)?\s*[:\-]?\s*(?:₹|Rs\.?|INR)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
  );
  const igstMatch = blockText.match(
    /IGST(?:\s*@\s*[0-9.]+%?)?\s*[:\-]?\s*(?:₹|Rs\.?|INR)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
  );
  const genericGstMatch = blockText.match(
    /(?:^|\n)\s*GST(?:\s*@\s*[0-9.]+%?)?\s*[:\-]?\s*(?:₹|Rs\.?|INR)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
  );

  const cgst = cgstMatch?.[1] ? parseIndianNumber(cgstMatch[1]) : null;
  const sgst = sgstMatch?.[1] ? parseIndianNumber(sgstMatch[1]) : null;
  const igst =
    igstMatch?.[1]
      ? parseIndianNumber(igstMatch[1])
      : genericGstMatch?.[1]
        ? parseIndianNumber(genericGstMatch[1])
        : null;

  const gstShown = Boolean(cgst != null || sgst != null || igst != null);

  const totalMatch =
    blockText.match(
      /(?:Grand\s*Total|Total\s*Amount|Net\s*Payable)\s*[:\-]?\s*(?:₹|Rs\.?|INR)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
    ) ??
    blockText.match(
      /(?:^|\n)\s*Total\s*[:\-]?\s*(?:₹|Rs\.?|INR)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
    );
  const totalAmount = totalMatch?.[1]
    ? (parseIndianNumber(totalMatch[1]) ?? billedBaseFreight)
    : billedBaseFreight;
  if (!totalMatch) {
    warnings.push("Grand total field not clearly matched; requires review.");
  }

  const handwrittenDetected = /handwrit|manual\s*correction|pen\s*note/i.test(
    blockText
  );

  return {
    splitIndex,
    invoiceNumber,
    lrNumber,
    transporterName,
    invoiceDate,
    deliveryDate,
    billedBaseFreight,
    extraCharges,
    gstShown,
    cgst,
    sgst,
    igst,
    totalAmount,
    ocrConfidence,
    handwrittenDetected,
    warnings,
    rawSnippet: blockText.slice(0, 600),
  };
}

export async function processPdfInvoiceBuffer(
  buffer: Buffer
): Promise<PdfExtractionOutcome> {
  // 1. Check encryption / corruption first via pdf-lib & raw /Encrypt marker
  const rawLatin1 = buffer.toString("latin1");
  let pageCount = 1;

  try {
    const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: false });
    pageCount = pdfDoc.getPageCount();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/encrypt|password/i.test(msg) || /\/Encrypt\b/.test(rawLatin1)) {
      return {
        status: "FAILED_PASSWORD_PROTECTED",
        pageCount: 0,
        rawText: "",
        wrappedUntrustedText: "",
        promptInjectionSignals: [],
        invoices: [],
        failureReason:
          "PDF is password-protected/encrypted. Please upload an authorized unlocked copy.",
      };
    }
    return {
      status: "FAILED_CORRUPTED",
      pageCount: 0,
      rawText: "",
      wrappedUntrustedText: "",
      promptInjectionSignals: [],
      invoices: [],
      failureReason: `PDF file appears corrupted or unreadable (${msg}).`,
    };
  }

  // 2. Extract page-by-page text using modern pdfjs-dist (handles compressed object streams cleanly)
  let extractedText = "";
  try {
    const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
    pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(
      path.resolve(
        process.cwd(),
        "node_modules",
        "pdfjs-dist",
        "legacy",
        "build",
        "pdf.worker.mjs"
      )
    ).href;
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useWorkerFetch: false,
      verbosity: 0,
    });
    const doc = await loadingTask.promise;
    pageCount = doc.numPages;

    const pageTexts: string[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const lines: string[] = [];
      let currentLine: string[] = [];
      let lastY: number | null = null;

      for (const item of content.items) {
        if (!("str" in item)) continue;
        const y = Array.isArray(item.transform) ? item.transform[5] : null;
        if (lastY !== null && typeof y === "number" && Math.abs(y - lastY) > 3) {
          if (currentLine.length > 0) lines.push(currentLine.join(" ").trim());
          currentLine = [];
        }
        if (item.str.trim().length > 0) {
          currentLine.push(item.str);
        }
        if (typeof y === "number") lastY = y;
      }
      if (currentLine.length > 0) lines.push(currentLine.join(" ").trim());
      pageTexts.push(lines.join("\n"));
    }
    extractedText = pageTexts.join("\n\n").trim();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/password|encrypt/i.test(msg)) {
      return {
        status: "FAILED_PASSWORD_PROTECTED",
        pageCount,
        rawText: "",
        wrappedUntrustedText: "",
        promptInjectionSignals: [],
        invoices: [],
        failureReason:
          "PDF is password-protected. Please upload an unlocked copy.",
      };
    }
    return {
      status: "FAILED_CORRUPTED",
      pageCount,
      rawText: "",
      wrappedUntrustedText: "",
      promptInjectionSignals: [],
      invoices: [],
      failureReason: `Failed to parse PDF contents (${msg}).`,
    };
  }

  if (extractedText.replace(/\s+/g, "").length < 15) {
    return {
      status: "FAILED_POOR_QUALITY",
      pageCount,
      rawText: extractedText,
      wrappedUntrustedText: "",
      promptInjectionSignals: [],
      invoices: [],
      failureReason:
        "PDF contains almost no extractable text (likely a blurry scan or blank pages). Please upload a clearer scan or PNG/JPG image for OCR.",
    };
  }

  const sanitized = sanitizeUntrustedContent("DOCUMENT_OCR", extractedText);
  const blocks = splitMultiInvoiceText(extractedText);
  const invoices = blocks.map((block, idx) =>
    extractInvoiceDraftFromBlock(block, idx, 0.92)
  );

  const anyNeedsReview = invoices.some(
    (inv) =>
      inv.warnings.length > 0 ||
      inv.lrNumber === null ||
      inv.ocrConfidence < 0.75 ||
      inv.handwrittenDetected
  );

  return {
    status: anyNeedsReview ? "NEEDS_REVIEW" : "EXTRACTED",
    pageCount,
    rawText: extractedText,
    wrappedUntrustedText: sanitized.wrappedText,
    promptInjectionSignals: sanitized.injectionSignalsDetected,
    invoices,
  };
}

function hasValidImageContainerStructure(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;

  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    let offset = 8;
    let sawIhdr = false;
    let sawIend = false;
    while (offset + 12 <= buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const chunkType = buffer
        .subarray(offset + 4, offset + 8)
        .toString("ascii");
      if (!/^[A-Za-z]{4}$/.test(chunkType)) return false;
      if (offset === 8) {
        if (chunkType !== "IHDR" || length !== 13) return false;
        sawIhdr = true;
      }
      const nextOffset = offset + 12 + length;
      if (nextOffset > buffer.length) return false;
      if (chunkType === "IEND") {
        sawIend = true;
        break;
      }
      offset = nextOffset;
    }
    return sawIhdr && sawIend;
  }

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    for (let i = buffer.length - 2; i >= 3; i--) {
      if (buffer[i] === 0xff && buffer[i + 1] === 0xd9) return true;
    }
    return false;
  }

  return true;
}

export async function processImageWithOcr(
  buffer: Buffer
): Promise<PdfExtractionOutcome> {
  if (!hasValidImageContainerStructure(buffer)) {
    return {
      status: "FAILED_CORRUPTED",
      pageCount: 1,
      rawText: "",
      wrappedUntrustedText: "",
      promptInjectionSignals: [],
      invoices: [],
      failureReason:
        "Uploaded image appears corrupted or truncated. Please upload a valid PNG/JPEG file.",
    };
  }

  let workerError: unknown = null;
  try {
    const Tesseract = await import("tesseract.js");
    const hasBundledEng = fs.existsSync(
      path.join(process.cwd(), "eng.traineddata")
    );
    const result = await Tesseract.recognize(buffer, "eng", {
      cachePath: hasBundledEng ? process.cwd() : os.tmpdir(),
      errorHandler: (err) => {
        workerError = err;
      },
    });
    if (workerError) {
      throw workerError instanceof Error
        ? workerError
        : new Error(String(workerError));
    }
    const text = (result.data.text ?? "").trim();
    const confidence = Math.max(0, Math.min(1, (result.data.confidence ?? 0) / 100));

    if (confidence < 0.55 || text.replace(/\s+/g, "").length < 15) {
      return {
        status: "FAILED_POOR_QUALITY",
        pageCount: 1,
        rawText: text,
        wrappedUntrustedText: "",
        promptInjectionSignals: [],
        invoices: [],
        failureReason: `Image scan quality too low for reliable extraction (OCR confidence ${Math.round(confidence * 100)}%). Please upload a clearer scan.`,
      };
    }

    const sanitized = sanitizeUntrustedContent("DOCUMENT_OCR", text);
    const blocks = splitMultiInvoiceText(text);
    const invoices = blocks.map((block, idx) =>
      extractInvoiceDraftFromBlock(block, idx, confidence)
    );

    return {
      status: "NEEDS_REVIEW",
      pageCount: 1,
      rawText: text,
      wrappedUntrustedText: sanitized.wrappedText,
      promptInjectionSignals: sanitized.injectionSignalsDetected,
      invoices,
    };
  } catch (err) {
    return {
      status: "FAILED_POOR_QUALITY",
      pageCount: 1,
      rawText: "",
      wrappedUntrustedText: "",
      promptInjectionSignals: [],
      invoices: [],
      failureReason: `OCR failed on image: ${err instanceof Error ? err.message : "unknown error"}`,
    };
  }
}

export interface ParsedSpreadsheetRow {
  rowNumber: number;
  shipmentCode?: string;
  dealerName?: string;
  destinationCity?: string;
  destinationState?: string;
  cargoDescription?: string;
  itemCount?: number;
  weightKg?: number;
  transporterName?: string;
  lrNumber?: string;
  freightAmount?: number;
  status?: string;
  promisedDate?: string;
  errors: string[];
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export async function parseHistoricalSpreadsheet(
  buffer: Buffer,
  kind: "XLSX" | "CSV"
): Promise<{ rows: ParsedSpreadsheetRow[]; invalidCount: number }> {
  const workbook = new ExcelJS.Workbook();
  if (kind === "XLSX") {
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  } else {
    const csvText = buffer.toString("utf8");
    const sheet = workbook.addWorksheet("Import");
    const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    for (const line of lines) {
      sheet.addRow(splitCsvLine(line));
    }
  }

  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount < 2) {
    return { rows: [], invalidCount: 0 };
  }

  const headerRow = sheet.getRow(1);
  const headerMap = new Map<string, number>();
  headerRow.eachCell((cell, colNumber) => {
    const key = String(cell.value ?? "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    if (key) headerMap.set(key, colNumber);
  });

  const colFor = (aliases: string[]): number | undefined => {
    for (const a of aliases) {
      if (headerMap.has(a)) return headerMap.get(a);
    }
    return undefined;
  };

  const rows: ParsedSpreadsheetRow[] = [];
  let invalidCount = 0;

  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const getVal = (aliases: string[]): string => {
      const col = colFor(aliases);
      if (!col) return "";
      const v = row.getCell(col).value;
      return v == null ? "" : String(v).trim();
    };

    const shipmentCode = getVal(["shipmentcode", "shipmentid", "code", "id"]);
    const dealerName = getVal(["dealer", "dealername", "customer"]);
    const destinationCity = getVal(["destination", "destinationcity", "city", "to"]);
    const destinationState = getVal(["state", "destinationstate"]);
    const cargoDescription = getVal(["cargo", "cargodescription", "items", "consignment"]);
    const itemCountRaw = getVal(["itemcount", "qty", "quantity", "units"]);
    const weightRaw = getVal(["weight", "weightkg", "actualweightkg"]);
    const transporterName = getVal(["transporter", "transportername", "carrier"]);
    const lrNumber = getVal(["lr", "lrno", "lrnumber", "grno"]);
    const freightRaw = getVal(["freight", "freightamount", "amount", "cost"]);
    const status = getVal(["status"]);
    const promisedDate = getVal(["promiseddate", "deliverydate", "promised"]);

    if (!shipmentCode && !destinationCity && !lrNumber && !cargoDescription) {
      continue;
    }

    const errors: string[] = [];
    const weightKg = weightRaw ? Number(weightRaw.replace(/[^0-9.]/g, "")) : undefined;
    const itemCount = itemCountRaw ? Number(itemCountRaw.replace(/[^0-9.]/g, "")) : undefined;
    const freightAmount = freightRaw ? Number(freightRaw.replace(/[^0-9.]/g, "")) : undefined;

    if (weightRaw && (!Number.isFinite(weightKg) || (weightKg ?? 0) <= 0)) {
      errors.push("Invalid weight value");
    }
    if (!destinationCity) {
      errors.push("Missing destination city");
    }
    if (errors.length > 0) invalidCount += 1;

    rows.push({
      rowNumber: r,
      shipmentCode: shipmentCode || undefined,
      dealerName: dealerName || undefined,
      destinationCity: destinationCity || undefined,
      destinationState: destinationState || undefined,
      cargoDescription: cargoDescription || undefined,
      itemCount: Number.isFinite(itemCount) ? itemCount : undefined,
      weightKg: Number.isFinite(weightKg) ? weightKg : undefined,
      transporterName: transporterName || undefined,
      lrNumber: lrNumber || undefined,
      freightAmount: Number.isFinite(freightAmount) ? freightAmount : undefined,
      status: status || undefined,
      promisedDate: promisedDate || undefined,
      errors,
    });
  }

  return { rows, invalidCount };
}
