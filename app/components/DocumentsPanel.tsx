"use client";

import { useState } from "react";
import { Loader2, Upload } from "lucide-react";
import type {
  BannerNotice,
  InvoiceAuditSummary,
  InvoiceRecordRow,
  SessionUser,
  ShipmentRow,
} from "./types";

interface DocumentsPanelProps {
  user: SessionUser;
  shipments: ShipmentRow[];
  auditReport: InvoiceAuditSummary | null;
  invoices: InvoiceRecordRow[];
  onNotify: (notice: BannerNotice) => void;
  onRefresh: () => Promise<void>;
}

const INPUT_CLASS =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none";

export function DocumentsPanel({
  user,
  shipments,
  auditReport,
  invoices,
  onNotify,
  onRefresh,
}: DocumentsPanelProps) {
  const [uploading, setUploading] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [lastUpload, setLastUpload] = useState<{
    ok: boolean;
    message: string;
    promptSignals?: string[];
    invoiceCount?: number;
    spreadsheetRows?: number;
  } | null>(null);

  const handleUpload = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (uploading) return;
    setUploading(true);
    try {
      const formEl = e.currentTarget;
      const fd = new FormData(formEl);
      const res = await fetch("/api/uploads", {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        const msg = data.error?.message || data.error || "Upload failed.";
        setLastUpload({ ok: false, message: msg });
        onNotify({ tone: "error", text: `Upload rejected: ${msg}` });
        return;
      }
      const invCount = Array.isArray(data.createdInvoices)
        ? data.createdInvoices.length
        : 0;
      const ssRows = data.spreadsheetSummary?.totalRows;
      setLastUpload({
        ok: true,
        message: `Stored "${data.document?.originalFilename ?? "file"}" (${data.document?.processingStatus ?? "OK"}).`,
        promptSignals: data.promptInjectionSignals,
        invoiceCount: invCount,
        spreadsheetRows: ssRows,
      });
      onNotify({ tone: "success", text: "Document validated, hashed, and ingested." });
      formEl.reset();
      await onRefresh();
    } catch {
      onNotify({ tone: "error", text: "Network error uploading document." });
    } finally {
      setUploading(false);
    }
  };

  const handleInvoiceReview = async (
    inv: InvoiceRecordRow,
    approvePayment: boolean
  ) => {
    if (reviewingId) return;
    setReviewingId(inv._id);
    try {
      const res = await fetch("/api/invoices", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoiceId: inv._id,
          expectedVersion: inv.version,
          approvePayment,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({
          tone: "error",
          text: data.error || "Could not update invoice status.",
        });
        return;
      }
      onNotify({
        tone: "success",
        text: `Invoice ${inv.invoiceNumber} marked ${approvePayment ? "APPROVED" : "NEEDS_REVIEW"}.`,
      });
      await onRefresh();
    } catch {
      onNotify({ tone: "error", text: "Network error updating invoice." });
    } finally {
      setReviewingId(null);
    }
  };

  const canUpload =
    user.role === "DISPATCH_MANAGER" ||
    user.role === "TRANSPORTER" ||
    user.role === "DEALER";

  return (
    <div className="space-y-5">
      {canUpload && (
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
            Upload Logistics Document
          </h2>
          <p className="mt-0.5 text-[13px] text-slate-500">
            Magic-byte verification, 15 MB cap, SHA-256 duplicate prevention,
            corrupt/encrypted PDF handling, and multi-invoice splitting.
          </p>

          <form onSubmit={handleUpload} className="mt-4 grid gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="up-type">
                Document Type
              </label>
              <select id="up-type" name="docType" className={INPUT_CLASS}>
                {user.role === "DISPATCH_MANAGER" && (
                  <>
                    <option value="INVOICE_PDF">Freight Invoice (PDF / Scan)</option>
                    <option value="EXCEL_HISTORY">Historical Shipments (XLSX / CSV)</option>
                  </>
                )}
                {(user.role === "DISPATCH_MANAGER" || user.role === "TRANSPORTER") && (
                  <>
                    <option value="LR">Lorry Receipt (LR)</option>
                    <option value="QUOTATION">Quotation Document</option>
                  </>
                )}
                <option value="DAMAGE_PHOTO">Damage Photo (PNG / JPG)</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="up-ship">
                Link Shipment (optional)
              </label>
              <select id="up-ship" name="linkedShipmentId" defaultValue="" className={INPUT_CLASS}>
                <option value="">Auto-match by LR / none</option>
                {shipments.map((s) => (
                  <option key={s._id} value={s._id}>
                    {s.shipmentCode} — {s.destinationCity}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="up-file">
                Select File
              </label>
              <input
                id="up-file"
                name="file"
                type="file"
                required
                className="w-full text-[13px] text-slate-600 file:mr-2.5 file:rounded-md file:border file:border-slate-300 file:bg-slate-50 file:px-3 file:py-1.5 file:text-[12px] file:font-medium file:text-slate-700 hover:file:bg-slate-100"
              />
            </div>

            <div className="sm:col-span-3">
              <button
                type="submit"
                disabled={uploading}
                className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                {uploading ? "Validating & Extracting..." : "Process Upload"}
              </button>
            </div>
          </form>

          {lastUpload && (
            <div
              className={`mt-4 rounded-md border px-3.5 py-2.5 text-[13px] ${
                lastUpload.ok
                  ? "border-slate-200 bg-slate-50 text-slate-800"
                  : "border-rose-200 bg-rose-50 text-rose-700"
              }`}
            >
              <div>{lastUpload.message}</div>
              {lastUpload.invoiceCount != null && lastUpload.invoiceCount > 0 && (
                <div className="mt-1 text-[12px] text-slate-600">
                  Extracted {lastUpload.invoiceCount} invoice record(s).
                </div>
              )}
              {lastUpload.spreadsheetRows != null && (
                <div className="mt-1 text-[12px] text-slate-600">
                  Parsed {lastUpload.spreadsheetRows} spreadsheet row(s).
                </div>
              )}
              {lastUpload.promptSignals && lastUpload.promptSignals.length > 0 && (
                <div className="mt-1 text-[12px] font-medium text-amber-800">
                  Untrusted directive patterns quarantined and audit-logged:{" "}
                  {lastUpload.promptSignals.join(", ")}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {auditReport && (
        <section className="overflow-hidden rounded-lg border border-slate-200 bg-white text-[13px]">
          <div className="border-b border-slate-200 px-5 py-3.5">
            <h3 className="text-[15px] font-semibold tracking-tight text-slate-900">
              Invoice Audit Overview
            </h3>
          </div>

          <div className="grid grid-cols-2 divide-y divide-slate-200 border-b border-slate-200 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            <div className="px-4 py-3">
              <div className="text-[12px] text-slate-500">Audited</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">
                {auditReport.totalInvoices}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[12px] text-slate-500">Verified</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums text-emerald-700">
                {auditReport.verifiedCount}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[12px] text-slate-500">Needs Review</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums text-amber-700">
                {auditReport.needsReviewCount}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[12px] text-slate-500">Discrepancies</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums text-rose-700">
                {auditReport.discrepancyCount}
              </div>
            </div>
          </div>

          {auditReport.spendSummary.plainEnglishDrivers.length > 0 && (
            <ul className="space-y-1 border-b border-slate-100 px-5 py-3.5 text-slate-700">
              {auditReport.spendSummary.plainEnglishDrivers.map((d, idx) => (
                <li key={idx}>• {d}</li>
              ))}
            </ul>
          )}

          {auditReport.duplicateLrGroups.length > 0 && (
            <div className="mx-5 my-3.5 rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[13px] text-amber-900">
              Duplicate LR numbers detected:{" "}
              {auditReport.duplicateLrGroups
                .map((g) => `${g.lrNumber} (${g.invoiceNumbers.join(", ")})`)
                .join(" · ")}
            </div>
          )}

          {invoices.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-slate-200 bg-slate-50/70 text-[12px] text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Invoice #</th>
                    <th className="px-4 py-2.5 font-medium">LR</th>
                    <th className="px-4 py-2.5 font-medium">Transporter</th>
                    <th className="px-4 py-2.5 font-medium">Total</th>
                    <th className="px-4 py-2.5 font-medium">Status / Flags</th>
                    {user.role === "DISPATCH_MANAGER" && (
                      <th className="px-4 py-2.5 text-right font-medium">Review</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {invoices.slice(0, 25).map((inv) => (
                    <tr key={inv._id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-2.5 font-mono font-medium text-slate-900">
                        {inv.invoiceNumber}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[12px] text-slate-700">
                        {inv.lrNumber || "—"}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {inv.transporterName || "—"}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-900">
                        ₹{inv.totalAmount}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${
                            inv.reviewStatus === "APPROVED" ||
                            inv.reviewStatus === "VERIFIED"
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                              : inv.reviewStatus === "DISCREPANCY_FLAGGED"
                                ? "border-rose-200 bg-rose-50 text-rose-700"
                                : "border-amber-200 bg-amber-50 text-amber-800"
                          }`}
                        >
                          {inv.reviewStatus}
                        </span>
                        {inv.anomalyFlags.length > 0 && (
                          <div className="mt-1 text-[11px] text-slate-500">
                            {inv.anomalyFlags.join(", ")}
                          </div>
                        )}
                        {inv.findings && inv.findings.length > 0 && (
                          <div className="mt-0.5 text-[11px] text-slate-600">
                            {inv.findings[0]}
                          </div>
                        )}
                      </td>
                      {user.role === "DISPATCH_MANAGER" && (
                        <td className="px-4 py-2.5 text-right">
                          {inv.reviewStatus !== "APPROVED" && (
                            <button
                              type="button"
                              disabled={reviewingId !== null}
                              onClick={() => void handleInvoiceReview(inv, true)}
                              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                            >
                              {reviewingId === inv._id ? "Saving..." : "Approve"}
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              {invoices.length > 25 && (
                <p className="border-t border-slate-100 px-5 py-3 text-[12px] text-slate-500">
                  Showing first 25 of {invoices.length} invoices. Ask the EVE Assistant
                  to inspect specific discrepancies.
                </p>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
