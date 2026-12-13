"use client";

import { useState } from "react";
import { Copy, Loader2, RefreshCw } from "lucide-react";
import type { UserRole } from "@/db/models";
import type {
  BannerNotice,
  DealerRow,
  RouteLaneRow,
  SessionUser,
  TeamMemberRow,
  TransporterRow,
} from "./types";

interface MasterDataPanelProps {
  user: SessionUser;
  lanes: RouteLaneRow[];
  transporters: TransporterRow[];
  dealers: DealerRow[];
  teamMembers: TeamMemberRow[];
  inviteCode?: string | null;
  onInviteCodeChange?: (nextCode: string) => void;
  onNotify: (notice: BannerNotice) => void;
  onRefresh: () => Promise<void>;
}

const INPUT_CLASS =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none";

const BTN_PRIMARY =
  "inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50";

export function MasterDataPanel({
  user,
  lanes,
  transporters,
  dealers,
  teamMembers,
  inviteCode,
  onInviteCodeChange,
  onNotify,
  onRefresh,
}: MasterDataPanelProps) {
  const [savingKind, setSavingKind] = useState<string | null>(null);
  const [memberRole, setMemberRole] = useState<UserRole>("COMPANY_OWNER");
  const [transporterChoice, setTransporterChoice] = useState<string>("__NEW__");
  const [dealerChoice, setDealerChoice] = useState<string>("__NEW__");
  const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null);
  const [rotatingInvite, setRotatingInvite] = useState(false);
  const canEdit = user.role === "DISPATCH_MANAGER";

  const effectiveTransporterChoice =
    transporters.length === 0 ? "__NEW__" : transporterChoice;
  const effectiveDealerChoice = dealers.length === 0 ? "__NEW__" : dealerChoice;

  const handleCopyInviteCode = async () => {
    if (!inviteCode) return;
    try {
      await navigator.clipboard.writeText(inviteCode);
      onNotify({ tone: "success", text: "Workspace invite code copied." });
    } catch {
      onNotify({ tone: "info", text: `Workspace invite code: ${inviteCode}` });
    }
  };

  const handleRotateInviteCode = async () => {
    if (rotatingInvite) return;
    setRotatingInvite(true);
    try {
      const res = await fetch("/api/team", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "ROTATE_INVITE" }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ tone: "error", text: data.error || "Could not rotate invite code." });
        return;
      }
      if (data.inviteCode) {
        onInviteCodeChange?.(data.inviteCode);
        onNotify({ tone: "success", text: "Generated new workspace invite code." });
      }
    } catch {
      onNotify({ tone: "error", text: "Network error rotating invite code." });
    } finally {
      setRotatingInvite(false);
    }
  };

  const postMasterRecord = async (
    kind: string,
    payload: Record<string, unknown>,
    formEl: HTMLFormElement,
    successText: string
  ) => {
    if (savingKind) return;
    setSavingKind(kind);
    try {
      const res = await fetch("/api/master-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ tone: "error", text: data.error || "Could not save record." });
        return;
      }
      onNotify({ tone: "success", text: successText });
      formEl.reset();
      await onRefresh();
    } catch {
      onNotify({ tone: "error", text: "Network error saving master data." });
    } finally {
      setSavingKind(null);
    }
  };

  const handleCreateTeamMember = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (savingKind) return;
    setSavingKind("TEAM_MEMBER");
    try {
      const formEl = e.currentTarget;
      const fd = new FormData(formEl);
      const email = String(fd.get("email") ?? "").trim();
      const usingNewTransporter =
        memberRole === "TRANSPORTER" && effectiveTransporterChoice === "__NEW__";
      const usingNewDealer =
        memberRole === "DEALER" && effectiveDealerChoice === "__NEW__";

      const payload: Record<string, unknown> = {
        name: String(fd.get("name") ?? "").trim(),
        email,
        password: String(fd.get("password") ?? ""),
        role: memberRole,
      };

      if (memberRole === "TRANSPORTER") {
        if (usingNewTransporter) {
          payload.entityName = String(fd.get("entityName") ?? "").trim() || undefined;
          payload.phone = String(fd.get("phone") ?? "").trim();
          const statesRaw = String(fd.get("coveredStates") ?? "");
          if (statesRaw.trim()) {
            payload.coveredStates = statesRaw
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
          }
          const capRaw = String(fd.get("maxVehicleCapacityKg") ?? "").trim();
          if (capRaw) {
            payload.maxVehicleCapacityKg = Number(capRaw);
          }
        } else {
          payload.linkedTransporterId = effectiveTransporterChoice || null;
        }
      } else if (memberRole === "DEALER") {
        if (usingNewDealer) {
          payload.entityName = String(fd.get("entityName") ?? "").trim() || undefined;
          payload.phone = String(fd.get("phone") ?? "").trim();
          payload.city = String(fd.get("city") ?? "").trim();
          payload.state = String(fd.get("state") ?? "").trim();
        } else {
          payload.linkedDealerId = effectiveDealerChoice || null;
        }
      }

      const res = await fetch("/api/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ tone: "error", text: data.error || "Could not create user." });
        return;
      }
      onNotify({
        tone: "success",
        text: `Created ${memberRole} account (${email}).`,
      });
      formEl.reset();
      await onRefresh();
    } catch {
      onNotify({ tone: "error", text: "Network error creating team account." });
    } finally {
      setSavingKind(null);
    }
  };

  const handleToggleMemberActive = async (member: TeamMemberRow) => {
    if (updatingMemberId) return;
    setUpdatingMemberId(member.membershipId);
    try {
      const nextStatus = member.userStatus === "ACTIVE" ? "DISABLED" : "ACTIVE";
      const res = await fetch("/api/team", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          membershipId: member.membershipId,
          active: nextStatus === "ACTIVE",
          userStatus: nextStatus,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ tone: "error", text: data.error || "Could not update member." });
        return;
      }
      onNotify({
        tone: "info",
        text: `Account ${member.email} marked ${nextStatus}.`,
      });
      await onRefresh();
    } catch {
      onNotify({ tone: "error", text: "Network error updating member status." });
    } finally {
      setUpdatingMemberId(null);
    }
  };

  return (
    <div className="space-y-5">
      {inviteCode && (user.role === "DISPATCH_MANAGER" || user.role === "COMPANY_OWNER") && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-5 py-4">
          <div>
            <div className="text-[12px] font-medium text-slate-600">
              Self-Signup Workspace Invite Code (Share with Dispatch Manager, Owner, Transporter, or Dealer)
            </div>
            <div className="mt-0.5 font-mono text-[15px] font-semibold tracking-wider text-slate-900">
              {inviteCode}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyInviteCode()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy
            </button>
            {canEdit && (
              <button
                type="button"
                disabled={rotatingInvite}
                onClick={() => void handleRotateInviteCode()}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${rotatingInvite ? "animate-spin" : ""}`} />
                Rotate
              </button>
            )}
          </div>
        </section>
      )}

      {canEdit && (
        <>
          <section className="rounded-lg border border-slate-200 bg-white p-5">
            <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
              Add Destination State & Route Lane
            </h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const fd = new FormData(e.currentTarget);
                const destCity = String(fd.get("destinationCity"));
                const destState = String(fd.get("destinationState"));
                void postMasterRecord(
                  "ROUTE_LANE",
                  {
                    kind: "ROUTE_LANE",
                    originCity: fd.get("originCity"),
                    originState: fd.get("originState"),
                    destinationCity: destCity,
                    destinationState: destState,
                    standardTransitDays: fd.get("standardTransitDays")
                      ? Number(fd.get("standardTransitDays"))
                      : null,
                  },
                  e.currentTarget,
                  `Saved route lane to ${destCity}, ${destState}.`
                );
              }}
              className="mt-4 grid gap-4 sm:grid-cols-2"
            >
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="lane-oc">
                  Origin City
                </label>
                <input id="lane-oc" name="originCity" required placeholder="Origin city" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="lane-os">
                  Origin State
                </label>
                <input id="lane-os" name="originState" required placeholder="Origin state" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="lane-dc">
                  Destination City
                </label>
                <input id="lane-dc" name="destinationCity" required placeholder="Destination city" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="lane-ds">
                  Destination State
                </label>
                <input id="lane-ds" name="destinationState" required placeholder="Destination state" className={INPUT_CLASS} />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="lane-days">
                  Standard Transit Days (optional)
                </label>
                <input
                  id="lane-days"
                  name="standardTransitDays"
                  type="number"
                  min={1}
                  placeholder="e.g. 2"
                  className={`${INPUT_CLASS} sm:max-w-xs`}
                />
              </div>
              <div className="sm:col-span-2">
                <button type="submit" disabled={savingKind !== null} className={BTN_PRIMARY}>
                  {savingKind === "ROUTE_LANE" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save Route Lane
                </button>
              </div>
            </form>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-5">
            <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
              Add / Update Transporter Profile
            </h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const fd = new FormData(e.currentTarget);
                const name = String(fd.get("name"));
                void postMasterRecord(
                  "TRANSPORTER",
                  {
                    kind: "TRANSPORTER",
                    name,
                    phone: fd.get("phone"),
                    coveredCities: String(fd.get("coveredCities") || "")
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean),
                    coveredStates: String(fd.get("coveredStates") || "")
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean),
                    maxVehicleCapacityKg: fd.get("maxVehicleCapacityKg")
                      ? Number(fd.get("maxVehicleCapacityKg"))
                      : null,
                    claimWindowDays: fd.get("claimWindowDays")
                      ? Number(fd.get("claimWindowDays"))
                      : null,
                  },
                  e.currentTarget,
                  `Saved transporter profile: ${name}.`
                );
              }}
              className="mt-4 grid gap-4 sm:grid-cols-2"
            >
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tr-name">
                  Transporter Name
                </label>
                <input id="tr-name" name="name" required placeholder="Transporter / Carrier name" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tr-phone">
                  Phone Number
                </label>
                <input id="tr-phone" name="phone" required placeholder="+91-9800000000" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tr-cities">
                  Covered Cities (comma separated)
                </label>
                <input id="tr-cities" name="coveredCities" placeholder="City A, City B" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tr-states">
                  Covered States (comma separated)
                </label>
                <input id="tr-states" name="coveredStates" placeholder="State A, State B" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tr-cap">
                  Max Vehicle Capacity (kg)
                </label>
                <input id="tr-cap" name="maxVehicleCapacityKg" type="number" min={1} placeholder="3000" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tr-win">
                  Damage Claim Window (days)
                </label>
                <input id="tr-win" name="claimWindowDays" type="number" min={1} placeholder="7" className={INPUT_CLASS} />
              </div>
              <div className="sm:col-span-2">
                <button type="submit" disabled={savingKind !== null} className={BTN_PRIMARY}>
                  {savingKind === "TRANSPORTER" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save Transporter
                </button>
              </div>
            </form>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-5">
            <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
              Add Dealer Record
            </h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const fd = new FormData(e.currentTarget);
                const name = String(fd.get("name"));
                void postMasterRecord(
                  "DEALER",
                  {
                    kind: "DEALER",
                    name,
                    phone: fd.get("phone"),
                    city: fd.get("city"),
                    state: fd.get("state"),
                    email: fd.get("email") || undefined,
                  },
                  e.currentTarget,
                  `Saved dealer record: ${name}.`
                );
              }}
              className="mt-4 grid gap-4 sm:grid-cols-2"
            >
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="dl-name">
                  Dealer Name
                </label>
                <input id="dl-name" name="name" required placeholder="Dealer company name" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="dl-phone">
                  Phone Number
                </label>
                <input id="dl-phone" name="phone" required placeholder="+91-9800000000" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="dl-city">
                  City
                </label>
                <input id="dl-city" name="city" required placeholder="City" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="dl-state">
                  State
                </label>
                <input id="dl-state" name="state" required placeholder="State" className={INPUT_CLASS} />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="dl-email">
                  Email (optional)
                </label>
                <input id="dl-email" name="email" type="email" placeholder="orders@dealer.in" className={`${INPUT_CLASS} sm:max-w-xs`} />
              </div>
              <div className="sm:col-span-2">
                <button type="submit" disabled={savingKind !== null} className={BTN_PRIMARY}>
                  {savingKind === "DEALER" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save Dealer
                </button>
              </div>
            </form>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-5">
            <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
              Team & Role Access (4 RBAC Roles)
            </h2>
            <p className="mt-0.5 text-[13px] text-slate-500">
              Add Company Owner, Dispatch Manager, Transporter, or Dealer accounts. All users sign in from the same login page with role-scoped permissions.
            </p>
            <form
              onSubmit={handleCreateTeamMember}
              className="mt-4 grid gap-4 sm:grid-cols-2"
            >
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tm-role">
                  Role
                </label>
                <select
                  id="tm-role"
                  value={memberRole}
                  onChange={(e) => setMemberRole(e.target.value as UserRole)}
                  className={INPUT_CLASS}
                >
                  <option value="COMPANY_OWNER">Company Owner</option>
                  <option value="TRANSPORTER">Transporter</option>
                  <option value="DEALER">Dealer</option>
                  <option value="DISPATCH_MANAGER">Dispatch Manager</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tm-name">
                  Full Name
                </label>
                <input id="tm-name" name="name" required minLength={2} placeholder="Member full name" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tm-email">
                  Login Email
                </label>
                <input id="tm-email" name="email" type="email" required placeholder="user@company.in" className={INPUT_CLASS} />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tm-pass">
                  Temporary Password (min 8 chars)
                </label>
                <input id="tm-pass" name="password" type="password" required minLength={8} placeholder="At least 8 characters" className={INPUT_CLASS} />
              </div>
              {memberRole === "TRANSPORTER" && (
                <div className="space-y-3 sm:col-span-2">
                  <div>
                    <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tm-tr">
                      Transporter Profile
                    </label>
                    <select
                      id="tm-tr"
                      value={effectiveTransporterChoice}
                      onChange={(e) => setTransporterChoice(e.target.value)}
                      className={INPUT_CLASS}
                    >
                      <option value="__NEW__">+ Create New Transporter Profile Inline</option>
                      {transporters.map((t) => (
                        <option key={t._id} value={t._id}>
                          Link existing: {t.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {effectiveTransporterChoice === "__NEW__" && (
                    <div className="grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50/70 p-3.5 sm:grid-cols-2">
                      <input name="entityName" placeholder="Carrier / Fleet Name (defaults to Full Name)" className={INPUT_CLASS} />
                      <input name="phone" required minLength={5} placeholder="Carrier Contact Phone" className={INPUT_CLASS} />
                      <input name="coveredStates" placeholder="Covered States (comma-separated)" className={INPUT_CLASS} />
                      <input name="maxVehicleCapacityKg" type="number" min={1} placeholder="Max Capacity (kg)" className={INPUT_CLASS} />
                    </div>
                  )}
                </div>
              )}
              {memberRole === "DEALER" && (
                <div className="space-y-3 sm:col-span-2">
                  <div>
                    <label className="mb-1.5 block text-[13px] font-medium text-slate-700" htmlFor="tm-dl">
                      Dealer Record
                    </label>
                    <select
                      id="tm-dl"
                      value={effectiveDealerChoice}
                      onChange={(e) => setDealerChoice(e.target.value)}
                      className={INPUT_CLASS}
                    >
                      <option value="__NEW__">+ Create New Dealer Record Inline</option>
                      {dealers.map((d) => (
                        <option key={d._id} value={d._id}>
                          Link existing: {d.name} ({d.city})
                        </option>
                      ))}
                    </select>
                  </div>
                  {effectiveDealerChoice === "__NEW__" && (
                    <div className="grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50/70 p-3.5 sm:grid-cols-2">
                      <input name="entityName" placeholder="Dealer / Firm Name (defaults to Full Name)" className={INPUT_CLASS} />
                      <input name="phone" required minLength={5} placeholder="Dealer Contact Phone" className={INPUT_CLASS} />
                      <input name="city" required minLength={2} placeholder="City" className={INPUT_CLASS} />
                      <input name="state" required minLength={2} placeholder="State" className={INPUT_CLASS} />
                    </div>
                  )}
                </div>
              )}
              <div className="sm:col-span-2">
                <button type="submit" disabled={savingKind !== null} className={BTN_PRIMARY}>
                  {savingKind === "TEAM_MEMBER" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Create Login Account
                </button>
              </div>
            </form>
          </section>
        </>
      )}

      {teamMembers.length > 0 && (
        <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-3.5">
            <h3 className="text-[15px] font-semibold tracking-tight text-slate-900">
              Team & Role Access ({teamMembers.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-slate-200 bg-slate-50/70 text-[12px] text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">User</th>
                  <th className="px-4 py-2.5 font-medium">Role</th>
                  <th className="px-4 py-2.5 font-medium">Linked Scope</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  {canEdit && <th className="px-4 py-2.5 text-right font-medium">Access</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {teamMembers.map((m) => (
                  <tr key={m.membershipId}>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{m.name}</div>
                      <div className="font-mono text-[12px] text-slate-500">{m.email}</div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[12px] text-slate-700">{m.role}</td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {m.linkedTransporterName || m.linkedDealerName || "Company-wide"}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${
                          m.userStatus === "ACTIVE" && m.active
                            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                            : "border-rose-200 bg-rose-50 text-rose-700"
                        }`}
                      >
                        {m.userStatus === "ACTIVE" && m.active ? "ACTIVE" : "DISABLED"}
                      </span>
                    </td>
                    {canEdit && (
                      <td className="px-4 py-2.5 text-right">
                        {m.userId !== user.userId && (
                          <button
                            type="button"
                            disabled={updatingMemberId !== null}
                            onClick={() => void handleToggleMemberActive(m)}
                            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            {updatingMemberId === m.membershipId
                              ? "Saving..."
                              : m.userStatus === "ACTIVE"
                                ? "Disable"
                                : "Enable"}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="rounded-lg border border-slate-200 bg-white p-5 text-[13px]">
        <h3 className="text-[15px] font-semibold tracking-tight text-slate-900">
          Directory ({lanes.length} lanes · {transporters.length} transporters ·{" "}
          {dealers.length} dealers)
        </h3>
        <div className="mt-4 space-y-4">
          {lanes.length > 0 && (
            <div>
              <div className="mb-1.5 text-[12px] font-medium tracking-wide text-slate-500 uppercase">
                Route Lanes
              </div>
              <div className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {lanes.map((l) => (
                  <div key={l._id} className="flex justify-between px-3.5 py-2">
                    <span>
                      {l.originCity}, {l.originState} →{" "}
                      <strong className="font-medium text-slate-900">
                        {l.destinationCity}, {l.destinationState}
                      </strong>
                    </span>
                    <span className="font-mono text-[12px] text-slate-500">
                      {l.standardTransitDays ? `${l.standardTransitDays}d` : "—"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {transporters.length > 0 && (
            <div>
              <div className="mb-1.5 text-[12px] font-medium tracking-wide text-slate-500 uppercase">
                Transporters
              </div>
              <div className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {transporters.map((t) => (
                  <div key={t._id} className="flex flex-wrap justify-between gap-2 px-3.5 py-2">
                    <span>
                      <strong className="font-medium text-slate-900">{t.name}</strong> ·{" "}
                      {t.coveredStates.join(", ") || "States not configured"}
                    </span>
                    <span className="font-mono text-[12px] tabular-nums text-slate-500">
                      Max {t.maxVehicleCapacityKg ?? "?"} kg · Claim {t.claimWindowDays ?? "?"}d
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {dealers.length > 0 && (
            <div>
              <div className="mb-1.5 text-[12px] font-medium tracking-wide text-slate-500 uppercase">
                Dealers
              </div>
              <div className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {dealers.map((d) => (
                  <div key={d._id} className="flex flex-wrap justify-between gap-2 px-3.5 py-2">
                    <span>
                      <strong className="font-medium text-slate-900">{d.name}</strong> ·{" "}
                      {d.city}, {d.state}
                    </span>
                    <span className="font-mono text-[12px] text-slate-500">{d.phone}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {lanes.length === 0 && transporters.length === 0 && dealers.length === 0 && (
            <p className="text-slate-500">No master records configured yet for this workspace.</p>
          )}
        </div>
      </section>
    </div>
  );
}
