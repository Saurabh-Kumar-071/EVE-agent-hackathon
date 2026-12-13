"use client";

import { useEffect, useState } from "react";
import { Loader2, Truck } from "lucide-react";
import type { UserRole } from "@/db/models";
import type { HealthSummary, SessionUser } from "./types";

interface AuthScreenProps {
  onAuthenticated: (user: SessionUser, companyName?: string) => Promise<void>;
}

type WorkspaceFounderRole = "DISPATCH_MANAGER" | "COMPANY_OWNER";
type SignUpMode = "CREATE_COMPANY" | "JOIN_TEAM";

const INPUT_CLASS =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none";

const JOIN_ROLES: Array<{ key: UserRole; label: string; hint: string }> = [
  { key: "DISPATCH_MANAGER", label: "Dispatch Manager", hint: "Full dispatch operations" },
  { key: "COMPANY_OWNER", label: "Company Owner", hint: "Executive oversight" },
  { key: "TRANSPORTER", label: "Transporter", hint: "Quotes, updates & LRs" },
  { key: "DEALER", label: "Dealer", hint: "Orders & damage reports" },
];

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [authMode, setAuthMode] = useState<"LOGIN" | "REGISTER">("LOGIN");
  const [signUpMode, setSignUpMode] = useState<SignUpMode>("CREATE_COMPANY");
  const [authError, setAuthError] = useState<string | null>(null);
  const [existingEmailConflict, setExistingEmailConflict] = useState<string | null>(
    null
  );
  const [submitting, setSubmitting] = useState(false);
  const [serviceUnavailable, setServiceUnavailable] = useState<string | null>(null);

  // Unified Sign In state
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");

  // Create Company state
  const [regRole, setRegRole] = useState<WorkspaceFounderRole>("DISPATCH_MANAGER");
  const [regCompany, setRegCompany] = useState("");
  const [regCity, setRegCity] = useState("");
  const [regState, setRegState] = useState("");
  const [regName, setRegName] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regPassword, setRegPassword] = useState("");

  // Join Existing Company (all 4 roles) state
  const [joinCode, setJoinCode] = useState("");
  const [joinRole, setJoinRole] = useState<UserRole>("TRANSPORTER");
  const [joinName, setJoinName] = useState("");
  const [joinEmail, setJoinEmail] = useState("");
  const [joinPassword, setJoinPassword] = useState("");
  const [joinEntityName, setJoinEntityName] = useState("");
  const [joinPhone, setJoinPhone] = useState("");
  const [joinCity, setJoinCity] = useState("");
  const [joinState, setJoinState] = useState("");
  const [joinCoveredStates, setJoinCoveredStates] = useState("");
  const [joinMaxCapacity, setJoinMaxCapacity] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/health")
      .then((res) => res.json())
      .then((data: HealthSummary) => {
        if (!active) return;
        if (!data.ok) {
          setServiceUnavailable(
            "Workspace backend is currently unavailable. Please retry in a moment."
          );
        } else {
          setServiceUnavailable(null);
        }
      })
      .catch(() => {
        if (active) {
          setServiceUnavailable(
            "Unable to reach workspace service. Please verify the server is running."
          );
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleLogin = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setAuthError(null);
    setExistingEmailConflict(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: loginEmail.trim(),
          password: loginPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || "Sign in failed.");
        return;
      }
      await onAuthenticated(data.user);
    } catch {
      setAuthError("Unable to reach authentication service. Please retry.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateCompany = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setAuthError(null);
    setExistingEmailConflict(null);
    setSubmitting(true);
    const trimmedCompany = regCompany.trim();
    const trimmedEmail = regEmail.trim();

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyName: trimmedCompany,
          originCity: regCity.trim(),
          originState: regState.trim(),
          managerName: regName.trim(),
          name: regName.trim(),
          role: regRole,
          email: trimmedEmail,
          password: regPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || "Registration failed.");
        if (res.status === 409) {
          setExistingEmailConflict(trimmedEmail);
        }
        return;
      }
      await onAuthenticated(data.user, trimmedCompany);
    } catch {
      setAuthError("Unable to reach registration service. Please retry.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleJoinCompany = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setAuthError(null);
    setExistingEmailConflict(null);
    setSubmitting(true);
    const trimmedEmail = joinEmail.trim();

    try {
      const res = await fetch("/api/auth/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inviteCode: joinCode.trim(),
          role: joinRole,
          name: joinName.trim(),
          email: trimmedEmail,
          password: joinPassword,
          ...(joinEntityName.trim() ? { entityName: joinEntityName.trim() } : {}),
          ...(joinPhone.trim() ? { phone: joinPhone.trim() } : {}),
          ...(joinCity.trim() ? { city: joinCity.trim() } : {}),
          ...(joinState.trim() ? { state: joinState.trim() } : {}),
          ...(joinCoveredStates.trim()
            ? {
                coveredStates: joinCoveredStates
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              }
            : {}),
          ...(joinMaxCapacity.trim()
            ? { maxVehicleCapacityKg: Number(joinMaxCapacity) }
            : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || "Could not join workspace.");
        if (res.status === 409) {
          setExistingEmailConflict(trimmedEmail);
        }
        return;
      }
      await onAuthenticated(data.user, data.company?.name);
    } catch {
      setAuthError("Unable to reach registration service. Please retry.");
    } finally {
      setSubmitting(false);
    }
  };

  const switchToLoginWithEmail = (email: string) => {
    setAuthMode("LOGIN");
    setLoginEmail(email);
    const fallbackPw = signUpMode === "CREATE_COMPANY" ? regPassword : joinPassword;
    if (fallbackPw && !loginPassword) {
      setLoginPassword(fallbackPw);
    }
    setAuthError(null);
    setExistingEmailConflict(null);
  };

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#f6f7f9] px-4 py-12">
      <div className="w-full max-w-[460px]">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-white">
            <Truck className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-slate-900">
              The Truck Puzzle
            </h1>
            <p className="text-[12px] text-slate-500">
              Logistics & Dispatch Operations Platform
            </p>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="grid grid-cols-2 border-b border-slate-200 text-[13px] font-medium">
            <button
              type="button"
              onClick={() => {
                setAuthMode("LOGIN");
                setAuthError(null);
                setExistingEmailConflict(null);
              }}
              className={`border-b-2 py-3 text-center transition-colors ${
                authMode === "LOGIN"
                  ? "border-slate-900 bg-white text-slate-900"
                  : "border-transparent bg-slate-50/70 text-slate-500 hover:text-slate-800"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode("REGISTER");
                setAuthError(null);
                setExistingEmailConflict(null);
              }}
              className={`border-b-2 py-3 text-center transition-colors ${
                authMode === "REGISTER"
                  ? "border-slate-900 bg-white text-slate-900"
                  : "border-transparent bg-slate-50/70 text-slate-500 hover:text-slate-800"
              }`}
            >
              Sign Up
            </button>
          </div>

          <div className="p-6">
            {serviceUnavailable && (
              <div
                role="status"
                className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12px] text-amber-900"
              >
                {serviceUnavailable}
              </div>
            )}

            {authError && (
              <div
                role="alert"
                className="mb-4 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-700"
              >
                <p>{authError}</p>
                {existingEmailConflict && (
                  <button
                    type="button"
                    onClick={() => switchToLoginWithEmail(existingEmailConflict)}
                    className="mt-2 inline-flex items-center rounded border border-rose-300 bg-white px-2.5 py-1 text-[12px] font-medium text-rose-800 hover:bg-rose-100"
                  >
                    Sign in as {existingEmailConflict}
                  </button>
                )}
              </div>
            )}

            {authMode === "LOGIN" ? (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label
                    className="mb-1.5 block text-[13px] font-medium text-slate-700"
                    htmlFor="login-email"
                  >
                    Work Email
                  </label>
                  <input
                    id="login-email"
                    name="email"
                    type="email"
                    required
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    autoComplete="email"
                    placeholder="name@company.com"
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <label
                    className="mb-1.5 block text-[13px] font-medium text-slate-700"
                    htmlFor="login-password"
                  >
                    Password
                  </label>
                  <input
                    id="login-password"
                    name="password"
                    type="password"
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    className={INPUT_CLASS}
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-slate-900 px-4 py-2.5 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  {submitting ? "Signing in..." : "Sign In"}
                </button>
                <p className="pt-1 text-center text-[12px] text-slate-500">
                  Owner, Dispatch Manager, Transporter, and Dealer accounts sign in
                  here — access is routed automatically by your workspace role.
                </p>
              </form>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-1.5 rounded-md bg-slate-100 p-1 text-[12px] font-medium">
                  <button
                    type="button"
                    onClick={() => {
                      setSignUpMode("CREATE_COMPANY");
                      setAuthError(null);
                    }}
                    className={`rounded py-1.5 transition-colors ${
                      signUpMode === "CREATE_COMPANY"
                        ? "bg-white text-slate-900"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    New Company
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSignUpMode("JOIN_TEAM");
                      setAuthError(null);
                    }}
                    className={`rounded py-1.5 transition-colors ${
                      signUpMode === "JOIN_TEAM"
                        ? "bg-white text-slate-900"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Join Workspace (4 Roles)
                  </button>
                </div>

                {signUpMode === "CREATE_COMPANY" ? (
                  <form onSubmit={handleCreateCompany} className="space-y-3.5">
                    <div>
                      <span className="mb-1.5 block text-[12px] font-medium text-slate-700">
                        Your Role
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setRegRole("DISPATCH_MANAGER")}
                          className={`rounded-md border px-3 py-2 text-left text-[12px] transition-colors ${
                            regRole === "DISPATCH_MANAGER"
                              ? "border-slate-900 bg-slate-900 text-white"
                              : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                          }`}
                        >
                          <div className="font-semibold">Dispatch Manager</div>
                          <div
                            className={
                              regRole === "DISPATCH_MANAGER"
                                ? "text-slate-300"
                                : "text-slate-500"
                            }
                          >
                            Operations & team setup
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => setRegRole("COMPANY_OWNER")}
                          className={`rounded-md border px-3 py-2 text-left text-[12px] transition-colors ${
                            regRole === "COMPANY_OWNER"
                              ? "border-slate-900 bg-slate-900 text-white"
                              : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                          }`}
                        >
                          <div className="font-semibold">Company Owner</div>
                          <div
                            className={
                              regRole === "COMPANY_OWNER"
                                ? "text-slate-300"
                                : "text-slate-500"
                            }
                          >
                            Executive & audit view
                          </div>
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="reg-company"
                      >
                        Company Name
                      </label>
                      <input
                        id="reg-company"
                        name="companyName"
                        required
                        minLength={2}
                        value={regCompany}
                        onChange={(e) => setRegCompany(e.target.value)}
                        placeholder="Manufacturing company name"
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label
                          className="mb-1.5 block text-[13px] font-medium text-slate-700"
                          htmlFor="reg-city"
                        >
                          Origin City
                        </label>
                        <input
                          id="reg-city"
                          name="originCity"
                          required
                          minLength={2}
                          value={regCity}
                          onChange={(e) => setRegCity(e.target.value)}
                          placeholder="City"
                          className={INPUT_CLASS}
                        />
                      </div>
                      <div>
                        <label
                          className="mb-1.5 block text-[13px] font-medium text-slate-700"
                          htmlFor="reg-state"
                        >
                          Origin State
                        </label>
                        <input
                          id="reg-state"
                          name="originState"
                          required
                          minLength={2}
                          value={regState}
                          onChange={(e) => setRegState(e.target.value)}
                          placeholder="State"
                          className={INPUT_CLASS}
                        />
                      </div>
                    </div>
                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="reg-manager"
                      >
                        Full Name
                      </label>
                      <input
                        id="reg-manager"
                        name="managerName"
                        required
                        minLength={2}
                        value={regName}
                        onChange={(e) => setRegName(e.target.value)}
                        placeholder="Your full name"
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label
                          className="mb-1.5 block text-[13px] font-medium text-slate-700"
                          htmlFor="reg-email"
                        >
                          Work Email
                        </label>
                        <input
                          id="reg-email"
                          name="email"
                          type="email"
                          required
                          value={regEmail}
                          onChange={(e) => setRegEmail(e.target.value)}
                          placeholder="name@company.com"
                          className={INPUT_CLASS}
                        />
                      </div>
                      <div>
                        <label
                          className="mb-1.5 block text-[13px] font-medium text-slate-700"
                          htmlFor="reg-password"
                        >
                          Password (min 8 chars)
                        </label>
                        <input
                          id="reg-password"
                          name="password"
                          type="password"
                          required
                          minLength={8}
                          value={regPassword}
                          onChange={(e) => setRegPassword(e.target.value)}
                          placeholder="Password"
                          className={INPUT_CLASS}
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-slate-900 px-4 py-2.5 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                      {submitting ? "Creating Workspace..." : "Create Workspace"}
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleJoinCompany} className="space-y-3.5">
                    <div>
                      <span className="mb-1.5 block text-[12px] font-medium text-slate-700">
                        Select Your Role
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        {JOIN_ROLES.map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => setJoinRole(item.key)}
                            className={`rounded-md border px-2.5 py-2 text-left text-[12px] transition-colors ${
                              joinRole === item.key
                                ? "border-slate-900 bg-slate-900 text-white"
                                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                            }`}
                          >
                            <div className="font-semibold">{item.label}</div>
                            <div
                              className={
                                joinRole === item.key
                                  ? "text-slate-300"
                                  : "text-slate-500"
                              }
                            >
                              {item.hint}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="join-code"
                      >
                        Workspace Invite Code
                      </label>
                      <input
                        id="join-code"
                        required
                        minLength={4}
                        value={joinCode}
                        onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                        placeholder="Enter workspace invite code (e.g. TP-XXXXXXXX)"
                        className={`${INPUT_CLASS} font-mono uppercase`}
                      />
                      <p className="mt-1 text-[11px] text-slate-500">
                        Get this code from your Company Owner or Dispatch Manager under Directory & Team.
                      </p>
                    </div>

                    <div>
                      <label
                        className="mb-1.5 block text-[13px] font-medium text-slate-700"
                        htmlFor="join-name"
                      >
                        Full Name
                      </label>
                      <input
                        id="join-name"
                        required
                        minLength={2}
                        value={joinName}
                        onChange={(e) => setJoinName(e.target.value)}
                        placeholder="Your full name"
                        className={INPUT_CLASS}
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label
                          className="mb-1.5 block text-[13px] font-medium text-slate-700"
                          htmlFor="join-email"
                        >
                          Work Email
                        </label>
                        <input
                          id="join-email"
                          type="email"
                          required
                          value={joinEmail}
                          onChange={(e) => setJoinEmail(e.target.value)}
                          placeholder="name@company.com"
                          className={INPUT_CLASS}
                        />
                      </div>
                      <div>
                        <label
                          className="mb-1.5 block text-[13px] font-medium text-slate-700"
                          htmlFor="join-password"
                        >
                          Password (min 8 chars)
                        </label>
                        <input
                          id="join-password"
                          type="password"
                          required
                          minLength={8}
                          value={joinPassword}
                          onChange={(e) => setJoinPassword(e.target.value)}
                          placeholder="Password"
                          className={INPUT_CLASS}
                        />
                      </div>
                    </div>

                    {joinRole === "TRANSPORTER" && (
                      <div className="space-y-3 rounded-md border border-slate-200 bg-slate-50/70 p-3">
                        <div className="text-[12px] font-medium text-slate-700">
                          Transporter Profile Details
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                          <input
                            value={joinEntityName}
                            onChange={(e) => setJoinEntityName(e.target.value)}
                            placeholder="Carrier / Fleet Name"
                            className={INPUT_CLASS}
                          />
                          <input
                            required
                            minLength={5}
                            value={joinPhone}
                            onChange={(e) => setJoinPhone(e.target.value)}
                            placeholder="Contact Phone"
                            className={INPUT_CLASS}
                          />
                          <input
                            value={joinCoveredStates}
                            onChange={(e) => setJoinCoveredStates(e.target.value)}
                            placeholder="States (comma-separated)"
                            className={INPUT_CLASS}
                          />
                          <input
                            type="number"
                            min={1}
                            value={joinMaxCapacity}
                            onChange={(e) => setJoinMaxCapacity(e.target.value)}
                            placeholder="Max Capacity (kg)"
                            className={INPUT_CLASS}
                          />
                        </div>
                      </div>
                    )}

                    {joinRole === "DEALER" && (
                      <div className="space-y-3 rounded-md border border-slate-200 bg-slate-50/70 p-3">
                        <div className="text-[12px] font-medium text-slate-700">
                          Dealer Business Details
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                          <input
                            value={joinEntityName}
                            onChange={(e) => setJoinEntityName(e.target.value)}
                            placeholder="Dealer / Firm Name"
                            className={INPUT_CLASS}
                          />
                          <input
                            required
                            minLength={5}
                            value={joinPhone}
                            onChange={(e) => setJoinPhone(e.target.value)}
                            placeholder="Contact Phone"
                            className={INPUT_CLASS}
                          />
                          <input
                            required
                            minLength={2}
                            value={joinCity}
                            onChange={(e) => setJoinCity(e.target.value)}
                            placeholder="City"
                            className={INPUT_CLASS}
                          />
                          <input
                            required
                            minLength={2}
                            value={joinState}
                            onChange={(e) => setJoinState(e.target.value)}
                            placeholder="State"
                            className={INPUT_CLASS}
                          />
                        </div>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={submitting}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-slate-900 px-4 py-2.5 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                      {submitting
                        ? "Creating Account..."
                        : `Sign Up as ${
                            JOIN_ROLES.find((r) => r.key === joinRole)?.label
                          }`}
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
