import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import ExcelJS from "exceljs";
import { validateUploadedBuffer } from "@/ingest/file-validator";
import {
  parseHistoricalSpreadsheet,
  processPdfInvoiceBuffer,
  splitMultiInvoiceText,
} from "@/ingest/document-processor";

async function createSamplePdf(pagesText: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pagesText) {
    const page = doc.addPage([600, 750]);
    const lines = text.split("\n");
    let y = 700;
    for (const line of lines) {
      page.drawText(line, { x: 40, y, size: 11, font });
      y -= 18;
    }
  }
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

describe("Category 1 & 2: File Validation, Spoof Blocking, Multi-Invoice Splitting & Excel", () => {
  it("rejects empty files, huge files, .exe files, and .exe spoofed as .pdf", () => {
    const empty = validateUploadedBuffer({
      filename: "blank.pdf",
      buffer: Buffer.alloc(0),
    });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe("EMPTY_FILE");

    const huge = validateUploadedBuffer({
      filename: "huge.pdf",
      buffer: Buffer.from("%PDF-1.4\nhello"),
      maxBytes: 5,
    });
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.error.code).toBe("FILE_TOO_LARGE");

    const exe = validateUploadedBuffer({
      filename: "malware.exe",
      buffer: Buffer.from("MZ\x90\x00"),
    });
    expect(exe.ok).toBe(false);
    if (!exe.ok) expect(exe.error.code).toBe("EXECUTABLE_BLOCKED");

    const spoofedPdf = validateUploadedBuffer({
      filename: "invoice.pdf",
      buffer: Buffer.from("MZ\x90\x00fake-executable"),
    });
    expect(spoofedPdf.ok).toBe(false);
    if (!spoofedPdf.ok) expect(spoofedPdf.error.code).toBe("EXECUTABLE_BLOCKED");
  });

  it("detects corrupted PDFs and password-protected PDFs safely", async () => {
    const corruptBuf = Buffer.from("%PDF-1.7\nnot-a-valid-xref-corrupted-body");
    const corruptCheck = validateUploadedBuffer({
      filename: "corrupt.pdf",
      buffer: corruptBuf,
    });
    expect(corruptCheck.ok).toBe(true);

    const corruptResult = await processPdfInvoiceBuffer(corruptBuf);
    expect(corruptResult.status).toBe("FAILED_CORRUPTED");

    const encryptedStub = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Filter /Standard /Encrypt 2 0 R >>\nendobj");
    const encResult = await processPdfInvoiceBuffer(encryptedStub);
    expect(encResult.status).toBe("FAILED_PASSWORD_PROTECTED");
  });

  it("extracts and splits multiple invoices inside one PDF and detects detention & missing LR", async () => {
    const pdfBuf = await createSamplePdf([
      [
        "TAX INVOICE",
        "Invoice No: INV-101",
        "Transporter: Ganesh Roadlines",
        "LR No: GR-4409",
        "Invoice Date: 2026-10-12",
        "Base Freight: 5500",
        "Detention Charges: 1500",
        "CGST: 175",
        "SGST: 175",
        "Grand Total: 7350",
      ].join("\n"),
      [
        "TAX INVOICE",
        "Invoice No: INV-102",
        "Transporter: Sai Cargo",
        "LR No: BLANK",
        "Invoice Date: 2026-10-18",
        "Base Freight: 7800",
        "Grand Total: 7800",
      ].join("\n"),
    ]);

    const validation = validateUploadedBuffer({
      filename: "batch.pdf",
      buffer: pdfBuf,
    });
    expect(validation.ok).toBe(true);

    const parsed = await processPdfInvoiceBuffer(pdfBuf);
    expect(parsed.pageCount).toBe(2);
    expect(parsed.invoices).toHaveLength(2);
    expect(parsed.invoices[0]?.invoiceNumber).toBe("INV-101");
    expect(parsed.invoices[0]?.lrNumber).toBe("GR-4409");
    expect(parsed.invoices[0]?.extraCharges[0]?.amount).toBe(1500);
    expect(parsed.invoices[1]?.invoiceNumber).toBe("INV-102");
    expect(parsed.invoices[1]?.lrNumber).toBeNull();
  });

  it("splits 20 concatenated invoices inside one PDF stream", () => {
    const twenty = Array.from({ length: 20 }, (_, idx) =>
      [
        `TAX INVOICE`,
        `Invoice No: INV-BATCH-${idx + 1}`,
        `LR No: LR-${100 + idx}`,
        `Base Freight: 5000`,
        `Grand Total: 5000`,
      ].join("\n")
    ).join("\n\n");

    const blocks = splitMultiInvoiceText(twenty);
    expect(blocks).toHaveLength(20);
  });

  it("parses historical Excel (.xlsx) records and flags incomplete rows", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Shipments");
    ws.addRow(["Shipment Code", "Dealer", "Destination", "State", "Weight", "LR No"]);
    ws.addRow(["SH-901", "Hubballi Agro", "Hubballi", "Karnataka", "640", "GR-4471"]);
    ws.addRow(["SH-902", "Missing City Dealer", "", "Gujarat", "abc", "VJ-100"]);

    const arrayBuf = await wb.xlsx.writeBuffer();
    const buffer = Buffer.from(arrayBuf);
    const val = validateUploadedBuffer({ filename: "history.xlsx", buffer });
    expect(val.ok).toBe(true);

    const parsed = await parseHistoricalSpreadsheet(buffer, "XLSX");
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.invalidCount).toBe(1);
    expect(parsed.rows[0]?.destinationCity).toBe("Hubballi");
    expect(parsed.rows[1]?.errors.length).toBeGreaterThan(0);
  });
});
