import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getEnv } from "@/config/env";

export type SupportedDocumentKind = "PDF" | "XLSX" | "CSV" | "PNG" | "JPEG";

export interface FileValidationErrorDetail {
  code:
    | "EMPTY_FILE"
    | "FILE_TOO_LARGE"
    | "UNSUPPORTED_FORMAT"
    | "SPOOFED_EXTENSION"
    | "EXECUTABLE_BLOCKED";
  message: string;
}

export interface ValidatedFileInfo {
  ok: true;
  kind: SupportedDocumentKind;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
  safeFilename: string;
}

export interface RejectedFileInfo {
  ok: false;
  error: FileValidationErrorDetail;
}

const ALLOWED_EXTENSIONS = new Set([".pdf", ".xlsx", ".csv", ".png", ".jpg", ".jpeg"]);
const BLOCKED_EXECUTABLE_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".bat",
  ".cmd",
  ".sh",
  ".ps1",
  ".msi",
  ".js",
  ".vbs",
]);

function startsWithBytes(buf: Buffer, sig: number[], offset = 0): boolean {
  if (buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

function detectMagicKind(buf: Buffer): SupportedDocumentKind | "EXECUTABLE" | "UNKNOWN" {
  // Windows PE (.exe/.dll) "MZ" or Linux ELF "\x7FELF" or Mach-O
  if (
    startsWithBytes(buf, [0x4d, 0x5a]) ||
    startsWithBytes(buf, [0x7f, 0x45, 0x4c, 0x46])
  ) {
    return "EXECUTABLE";
  }

  // PDF header "%PDF-" may appear within first 1024 bytes per PDF spec
  const headStr = buf.subarray(0, Math.min(buf.length, 1024)).toString("latin1");
  if (headStr.includes("%PDF-")) {
    return "PDF";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (startsWithBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "PNG";
  }

  // JPEG: FF D8 FF
  if (startsWithBytes(buf, [0xff, 0xd8, 0xff])) {
    return "JPEG";
  }

  // XLSX / ZIP: PK 03 04
  if (startsWithBytes(buf, [0x50, 0x4b, 0x03, 0x04])) {
    return "XLSX";
  }

  // CSV heuristic: non-binary UTF-8 text without NUL bytes and with commas/newlines
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  if (!sample.includes(0x00)) {
    const text = sample.toString("utf8");
    const printableRatio =
      text.replace(/[\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]/g, "").length /
      Math.max(1, text.length);
    if (printableRatio < 0.05 && (text.includes(",") || text.includes("\n"))) {
      return "CSV";
    }
  }

  return "UNKNOWN";
}

export function sanitizeFilename(name: string): string {
  const base = path.basename(name).replace(/[^A-Za-z0-9._-]/g, "_");
  return base.slice(0, 140) || "upload.bin";
}

export function computeSha256(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function validateUploadedBuffer(params: {
  filename: string;
  mimeType?: string;
  buffer: Buffer;
  maxBytes?: number;
}): ValidatedFileInfo | RejectedFileInfo {
  const { filename, buffer } = params;
  const maxBytes =
    params.maxBytes ?? getEnv().MAX_UPLOAD_FILE_MB * 1024 * 1024;

  if (!buffer || buffer.length === 0) {
    return {
      ok: false,
      error: {
        code: "EMPTY_FILE",
        message: `File '${filename}' is empty (0 bytes). Upload rejected.`,
      },
    };
  }

  if (buffer.length > maxBytes) {
    return {
      ok: false,
      error: {
        code: "FILE_TOO_LARGE",
        message: `File '${filename}' (${(buffer.length / (1024 * 1024)).toFixed(2)} MB) exceeds maximum allowed limit of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      },
    };
  }

  const ext = path.extname(filename).toLowerCase();
  if (BLOCKED_EXECUTABLE_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: {
        code: "EXECUTABLE_BLOCKED",
        message: `Executable or script file '${filename}' is strictly blocked.`,
      },
    };
  }

  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: {
        code: "UNSUPPORTED_FORMAT",
        message: `Unsupported file format '${ext || "unknown"}'. Allowed formats: PDF, XLSX, CSV, PNG, JPG.`,
      },
    };
  }

  const magicKind = detectMagicKind(buffer);
  if (magicKind === "EXECUTABLE") {
    return {
      ok: false,
      error: {
        code: "EXECUTABLE_BLOCKED",
        message: `File '${filename}' contains executable binary signatures and was rejected.`,
      },
    };
  }

  const expectedKindMap: Record<string, SupportedDocumentKind> = {
    ".pdf": "PDF",
    ".xlsx": "XLSX",
    ".csv": "CSV",
    ".png": "PNG",
    ".jpg": "JPEG",
    ".jpeg": "JPEG",
  };
  const expectedKind = expectedKindMap[ext]!;

  if (magicKind !== expectedKind) {
    return {
      ok: false,
      error: {
        code: "SPOOFED_EXTENSION",
        message: `File '${filename}' has extension '${ext}' but file content does not match (${magicKind}).`,
      },
    };
  }

  const canonicalMimeMap: Record<SupportedDocumentKind, string> = {
    PDF: "application/pdf",
    XLSX: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    CSV: "text/csv",
    PNG: "image/png",
    JPEG: "image/jpeg",
  };

  return {
    ok: true,
    kind: expectedKind,
    mimeType: canonicalMimeMap[expectedKind],
    sizeBytes: buffer.length,
    sha256Hash: computeSha256(buffer),
    safeFilename: sanitizeFilename(filename),
  };
}

export class StorageUnavailableError extends Error {
  readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = "StorageUnavailableError";
  }
}

export async function saveBufferSafely(params: {
  companyId: string;
  sha256Hash: string;
  safeFilename: string;
  buffer: Buffer;
  storageRoot?: string;
}): Promise<string> {
  const root = path.resolve(params.storageRoot ?? getEnv().UPLOAD_STORAGE_DIR);
  const companyDir = path.join(root, params.companyId.replace(/[^A-Za-z0-9_-]/g, "_"));
  const targetPath = path.join(
    companyDir,
    `${params.sha256Hash.slice(0, 16)}_${params.safeFilename}`
  );
  try {
    await fs.mkdir(companyDir, { recursive: true });
    await fs.writeFile(targetPath, params.buffer);
    return targetPath;
  } catch (err) {
    throw new StorageUnavailableError(
      `File storage write failed: ${err instanceof Error ? err.message : "unknown error"}`
    );
  }
}
