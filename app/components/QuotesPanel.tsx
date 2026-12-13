"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import type {
  BannerNotice,
  FreightQuoteCalculation,
  QuoteComparisonPayload,
  SessionUser,
  ShipmentRow,
  TransporterRow,
} from "./types";

interface QuotesPanelProps {
  user: SessionUser;
  shipments: ShipmentRow[];
  transporters: TransporterRow[];
  comparison: QuoteComparisonPayload | null;
  onSelectComparison: (payload: QuoteComparisonPayload) => void;
  onNotify: (notice: BannerNotice) => void;
  onRefresh: () => Promise<void>;
}

const INPUT_CLASS =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none";

function QuoteRow({
  quote,
  cheapestCompleteId,
  canBook,
  bookingQuoteId,
  onBook,
}: {
  quote: FreightQuoteCalculation;
  cheapestCompleteId: string | null;
  canBook: boolean;
  bookingQuoteId: string | null;
  onBook: (quoteId: string) => void;
}) {
  const isCheapest = quote.quoteId === cheapestCompleteId;
  return (
    <tr className="border-b border-slate-100 last:border-0 hover:bg-slate-50/60">
      <td className="px-4 py-3 font-medium text-slate-900">
        {quote.transporterName}
        {isCheapest && (
          <span className="ml-2 inline-block rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800">
            Lowest complete
          </span>
        )}
      </td>
      <td className="px-4 py-3 font-mono tabular-nums text-slate-700">
        {quote.chargeableWeightKg} kg
        <div className="font-sans text-[12px] text-slate-500">{quote.weightBasis}</div>
      </td>
      <td className="px-4 py-3 font-mono tabular-nums text-slate-800">
        ₹{quote.baseFreight}
      </td>
      <td className="px-4 py-3 text-slate-700">
        <span className="font-mono tabular-nums">₹{quote.knownExtrasTotal}</span>
        {quote.missingExtras.length > 0 && (
          <div className="text-[12px] font-medium text-amber-700">
            Missing: {quote.missingExtras.join(", ")}
          </div>
        )}
      </td>
      <td className="px-4 py-3 font-mono font-semibold tabular-nums text-slate-900">
        ₹{quote.postGstKnownTotal}
      </td>
      <td className="px-4 py-3">
        {quote.isExpired ? (
          <span className="inline-block rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700">
            Expired
          </span>
        ) : quote.isComplete ? (
          <span className="inline-block rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
            Complete
          </span>
        ) : (
          <span className="inline-block rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
            Incomplete
          </span>
        )}
      </td>
      {canBook && (
        <td className="px-4 py-3 text-right">
          <button
            type="button"
            disabled={quote.isExpired || bookingQuoteId !== null}
            onClick={() => onBook(quote.quoteId)}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40"
          >
            {bookingQuoteId === quote.quoteId ? "Booking..." : "Confirm Booking"}
          </button>
        </td>
      )}
    </tr>
  );
}

export function QuotesPanel({
  user,
  shipments,
  transporters,
  comparison,
  onSelectComparison,
  onNotify,
  onRefresh,
}: QuotesPanelProps) {
  const [submitting, setSubmitting] = useState(false);
  const [loadingCompareId, setLoadingCompareId] = useState<string | null>(null);
  const [bookingQuoteId, setBookingQuoteId] = useState<string | null>(null);
  const [bookLr, setBookLr] = useState("");

  const quotableShipments = shipments.filter(
    (s) => s.status === "DRAFT" || s.status === "QUOTED"
  );
  const canBookSelectedShipment =
    user.role === "DISPATCH_MANAGER" &&
    (!comparison?.shipment?.shipmentStatus ||
      comparison.shipment.shipmentStatus === "DRAFT" ||
      comparison.shipment.shipmentStatus === "QUOTED");

  const allCalculated = [
    ...(comparison?.comparison?.completeQuotes ?? []),
    ...(comparison?.comparison?.incompleteQuotes ?? []),
    ...(comparison?.comparison?.expiredQuotes ?? []),
  ];

  const handleLoadComparison = async (shipmentId: string) => {
    if (!shipmentId || loadingCompareId) return;
    setLoadingCompareId(shipmentId);
    try {
      const res = await fetch(`/api/shipments/${shipmentId}/quotes`);
      const data = await res.json();
      if (!res.ok) {
        onNotify({ tone: "error", text: data.error || "Failed to load quotations." });
        return;
      }
      onSelectComparison(data);
    } catch {
      onNotify({ tone: "error", text: "Network error loading quotation comparison." });
    } finally {
      setLoadingCompareId(null);
    }
  };

  const handleBookQuote = async (quoteId: string) => {
    const shipmentId = comparison?.shipment?.shipmentId;
    if (!shipmentId || bookingQuoteId) return;
    setBookingQuoteId(quoteId);
    try {
      const res = await fetch(`/api/shipments/${shipmentId}/quotes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CONFIRM_BOOKING",
          quoteId,
          lrNumber: bookLr.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ tone: "error", text: data.error || "Booking confirmation failed." });
        return;
      }
      onNotify({
        tone: "success",
        text: `Booking confirmed for ${comparison?.shipment?.shipmentCode ?? "shipment"}.`,
      });
      setBookLr("");
      await onRefresh();
      await handleLoadComparison(shipmentId);
    } catch {
      onNotify({ tone: "error", text: "Network error confirming booking." });
    } finally {
      setBookingQuoteId(null);
    }
  };

  return (
    <div className="space-y-5">
      {(user.role === "DISPATCH_MANAGER" || user.role === "TRANSPORTER") && (
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
                Submit Transporter Quotation
              </h2>
              <p className="mt-0.5 text-[13px] text-slate-500">
                Minimum chargeable weights, extras, GST, and deadlines are calculated deterministically.
              </p>
            </div>
            {shipments.length > 0 && (
              <div className="flex items-center gap-2 text-[13px]">
                <label htmlFor="compare-select" className="text-slate-600">
                  Inspect:
                </label>
                <select
                  id="compare-select"
                  value={comparison?.shipment?.shipmentId ?? ""}
                  disabled={loadingCompareId !== null}
                  onChange={(e) => {
                    if (e.target.value) void handleLoadComparison(e.target.value);
                  }}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] disabled:opacity-50"
                >
                  <option value="" disabled>
                    Select consignment...
                  </option>
                  {shipments.map((s) => (
                    <option key={s._id} value={s._id}>
                      {s.shipmentCode} ({s.destinationCity})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {quotableShipments.length === 0 ? (
            <p className="text-[13px] text-slate-500">
              No DRAFT or QUOTED consignments are open for new quotations. Add a new consignment on the Dispatch Board first.
            </p>
          ) : (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (submitting) return;
                setSubmitting(true);
                try {
                  const formEl = e.currentTarget;
                  const fd = new FormData(formEl);
                  const shipmentId = String(fd.get("shipmentId"));
                  const res = await fetch(`/api/shipments/${shipmentId}/quotes`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      action: "ADD_QUOTE",
                      transporterId: fd.get("transporterId") || undefined,
                      pricingType: fd.get("pricingType"),
                      ratePerKg: fd.get("ratePerKg") ? Number(fd.get("ratePerKg")) : null,
                      flatAmount: fd.get("flatAmount") ? Number(fd.get("flatAmount")) : null,
                      minChargeableWeightKg: fd.get("minChargeableWeightKg")
                        ? Number(fd.get("minChargeableWeightKg"))
                        : null,
                      doorDeliveryIncluded: fd.get("doorDeliveryIncluded") === "true",
                      doorDeliveryCharge: fd.get("doorDeliveryCharge")
                        ? Number(fd.get("doorDeliveryCharge"))
                        : null,
                      gstIncluded: fd.get("gstIncluded") === "true",
                      gstRatePercent: fd.get("gstRatePercent")
                        ? Number(fd.get("gstRatePercent"))
                        : null,
                    }),
                  });
                  const data = await res.json();
                  if (!res.ok) {
                    onNotify({
                      tone: "error",
                      text: data.error || "Could not save quotation.",
                    });
                    return;
                  }
                  onNotify({ tone: "success", text: "Quotation recorded & versioned." });
                  const cmpRes = await fetch(`/api/shipments/${shipmentId}/quotes`);
                  if (cmpRes.ok) onSelectComparison(await cmpRes.json());
                  await onRefresh();
                } catch {
                  onNotify({ tone: "error", text: "Network error submitting quotation." });
                } finally {
                  setSubmitting(false);
                }
              }}
              className="grid gap-4 sm:grid-cols-2"
            >
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="q-ship">
                  Consignment
                </label>
                <select id="q-ship" name="shipmentId" required className={INPUT_CLASS}>
                  {quotableShipments.map((s) => (
                    <option key={s._id} value={s._id}>
                      {s.shipmentCode} — {s.destinationCity} ({s.actualWeightKg} kg)
                    </option>
                  ))}
                </select>
              </div>

              {user.role === "DISPATCH_MANAGER" && (
                <div>
                  <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="q-trans">
                    Transporter
                  </label>
                  <select id="q-trans" name="transporterId" required className={INPUT_CLASS}>
                    {transporters.map((t) => (
                      <option key={t._id} value={t._id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="q-type">
                  Pricing Basis
                </label>
                <select id="q-type" name="pricingType" className={INPUT_CLASS}>
                  <option value="PER_KG">Per-kg Rate (₹/kg)</option>
                  <option value="FLAT">Flat Consignment Rate (₹)</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="q-rate">
                  Rate per kg (₹)
                </label>
                <input id="q-rate" name="ratePerKg" type="number" min={0} step="0.1" placeholder="e.g. 9" className={INPUT_CLASS} />
              </div>

              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="q-flat">
                  Flat Freight Amount (₹)
                </label>
                <input id="q-flat" name="flatAmount" type="number" min={0} step="1" placeholder="e.g. 7800" className={INPUT_CLASS} />
              </div>

              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="q-minw">
                  Min Chargeable Weight (kg)
                </label>
                <input id="q-minw" name="minChargeableWeightKg" type="number" min={0} placeholder="e.g. 1000" className={INPUT_CLASS} />
              </div>

              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="q-door-inc">
                  Door Delivery Terms
                </label>
                <select id="q-door-inc" name="doorDeliveryIncluded" className={INPUT_CLASS}>
                  <option value="true">Included in quoted freight</option>
                  <option value="false">Extra charge</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="q-door-amt">
                  Door Delivery Extra (₹, optional)
                </label>
                <input id="q-door-amt" name="doorDeliveryCharge" type="number" min={0} placeholder="Optional" className={INPUT_CLASS} />
              </div>

              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="q-gst">
                  GST Treatment
                </label>
                <select id="q-gst" name="gstIncluded" className={INPUT_CLASS}>
                  <option value="false">GST Extra</option>
                  <option value="true">GST Included</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="q-gst-pct">
                  GST Rate (%)
                </label>
                <input id="q-gst-pct" name="gstRatePercent" type="number" min={0} step="0.5" placeholder="e.g. 5" className={INPUT_CLASS} />
              </div>

              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {submitting ? "Saving..." : "Save Quote & Calculate"}
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {comparison?.comparison && comparison.shipment && (
        <section className="overflow-hidden rounded-lg border border-slate-200 bg-white text-[13px]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <div>
              <h3 className="text-[15px] font-semibold tracking-tight text-slate-900">
                Freight Comparison ·{" "}
                <span className="font-mono">{comparison.shipment.shipmentCode}</span> (
                {comparison.shipment.destinationCity},{" "}
                <span className="font-mono tabular-nums">
                  {comparison.shipment.actualWeightKg} kg
                </span>
                )
              </h3>
              {comparison.comparison.missingDataNotice && (
                <p className="mt-0.5 text-[12px] text-amber-700">
                  {comparison.comparison.missingDataNotice}
                </p>
              )}
            </div>
            {canBookSelectedShipment && allCalculated.length > 0 && (
              <div className="flex items-center gap-2">
                <label htmlFor="book-lr-input" className="text-[12px] text-slate-600">
                  Assign LR on book:
                </label>
                <input
                  id="book-lr-input"
                  value={bookLr}
                  onChange={(e) => setBookLr(e.target.value)}
                  placeholder="e.g. GR-5001"
                  className="w-32 rounded-md border border-slate-300 px-2.5 py-1 text-[13px]"
                />
              </div>
            )}
          </div>

          {allCalculated.length === 0 ? (
            <p className="px-5 py-5 text-slate-500">
              No quotations recorded for this consignment yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-slate-200 bg-slate-50/70 text-[12px] text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Transporter</th>
                    <th className="px-4 py-2.5 font-medium">Billed Weight</th>
                    <th className="px-4 py-2.5 font-medium">Base</th>
                    <th className="px-4 py-2.5 font-medium">Extras</th>
                    <th className="px-4 py-2.5 font-medium">Known Total</th>
                    <th className="px-4 py-2.5 font-medium">Completeness</th>
                    {canBookSelectedShipment && (
                      <th className="px-4 py-2.5 text-right font-medium">Action</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {allCalculated.map((q) => (
                    <QuoteRow
                      key={q.quoteId}
                      quote={q}
                      cheapestCompleteId={comparison.comparison!.cheapestCompleteQuoteId}
                      canBook={canBookSelectedShipment}
                      bookingQuoteId={bookingQuoteId}
                      onBook={handleBookQuote}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {comparison.comparison.recommendations.length > 0 && (
            <ul className="space-y-1 border-t border-slate-100 px-5 py-3.5 text-slate-700">
              {comparison.comparison.recommendations.map((rec, i) => (
                <li key={i}>• {rec}</li>
              ))}
            </ul>
          )}

          {comparison.recommendation && (
            <div className="border-t border-slate-200 px-5 py-4">
              <p className="font-semibold text-slate-900">
                Recommendation Summary: {comparison.recommendation.summary}
              </p>
              {comparison.recommendation.rankedEligible.length > 0 && (
                <div className="mt-2.5 space-y-2">
                  {comparison.recommendation.rankedEligible.map((item) => (
                    <div
                      key={item.quoteId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2"
                    >
                      <span className="font-medium text-slate-900">
                        {item.transporterName} — Score {item.score}/100
                      </span>
                      <span className="font-mono text-[12px] tabular-nums text-slate-600">
                        Cost {item.scoreBreakdown.costScore}/40 · On-time{" "}
                        {item.scoreBreakdown.reliabilityScore}/30 · Safety{" "}
                        {item.scoreBreakdown.safetyScore}/20 · Deadline{" "}
                        {item.scoreBreakdown.deadlineScore}/10
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {comparison.recommendation.disqualified.length > 0 && (
                <div className="mt-2.5 space-y-1 text-[12px] text-rose-700">
                  {comparison.recommendation.disqualified.map((item) => (
                    <div key={item.quoteId}>
                      Disqualified — {item.transporterName}:{" "}
                      {item.hardConstraintFailures.join("; ")}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
