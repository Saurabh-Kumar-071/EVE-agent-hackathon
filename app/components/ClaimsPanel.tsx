"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import type { BannerNotice, ClaimRecord, SessionUser, ShipmentRow } from "./types";

interface ClaimsPanelProps {
  user: SessionUser;
  shipments: ShipmentRow[];
  claims: ClaimRecord[];
  onNotify: (notice: BannerNotice) => void;
  onRefresh: () => Promise<void>;
}

const INPUT_CLASS =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none";

export function ClaimsPanel({
  user,
  shipments,
  claims,
  onNotify,
  onRefresh,
}: ClaimsPanelProps) {
  const [reporting, setReporting] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [disputingId, setDisputingId] = useState<string | null>(null);
  const [editedAmounts, setEditedAmounts] = useState<Record<string, string>>({});
  const [disputeNotes, setDisputeNotes] = useState<Record<string, string>>({});

  const canReportDamage = user.role === "DISPATCH_MANAGER" || user.role === "DEALER";

  const handleReportDamage = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (reporting) return;
    setReporting(true);
    try {
      const formEl = e.currentTarget;
      const fd = new FormData(formEl);
      const res = await fetch("/api/claims", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "REPORT_DAMAGE",
          shipmentId: String(fd.get("shipmentId")),
          damagedItems: [
            {
              itemName: String(fd.get("itemName")).trim(),
              quantityDamaged: Number(fd.get("quantityDamaged")),
              description: String(fd.get("description")).trim(),
              estimatedLossAmount: fd.get("estimatedLossAmount")
                ? Number(fd.get("estimatedLossAmount"))
                : undefined,
            },
          ],
          notes: String(fd.get("notes") ?? "").trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ tone: "error", text: data.error || "Could not record damage." });
        return;
      }
      onNotify({
        tone: "success",
        text: `Damage report logged for ${data.shipmentCode ?? "shipment"}.`,
      });
      formEl.reset();
      await onRefresh();
    } catch {
      onNotify({ tone: "error", text: "Network error reporting damage." });
    } finally {
      setReporting(false);
    }
  };

  const handlePrepareDraft = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (drafting) return;
    setDrafting(true);
    try {
      const fd = new FormData(e.currentTarget);
      const res = await fetch("/api/claims", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "PREPARE_DRAFT",
          shipmentId: String(fd.get("shipmentId")),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ tone: "error", text: data.error || "Could not prepare claim." });
        return;
      }
      if (data.status === "BLOCKED") {
        onNotify({
          tone: "error",
          text: data.readiness?.blockedReason || "Claim draft blocked.",
        });
      } else {
        onNotify({
          tone: "success",
          text: `Claim draft prepared (${data.status}). Review evidence before approving.`,
        });
      }
      await onRefresh();
    } catch {
      onNotify({ tone: "error", text: "Network error preparing claim draft." });
    } finally {
      setDrafting(false);
    }
  };

  const handleDecision = async (
    claim: ClaimRecord,
    decision: "APPROVE" | "REJECT"
  ) => {
    if (decidingId) return;
    setDecidingId(claim._id);
    try {
      const overrideStr = editedAmounts[claim._id]?.trim();
      const editedAmount =
        decision === "APPROVE" && overrideStr ? Number(overrideStr) : undefined;
      if (editedAmount !== undefined && (!Number.isFinite(editedAmount) || editedAmount < 0)) {
        onNotify({ tone: "error", text: "Approved amount must be a valid number." });
        return;
      }

      const res = await fetch("/api/claims", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          claimId: claim._id,
          expectedVersion: claim.version,
          decision,
          editedAmount,
          rejectionReason:
            decision === "REJECT" ? "Held by manager pending supporting proof." : undefined,
          dispatchNow: decision === "APPROVE",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ tone: "error", text: data.error || "Claim action failed." });
        return;
      }
      onNotify({
        tone: "success",
        text:
          decision === "APPROVE"
            ? "Claim approved and queued/dispatched idempotently."
            : "Claim draft held/rejected.",
      });
      await onRefresh();
    } catch {
      onNotify({ tone: "error", text: "Network error deciding claim." });
    } finally {
      setDecidingId(null);
    }
  };

  const handleDispute = async (claimId: string) => {
    const reason = disputeNotes[claimId]?.trim();
    if (!reason || disputingId) {
      onNotify({ tone: "error", text: "Enter a dispute reason first." });
      return;
    }
    setDisputingId(claimId);
    try {
      const res = await fetch("/api/claims", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "DISPUTE_CLAIM",
          claimId,
          reason,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ tone: "error", text: data.error || "Could not record dispute." });
        return;
      }
      onNotify({
        tone: "info",
        text: "Dispute noted alongside original evidence for Dispatch Manager review.",
      });
      await onRefresh();
    } catch {
      onNotify({ tone: "error", text: "Network error submitting dispute." });
    } finally {
      setDisputingId(null);
    }
  };

  return (
    <div className="space-y-5">
      {canReportDamage && shipments.length > 0 && (
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
            Report Missing or Damaged Goods
          </h2>
          <form onSubmit={handleReportDamage} className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="dmg-ship">
                Shipment
              </label>
              <select id="dmg-ship" name="shipmentId" required className={INPUT_CLASS}>
                {shipments.map((s) => (
                  <option key={s._id} value={s._id}>
                    {s.shipmentCode} — {s.destinationCity} ({s.status})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="dmg-item">
                Damaged Item
              </label>
              <input id="dmg-item" name="itemName" required placeholder="e.g. Motor Housing" className={INPUT_CLASS} />
            </div>
            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="dmg-qty">
                Quantity Damaged
              </label>
              <input id="dmg-qty" name="quantityDamaged" type="number" min={1} defaultValue={1} required className={INPUT_CLASS} />
            </div>
            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="dmg-loss">
                Estimated Loss (₹)
              </label>
              <input id="dmg-loss" name="estimatedLossAmount" type="number" min={0} placeholder="e.g. 9600" className={INPUT_CLASS} />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="dmg-desc">
                Damage Description
              </label>
              <input
                id="dmg-desc"
                name="description"
                required
                placeholder="e.g. Cracked casing on arrival; unloaded without transporter LR remark"
                className={INPUT_CLASS}
              />
            </div>
            <div className="sm:col-span-2">
              <button
                type="submit"
                disabled={reporting}
                className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {reporting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {reporting ? "Logging..." : "Log Damage Report"}
              </button>
            </div>
          </form>
        </section>
      )}

      {user.role === "DISPATCH_MANAGER" && shipments.length > 0 && (
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-[15px] font-semibold tracking-tight text-slate-900">
            Prepare Claim Draft (Requires Manager Approval)
          </h3>
          <form onSubmit={handlePrepareDraft} className="mt-3 flex flex-wrap gap-2.5">
            <select
              name="shipmentId"
              aria-label="Select shipment for claim draft"
              className={`${INPUT_CLASS} flex-1`}
            >
              {shipments.map((s) => (
                <option key={s._id} value={s._id}>
                  {s.shipmentCode} — {s.destinationCity} ({s.status})
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={drafting}
              className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {drafting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {drafting ? "Preparing..." : "Prepare Claim Draft"}
            </button>
          </form>
        </section>
      )}

      <section className="space-y-4">
        {claims.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-white p-5 text-[13px] text-slate-500">
            No damage claims prepared yet.
          </div>
        ) : (
          claims.map((c) => (
            <article
              key={c._id}
              className="rounded-lg border border-slate-200 bg-white p-5 text-[13px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <span className="font-mono font-semibold text-slate-900">
                    Claim #{c._id.slice(-6)}
                  </span>{" "}
                  · LR <span className="font-mono">{c.lrNumber ?? "Missing"}</span> · Draft{" "}
                  <span className="font-mono font-semibold tabular-nums">
                    ₹{c.approvedAmount ?? c.originalDraftAmount}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                    {c.policyStatus}
                  </span>
                  <span
                    className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                      c.approvalStatus === "APPROVED" ||
                      c.approvalStatus === "SUBMITTED"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                        : c.approvalStatus === "REJECTED" ||
                            c.approvalStatus === "DISPUTED"
                          ? "border-rose-200 bg-rose-50 text-rose-700"
                          : "border-amber-200 bg-amber-50 text-amber-800"
                    }`}
                  >
                    {c.approvalStatus}
                  </span>
                </div>
              </div>

              {c.missingEvidence.length > 0 && (
                <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-900">
                  Missing evidence: {c.missingEvidence.join(" · ")}
                </div>
              )}

              {c.riskWarnings.length > 0 && (
                <ul className="mt-2.5 space-y-1 text-[12px] text-slate-600">
                  {c.riskWarnings.map((w, i) => (
                    <li key={i}>• {w}</li>
                  ))}
                </ul>
              )}

              <pre className="mt-3 whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50/70 p-3.5 font-sans text-[13px] leading-relaxed text-slate-800">
                {c.draftLetter}
              </pre>

              {user.role === "DISPATCH_MANAGER" &&
                c.approvalStatus === "PENDING_APPROVAL" && (
                  <div className="mt-3.5 flex flex-wrap items-center gap-2.5 border-t border-slate-100 pt-3.5">
                    <label
                      htmlFor={`amt-${c._id}`}
                      className="text-[12px] font-medium text-slate-600"
                    >
                      Approve Amount (₹):
                    </label>
                    <input
                      id={`amt-${c._id}`}
                      type="number"
                      min={0}
                      placeholder={String(c.originalDraftAmount)}
                      value={editedAmounts[c._id] ?? ""}
                      onChange={(e) =>
                        setEditedAmounts((prev) => ({
                          ...prev,
                          [c._id]: e.target.value,
                        }))
                      }
                      className="w-28 rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-[13px]"
                    />
                    <button
                      type="button"
                      disabled={decidingId !== null}
                      onClick={() => void handleDecision(c, "APPROVE")}
                      className="rounded-md bg-emerald-700 px-3.5 py-1.5 text-[13px] font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      {decidingId === c._id ? "Submitting..." : "Approve & Dispatch"}
                    </button>
                    <button
                      type="button"
                      disabled={decidingId !== null}
                      onClick={() => void handleDecision(c, "REJECT")}
                      className="rounded-md border border-rose-300 px-3.5 py-1.5 text-[13px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      Hold / Reject
                    </button>
                  </div>
                )}

              {user.role === "TRANSPORTER" &&
                ["PENDING_APPROVAL", "APPROVED", "SUBMITTED"].includes(
                  c.approvalStatus
                ) && (
                  <div className="mt-3.5 flex flex-wrap items-center gap-2.5 border-t border-slate-100 pt-3.5">
                    <input
                      value={disputeNotes[c._id] ?? ""}
                      onChange={(e) =>
                        setDisputeNotes((prev) => ({
                          ...prev,
                          [c._id]: e.target.value,
                        }))
                      }
                      placeholder="Enter transporter dispute reason..."
                      className={`${INPUT_CLASS} flex-1`}
                    />
                    <button
                      type="button"
                      disabled={disputingId !== null}
                      onClick={() => void handleDispute(c._id)}
                      className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {disputingId === c._id ? "Recording..." : "Submit Dispute"}
                    </button>
                  </div>
                )}
            </article>
          ))
        )}
      </section>
    </div>
  );
}
