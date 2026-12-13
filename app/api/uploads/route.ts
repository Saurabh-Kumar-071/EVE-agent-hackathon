import { NextResponse } from "next/server";
import { getEnv } from "@/config/env";
import { authenticateRequestHeaders } from "@/auth/session";
import { ingestUploadedDocument } from "@/services/upload-and-invoice.service";
import { checkRateLimit, handleApiError } from "@/lib/http";
import { ValidationError } from "@/lib/errors";

export async function POST(request: Request) {
  const limited = checkRateLimit(request);
  if (limited) return limited;

  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const maxFileBytes = getEnv().MAX_UPLOAD_FILE_MB * 1024 * 1024;
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (Number.isFinite(contentLength) && contentLength > maxFileBytes + 2 * 1024 * 1024) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "FILE_TOO_LARGE",
            message: `Upload exceeds maximum allowed limit of ${getEnv().MAX_UPLOAD_FILE_MB} MB.`,
          },
        },
        { status: 413 }
      );
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw new ValidationError("Upload request must be valid multipart/form-data.");
    }

    const file = formData.get("file");
    const docTypeRaw = String(formData.get("docType") ?? "INVOICE_PDF");
    const linkedShipmentId = formData.get("linkedShipmentId")
      ? String(formData.get("linkedShipmentId"))
      : null;
    const billingPeriod = formData.get("billingPeriod")
      ? String(formData.get("billingPeriod"))
      : undefined;

    if (!(file instanceof File)) {
      return NextResponse.json(
        { ok: false, code: "MISSING_FILE", error: "Multipart field 'file' is required." },
        { status: 400 }
      );
    }

    if (file.size > maxFileBytes) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "FILE_TOO_LARGE",
            message: `File '${file.name}' exceeds maximum allowed limit of ${getEnv().MAX_UPLOAD_FILE_MB} MB.`,
          },
        },
        { status: 413 }
      );
    }

    if (
      !["INVOICE_PDF", "LR", "QUOTATION", "EXCEL_HISTORY", "DAMAGE_PHOTO"].includes(
        docTypeRaw
      )
    ) {
      return NextResponse.json(
        { ok: false, code: "INVALID_DOC_TYPE", error: `Unsupported docType '${docTypeRaw}'.` },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const outcome = await ingestUploadedDocument(auth, {
      filename: file.name,
      mimeType: file.type,
      buffer,
      docType: docTypeRaw as
        | "INVOICE_PDF"
        | "LR"
        | "QUOTATION"
        | "EXCEL_HISTORY"
        | "DAMAGE_PHOTO",
      linkedShipmentId,
      billingPeriod,
    });

    if (!outcome.accepted) {
      const status = outcome.duplicateUpload ? 409 : 400;
      return NextResponse.json({ ok: false, ...outcome }, { status });
    }

    return NextResponse.json({ ok: true, ...outcome }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
