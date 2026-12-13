"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, LogOut, Truck, X } from "lucide-react";
import type { UserRole } from "@/db/models";
import { AuthScreen } from "./AuthScreen";
import { ClaimsPanel } from "./ClaimsPanel";
import { DocumentsPanel } from "./DocumentsPanel";
import { EveAssistantPanel } from "./EveAssistantPanel";
import { MasterDataPanel } from "./MasterDataPanel";
import { MessagesPanel } from "./MessagesPanel";
import { QuotesPanel } from "./QuotesPanel";
import type {
  BannerNotice,
  ClaimRecord,
  DashboardTab,
  DealerRow,
  InvoiceAuditSummary,
  InvoiceRecordRow,
  OverdueSummary,
  QuoteComparisonPayload,
  RouteLaneRow,
  SessionUser,
  ShipmentRow,
  TeamMemberRow,
  TransporterRow,
} from "./types";

const ROLE_TABS: Record<UserRole, Array<{ key: DashboardTab; label: string }>> = {
  DISPATCH_MANAGER: [
    { key: "BOARD", label: "Dispatch Board" },
    { key: "QUOTES", label: "Quotations" },
    { key: "DOCUMENTS", label: "Invoices & Docs" },
    { key: "CLAIMS", label: "Claims" },
    { key: "MASTER_DATA", label: "Directory & Team" },
    { key: "MESSAGES", label: "Messages" },
  ],
  COMPANY_OWNER: [
    { key: "BOARD", label: "Overview" },
    { key: "DOCUMENTS", label: "Invoice Audit" },
    { key: "CLAIMS", label: "Claims" },
    { key: "MASTER_DATA", label: "Directory & Team" },
  ],
  TRANSPORTER: [
    { key: "BOARD", label: "Assigned Shipments" },
    { key: "QUOTES", label: "Submit Quotes" },
    { key: "MESSAGES", label: "Status Update" },
    { key: "DOCUMENTS", label: "Upload LR / Docs" },
    { key: "CLAIMS", label: "Claim Disputes" },
  ],
  DEALER: [
    { key: "BOARD", label: "My Shipments" },
    { key: "CLAIMS", label: "Report Damage" },
    { key: "DOCUMENTS", label: "Upload Photos" },
  ],
};

const INPUT_CLASS =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none";

function formatRoleLabel(role: UserRole): string {
  switch (role) {
    case "DISPATCH_MANAGER":
      return "Dispatch Manager";
    case "COMPANY_OWNER":
      return "Company Owner";
    case "TRANSPORTER":
      return "Transporter";
    case "DEALER":
      return "Dealer";
  }
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case "DELIVERED":
    case "CLOSED":
      return "border-emerald-200 bg-emerald-50 text-emerald-700";
    case "DELAYED":
    case "DAMAGED_REPORTED":
      return "border-rose-200 bg-rose-50 text-rose-700";
    case "BOOKED":
    case "PICKED_UP":
    case "IN_TRANSIT":
      return "border-sky-200 bg-sky-50 text-sky-700";
    default:
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

export function DispatchDashboard() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [companyName, setCompanyName] = useState("");
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [banner, setBanner] = useState<BannerNotice | null>(null);
  const [tab, setTab] = useState<DashboardTab>("BOARD");

  const [shipments, setShipments] = useState<ShipmentRow[]>([]);
  const [attention, setAttention] = useState<OverdueSummary>({
    overdue: [],
    missingPromisedDate: [],
  });
  const [transporters, setTransporters] = useState<TransporterRow[]>([]);
  const [lanes, setLanes] = useState<RouteLaneRow[]>([]);
  const [dealers, setDealers] = useState<DealerRow[]>([]);
  const [teamMembers, setTeamMembers] = useState<TeamMemberRow[]>([]);
  const [auditReport, setAuditReport] = useState<InvoiceAuditSummary | null>(null);
  const [invoices, setInvoices] = useState<InvoiceRecordRow[]>([]);
  const [claims, setClaims] = useState<ClaimRecord[]>([]);
  const [selectedComparison, setSelectedComparison] =
    useState<QuoteComparisonPayload | null>(null);

  const [savingShipment, setSavingShipment] = useState(false);
  const [comparingId, setComparingId] = useState<string | null>(null);
  const [selectedDealerId, setSelectedDealerId] = useState("");
  const [dealerNameDraft, setDealerNameDraft] = useState("");

  const refreshAll = useCallback(async (activeUser: SessionUser) => {
    const canManageOrInspectTeam =
      activeUser.role === "DISPATCH_MANAGER" ||
      activeUser.role === "COMPANY_OWNER";

    const [shipRes, masterRes, claimRes, invRes, teamRes] = await Promise.all([
      fetch("/api/shipments"),
      fetch("/api/master-data"),
      fetch("/api/claims"),
      canManageOrInspectTeam ? fetch("/api/invoices") : Promise.resolve(null),
      canManageOrInspectTeam ? fetch("/api/team") : Promise.resolve(null),
    ]);

    if (shipRes.ok) {
      const sData = await shipRes.json();
      setShipments(sData.shipments ?? []);
      setAttention(sData.attention ?? { overdue: [], missingPromisedDate: [] });
    }
    if (masterRes.ok) {
      const mData = await masterRes.json();
      setTransporters(mData.transporters ?? []);
      setLanes(mData.lanes ?? []);
      setDealers(mData.dealers ?? []);
    }
    if (claimRes.ok) {
      const cData = await claimRes.json();
      setClaims(cData.claims ?? []);
    }
    if (invRes && invRes.ok) {
      const iData = await invRes.json();
      setAuditReport(iData.audit ?? null);
      setInvoices(iData.invoices ?? []);
    } else {
      setAuditReport(null);
      setInvoices([]);
    }
    if (teamRes && teamRes.ok) {
      const tData = await teamRes.json();
      setTeamMembers(tData.members ?? []);
      if (tData.inviteCode) {
        setInviteCode(tData.inviteCode);
      }
    } else {
      setTeamMembers([]);
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const meRes = await fetch("/api/auth/me");
        if (meRes.ok) {
          const data = await meRes.json();
          setUser(data.user);
          setCompanyName(data.company?.name ?? "");
          setInviteCode(data.company?.inviteCode ?? null);
          await refreshAll(data.user);
        }
      } finally {
        setLoadingAuth(false);
      }
    })();
  }, [refreshAll]);

  const allowedTabs = useMemo(
    () => (user ? ROLE_TABS[user.role] : []),
    [user]
  );

  useEffect(() => {
    if (user && !allowedTabs.some((t) => t.key === tab)) {
      setTab("BOARD");
    }
  }, [user, allowedTabs, tab]);

  const handleAuthenticated = async (
    nextUser: SessionUser,
    nextCompanyName?: string
  ) => {
    setUser(nextUser);
    if (nextCompanyName) {
      setCompanyName(nextCompanyName);
    }
    const meRes = await fetch("/api/auth/me");
    if (meRes.ok) {
      const me = await meRes.json();
      setCompanyName(me.company?.name ?? nextCompanyName ?? "");
      setInviteCode(me.company?.inviteCode ?? null);
    }
    setBanner(null);
    setSelectedComparison(null);
    await refreshAll(nextUser);
  };

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    setUser(null);
    setCompanyName("");
    setInviteCode(null);
    setShipments([]);
    setClaims([]);
    setInvoices([]);
    setTeamMembers([]);
    setAuditReport(null);
    setSelectedComparison(null);
    setBanner(null);
  };

  const handleCreateShipment = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!user || savingShipment) return;
    setSavingShipment(true);
    try {
      const formEl = e.currentTarget;
      const fd = new FormData(formEl);
      const res = await fetch("/api/shipments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dealerId: selectedDealerId || null,
          dealerName:
            dealerNameDraft.trim() || String(fd.get("dealerName") ?? "").trim(),
          destinationCity: String(fd.get("destinationCity") ?? "").trim(),
          destinationState: String(fd.get("destinationState") ?? "").trim(),
          cargoDescription: String(fd.get("cargoDescription") ?? "").trim(),
          itemCount: Number(fd.get("itemCount")),
          actualWeightKg: Number(fd.get("actualWeightKg")),
          lrNumber: String(fd.get("lrNumber") ?? "").trim() || null,
          promisedDeliveryDate: fd.get("promisedDeliveryDate") || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ tone: "error", text: data.error || "Could not save shipment." });
        return;
      }
      setBanner({
        tone: "success",
        text: `Consignment ${data.shipment.shipmentCode} saved.`,
      });
      formEl.reset();
      setSelectedDealerId("");
      setDealerNameDraft("");
      await refreshAll(user);
    } catch {
      setBanner({ tone: "error", text: "Network error creating shipment." });
    } finally {
      setSavingShipment(false);
    }
  };

  if (loadingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center gap-2 text-[13px] text-slate-600">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading Dispatch Workspace...
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  const openPendingClaimsCount = claims.filter(
    (c) => c.approvalStatus === "PENDING_APPROVAL"
  ).length;

  return (
    <div className="min-h-screen bg-[#f6f7f9] text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-900">
              <Truck className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-[15px] font-semibold tracking-tight text-slate-900">
                {companyName || "Logistics Workspace"}
              </h1>
              <p className="text-[12px] text-slate-500">
                {user.name} ·{" "}
                <span className="font-medium text-slate-700">
                  {formatRoleLabel(user.role)}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[13px] font-medium text-slate-700 hover:bg-slate-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1440px] gap-6 px-4 py-6 sm:px-6 lg:grid-cols-12">
        <div className="min-w-0 space-y-5 lg:col-span-7">
          {banner && (
            <div
              role="status"
              className={`flex items-start justify-between gap-3 rounded-md border px-3.5 py-2.5 text-[13px] ${
                banner.tone === "error"
                  ? "border-rose-200 bg-rose-50 text-rose-800"
                  : banner.tone === "success"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                    : "border-slate-200 bg-white text-slate-800"
              }`}
            >
              <span>{banner.text}</span>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => setBanner(null)}
                className="mt-0.5 text-slate-500 hover:text-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            <div className="px-4 py-3">
              <div className="text-[12px] font-medium text-slate-500">
                Consignments
              </div>
              <div className="mt-0.5 text-xl font-semibold tracking-tight tabular-nums text-slate-900">
                {shipments.length}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[12px] font-medium text-slate-500">Overdue</div>
              <div
                className={`mt-0.5 text-xl font-semibold tracking-tight tabular-nums ${
                  attention.overdue.length > 0 ? "text-rose-700" : "text-slate-900"
                }`}
              >
                {attention.overdue.length}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[12px] font-medium text-slate-500">
                Invoice Flags
              </div>
              <div className="mt-0.5 text-xl font-semibold tracking-tight tabular-nums text-slate-900">
                {auditReport
                  ? auditReport.discrepancyCount + auditReport.needsReviewCount
                  : "—"}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[12px] font-medium text-slate-500">
                Pending Claims
              </div>
              <div className="mt-0.5 text-xl font-semibold tracking-tight tabular-nums text-slate-900">
                {openPendingClaimsCount}
              </div>
            </div>
          </div>

          <nav
            aria-label="Workspace sections"
            className="flex flex-wrap gap-1 border-b border-slate-200 text-[13px] font-medium"
          >
            {allowedTabs.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`whitespace-nowrap border-b-2 px-3 py-2.5 transition-colors ${
                  tab === key
                    ? "border-slate-900 text-slate-900"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          {tab === "BOARD" && (
            <div className="space-y-5">
              {attention.overdue.length > 0 && (
                <section className="rounded-lg border border-rose-200 bg-rose-50/70 p-4 text-[13px]">
                  <h2 className="font-semibold text-rose-900">
                    Overdue Consignments ({attention.overdue.length})
                  </h2>
                  <ul className="mt-2 space-y-1 text-rose-800">
                    {attention.overdue.map((o) => (
                      <li key={o.shipmentCode}>
                        <span className="font-mono font-semibold">{o.shipmentCode}</span>{" "}
                        → {o.destinationCity} · {o.daysOverdue}d overdue · LR{" "}
                        <span className="font-mono">{o.lrNumber ?? "missing"}</span>
                        {o.driverPhoneNote ? ` · ${o.driverPhoneNote}` : ""}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3.5">
                  <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
                    Active Consignments ({shipments.length})
                  </h2>
                </div>

                {shipments.length === 0 ? (
                  <div className="px-5 py-6 text-[13px] text-slate-500">
                    No consignments recorded yet in this workspace.{" "}
                    {user.role === "DISPATCH_MANAGER"
                      ? "Create a new shipment below or upload a historical Excel/CSV sheet in Invoices & Docs."
                      : ""}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[13px]">
                      <thead className="border-b border-slate-200 bg-slate-50/70 text-[12px] text-slate-500">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">Code</th>
                          <th className="px-4 py-2.5 font-medium">Destination</th>
                          <th className="px-4 py-2.5 font-medium">Cargo</th>
                          <th className="px-4 py-2.5 font-medium">LR</th>
                          <th className="px-4 py-2.5 font-medium">Status</th>
                          {user.role === "DISPATCH_MANAGER" && (
                            <th className="px-4 py-2.5 text-right font-medium">
                              Quotes
                            </th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {shipments.map((s) => (
                          <tr key={s._id} className="hover:bg-slate-50/60">
                            <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                              {s.shipmentCode}
                            </td>
                            <td className="px-4 py-3 text-slate-700">
                              {s.destinationCity}, {s.destinationState}
                            </td>
                            <td className="px-4 py-3 text-slate-700">
                              {s.cargoDescription}{" "}
                              <span className="font-mono text-[12px] tabular-nums text-slate-500">
                                ({s.actualWeightKg} kg)
                              </span>
                            </td>
                            <td className="px-4 py-3 font-mono text-[12px] text-slate-700">
                              {s.lrNumber || "—"}
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${statusBadgeClass(
                                  s.status
                                )}`}
                              >
                                {s.status}
                              </span>
                            </td>
                            {user.role === "DISPATCH_MANAGER" && (
                              <td className="px-4 py-3 text-right">
                                <button
                                  type="button"
                                  disabled={comparingId !== null}
                                  onClick={async () => {
                                    setComparingId(s._id);
                                    try {
                                      const res = await fetch(
                                        `/api/shipments/${s._id}/quotes`
                                      );
                                      const data = await res.json();
                                      if (res.ok) {
                                        setSelectedComparison(data);
                                        setTab("QUOTES");
                                      } else {
                                        setBanner({
                                          tone: "error",
                                          text: data.error || "Could not load quotes.",
                                        });
                                      }
                                    } finally {
                                      setComparingId(null);
                                    }
                                  }}
                                  className="text-[13px] font-medium text-slate-700 underline underline-offset-2 hover:text-slate-900 disabled:opacity-50"
                                >
                                  {comparingId === s._id ? "Loading..." : "Compare"}
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {user.role === "DISPATCH_MANAGER" && (
                <section className="rounded-lg border border-slate-200 bg-white p-5">
                  <h3 className="text-[15px] font-semibold tracking-tight text-slate-900">
                    New Shipment Requirement
                  </h3>
                  <p className="mt-0.5 text-[13px] text-slate-500">
                    Enter consignment details for carrier quoting and dispatch tracking.
                  </p>
                  <form
                    onSubmit={handleCreateShipment}
                    className="mt-4 grid gap-4 sm:grid-cols-2"
                  >
                    {dealers.length > 0 && (
                      <div>
                        <label
                          className="mb-1.5 block text-[13px] font-medium text-slate-700"
                          htmlFor="sh-dealer-select"
                        >
                          Registered Dealer (optional)
                        </label>
                        <select
                          id="sh-dealer-select"
                          value={selectedDealerId}
                          onChange={(e) => {
                            const id = e.target.value;
                            setSelectedDealerId(id);
                            const matched = dealers.find((d) => d._id === id);
                            if (matched) setDealerNameDraft(matched.name);
                          }}
                          className={INPUT_CLASS}
                        >
                          <option value="">Custom dealer entry</option>
                          {dealers.map((d) => (
                            <option key={d._id} value={d._id}>
                              {d.name} ({d.city})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="sh-dealer"
                      >
                        Dealer Name
                      </label>
                      <input
                        id="sh-dealer"
                        name="dealerName"
                        required
                        value={dealerNameDraft}
                        onChange={(e) => setDealerNameDraft(e.target.value)}
                        placeholder="Consignee / Dealer name"
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="sh-cargo"
                      >
                        Cargo Description
                      </label>
                      <input
                        id="sh-cargo"
                        name="cargoDescription"
                        required
                        placeholder="e.g. 25 centrifugal pumps"
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="sh-city"
                      >
                        Destination City
                      </label>
                      <input
                        id="sh-city"
                        name="destinationCity"
                        required
                        placeholder="Destination city"
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="sh-state"
                      >
                        Destination State
                      </label>
                      <input
                        id="sh-state"
                        name="destinationState"
                        required
                        placeholder="Destination state"
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="sh-qty"
                      >
                        Quantity
                      </label>
                      <input
                        id="sh-qty"
                        name="itemCount"
                        type="number"
                        min={1}
                        required
                        placeholder="25"
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="sh-weight"
                      >
                        Actual Weight (kg)
                      </label>
                      <input
                        id="sh-weight"
                        name="actualWeightKg"
                        type="number"
                        step="0.1"
                        min={0.1}
                        required
                        placeholder="900"
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="sh-lr"
                      >
                        LR Number (optional)
                      </label>
                      <input
                        id="sh-lr"
                        name="lrNumber"
                        placeholder="Optional"
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="sh-date"
                      >
                        Promised Delivery Date (optional)
                      </label>
                      <input
                        id="sh-date"
                        name="promisedDeliveryDate"
                        type="date"
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <button
                        type="submit"
                        disabled={savingShipment}
                        className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        {savingShipment && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {savingShipment ? "Saving..." : "Save Consignment"}
                      </button>
                    </div>
                  </form>
                </section>
              )}
            </div>
          )}

          {tab === "MASTER_DATA" && (
            <MasterDataPanel
              user={user}
              lanes={lanes}
              transporters={transporters}
              dealers={dealers}
              teamMembers={teamMembers}
              inviteCode={inviteCode}
              onInviteCodeChange={setInviteCode}
              onNotify={setBanner}
              onRefresh={() => refreshAll(user)}
            />
          )}

          {tab === "QUOTES" && (
            <QuotesPanel
              user={user}
              shipments={shipments}
              transporters={transporters}
              comparison={selectedComparison}
              onSelectComparison={setSelectedComparison}
              onNotify={setBanner}
              onRefresh={() => refreshAll(user)}
            />
          )}

          {tab === "DOCUMENTS" && (
            <DocumentsPanel
              user={user}
              shipments={shipments}
              auditReport={auditReport}
              invoices={invoices}
              onNotify={setBanner}
              onRefresh={() => refreshAll(user)}
            />
          )}

          {tab === "CLAIMS" && (
            <ClaimsPanel
              user={user}
              shipments={shipments}
              claims={claims}
              onNotify={setBanner}
              onRefresh={() => refreshAll(user)}
            />
          )}

          {tab === "MESSAGES" && (
            <MessagesPanel
              shipments={shipments}
              onNotify={setBanner}
              onRefresh={() => refreshAll(user)}
            />
          )}
        </div>

        <div className="min-w-0 lg:col-span-5">
          <EveAssistantPanel key={user.userId} role={user.role} />
        </div>
      </div>
    </div>
  );
}
