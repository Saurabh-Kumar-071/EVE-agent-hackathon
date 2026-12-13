"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import type { BannerNotice, ShipmentRow } from "./types";

interface MessagesPanelProps {
  shipments: ShipmentRow[];
  onNotify: (notice: BannerNotice) => void;
  onRefresh: () => Promise<void>;
}

interface ParsedMessageOutcome {
  status?: string;
  followupQuestion?: string;
  message?: string;
  extracted?: {
    shipmentCode?: string | null;
    lrNumber?: string | null;
    inferredStatus?: string | null;
    location?: string | null;
    delayReason?: string | null;
    etaText?: string | null;
    missingFields?: string[];
    promptInjectionSignals?: string[];
  };
  updateOutcome?: {
    status?: string;
    reason?: string | null;
    outOfOrderFlag?: boolean;
  };
}

export function MessagesPanel({
  shipments,
  onNotify,
  onRefresh,
}: MessagesPanelProps) {
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<ParsedMessageOutcome | null>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      const fd = new FormData(e.currentTarget);
      const shipId = shipments[0]?._id || "inline-message";
      const res = await fetch(`/api/shipments/${shipId}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "MESSAGE",
          rawMessage: fd.get("rawMessage"),
        }),
      });
      const data = await res.json();
      setOutcome(data);
      if (!res.ok) {
        onNotify({
          tone: "error",
          text: data.message || data.error || "Failed to process message.",
        });
        return;
      }
      if (data.status === "PROCESSED" || data.status === "IDEMPOTENT_REPLAY") {
        onNotify({
          tone: "success",
          text: `Update verified and recorded (${data.updateOutcome?.status ?? data.status}).`,
        });
        await onRefresh();
      } else {
        onNotify({
          tone: "info",
          text: data.followupQuestion || data.message || "Update requires verification.",
        });
      }
    } catch {
      onNotify({ tone: "error", text: "Network error processing transporter message." });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
          Transporter Update Intake
        </h2>
        <p className="mt-0.5 text-[13px] text-slate-500">
          Extracts shipment/LR reference, status, location, and delay reason, verifies
          sender authorization, and blocks outdated transitions.
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
          <div>
            <label
              className="mb-1.5 block text-[13px] font-medium text-slate-700"
              htmlFor="msg-raw"
            >
              Transporter Message (Portal / WhatsApp)
            </label>
            <textarea
              id="msg-raw"
              name="rawMessage"
              rows={3}
              required
              placeholder="Paste transporter message (include shipment code or LR number, location, status, and delay reason if any)..."
              className="w-full rounded-md border border-slate-300 bg-white p-3 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {submitting ? "Processing..." : "Validate & Record Update"}
          </button>
        </form>
      </section>

      {outcome && (
        <section className="rounded-lg border border-slate-200 bg-white p-5 text-[13px]">
          <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h3 className="font-semibold text-slate-900">Extraction & Validation</h3>
            <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700">
              {outcome.status ?? "RESULT"}
            </span>
          </div>

          {outcome.followupQuestion && (
            <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-amber-900">
              Follow-up needed: {outcome.followupQuestion}
            </div>
          )}

          {outcome.message && (
            <div className="mb-3 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-rose-700">
              {outcome.message}
            </div>
          )}

          {outcome.extracted && (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
              <div>
                <dt className="text-[12px] text-slate-500">Shipment Code</dt>
                <dd className="font-mono font-medium text-slate-900">
                  {outcome.extracted.shipmentCode ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-slate-500">LR Number</dt>
                <dd className="font-mono font-medium text-slate-900">
                  {outcome.extracted.lrNumber ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-slate-500">Status</dt>
                <dd className="font-medium text-slate-900">
                  {outcome.extracted.inferredStatus ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-slate-500">Location</dt>
                <dd className="text-slate-800">{outcome.extracted.location ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-slate-500">Delay Reason</dt>
                <dd className="text-slate-800">{outcome.extracted.delayReason ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-slate-500">ETA</dt>
                <dd className="text-slate-800">{outcome.extracted.etaText ?? "—"}</dd>
              </div>
            </dl>
          )}

          {outcome.updateOutcome?.reason && (
            <p className="mt-3 border-t border-slate-100 pt-2.5 text-[12px] text-amber-800">
              Transition note: {outcome.updateOutcome.reason}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
