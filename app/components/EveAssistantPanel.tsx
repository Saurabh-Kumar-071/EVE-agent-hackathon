"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { useEveAgent } from "eve/react";
import { openInteractions } from "eve/events";
import {
  BookOpen,
  Bot,
  CheckCircle2,
  Loader2,
  Plus,
  Send,
  ShieldAlert,
  Trash2,
  XCircle,
} from "lucide-react";
import type { UserRole } from "@/db/models";
import type { KnowledgeEntryRow } from "./types";

const INPUT_CLASS =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none";

function renderInlineMarkdown(text: string): ReactNode[] {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((token, i) => {
    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      return (
        <strong key={i} className="font-semibold text-slate-900">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
      return (
        <code
          key={i}
          className="rounded bg-slate-200/70 px-1 py-0.5 font-mono text-[12px]"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={i}>{token}</Fragment>;
  });
}

function splitTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function isMarkdownDivider(line: string): boolean {
  const trimmed = line.trim();
  return /^\|?[\s:-]+(\|[\s:-]+)+\|?$/.test(trimmed);
}

/**
 * Lightweight, XSS-safe React markdown renderer supporting headings, bold,
 * inline code, bullet/numbered lists, and GFM tables without raw HTML injection.
 */
function FormattedAssistantText({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isMarkdownDivider(lines[i + 1]!)
    ) {
      const headers = splitTableCells(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes("|")) {
        rows.push(splitTableCells(lines[i]!));
        i += 1;
      }
      blocks.push(
        <div
          key={`tbl-${i}`}
          className="my-2 overflow-x-auto rounded-md border border-slate-200 bg-white"
        >
          <table className="w-full text-left text-[12px]">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                {headers.map((h, idx) => (
                  <th key={idx} className="px-2.5 py-1.5 font-medium">
                    {renderInlineMarkdown(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-2.5 py-1.5 align-top text-slate-700">
                      {renderInlineMarkdown(r[cIdx] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push(
        <h4 key={`hd-${i}`} className="pt-1 text-[13px] font-semibold text-slate-900">
          {renderInlineMarkdown(headingMatch[2]!)}
        </h4>
      );
      i += 1;
      continue;
    }

    if (/^([-*•]|\d+\.)\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^([-*•]|\d+\.)\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^([-*•]|\d+\.)\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="list-disc space-y-1 pl-4 text-slate-700">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ul>
      );
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="my-1.5 border-slate-200" />);
      i += 1;
      continue;
    }

    blocks.push(
      <p key={`p-${i}`} className="text-slate-800">
        {renderInlineMarkdown(trimmed)}
      </p>
    );
    i += 1;
  }

  return <div className="space-y-1.5">{blocks}</div>;
}

const CATEGORY_LABELS: Record<KnowledgeEntryRow["category"], string> = {
  GENERAL: "General Note",
  RATE_RULE: "Freight Rate Rule",
  TRANSPORTER_NOTE: "Transporter Note",
  DEALER_INSTRUCTION: "Dealer Instruction",
  SOP_POLICY: "SOP / Claim Policy",
};

export function EveAssistantPanel({ role }: { role: UserRole }) {
  const [panelTab, setPanelTab] = useState<"CHAT" | "KNOWLEDGE">("CHAT");
  const [draft, setDraft] = useState("");
  const agent = useEveAgent();
  const isResuming = agent.status === "resuming";
  const isBusy = agent.status === "busy";
  const disabled = isResuming || isBusy;
  const pendingRequests = openInteractions(agent.view).filter(
    (item) => item.request.kind !== "sign-in" && item.answer === undefined
  );

  // Backend Knowledge Base state
  const canFeedKnowledge =
    role === "DISPATCH_MANAGER" || role === "COMPANY_OWNER";
  const [knowledgeEntries, setKnowledgeEntries] = useState<KnowledgeEntryRow[]>([]);
  const [loadingKnowledge, setLoadingKnowledge] = useState(false);
  const [savingKnowledge, setSavingKnowledge] = useState(false);
  const [knowledgeNotice, setKnowledgeNotice] = useState<{
    tone: "error" | "success";
    text: string;
  } | null>(null);
  const [kbTitle, setKbTitle] = useState("");
  const [kbCategory, setKbCategory] =
    useState<KnowledgeEntryRow["category"]>("GENERAL");
  const [kbVisibility, setKbVisibility] =
    useState<KnowledgeEntryRow["visibility"]>("INTERNAL_TEAM");
  const [kbTags, setKbTags] = useState("");
  const [kbContent, setKbContent] = useState("");
  const [kbSearch, setKbSearch] = useState("");

  const loadKnowledge = useCallback(async (query?: string) => {
    setLoadingKnowledge(true);
    try {
      const qs = query?.trim()
        ? `?q=${encodeURIComponent(query.trim())}`
        : "";
      const res = await fetch(`/api/knowledge${qs}`);
      if (res.ok) {
        const data = await res.json();
        setKnowledgeEntries(data.entries ?? []);
      }
    } finally {
      setLoadingKnowledge(false);
    }
  }, []);

  useEffect(() => {
    void loadKnowledge();
  }, [loadKnowledge]);

  const submitPrompt = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    setDraft("");
    await agent.send(trimmed);
  };

  const handleSaveKnowledge = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (savingKnowledge) return;
    setKnowledgeNotice(null);
    setSavingKnowledge(true);
    try {
      const parsedTags = kbTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await fetch("/api/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: kbTitle.trim(),
          category: kbCategory,
          visibility: kbVisibility,
          tags: parsedTags,
          content: kbContent.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setKnowledgeNotice({
          tone: "error",
          text: data.error || "Failed to save knowledge entry.",
        });
        return;
      }
      setKbTitle("");
      setKbTags("");
      setKbContent("");
      setKnowledgeNotice({
        tone: "success",
        text: "Saved to assistant backend knowledge base.",
      });
      await loadKnowledge(kbSearch);
    } catch {
      setKnowledgeNotice({
        tone: "error",
        text: "Network error saving knowledge entry.",
      });
    } finally {
      setSavingKnowledge(false);
    }
  };

  const handleDeleteKnowledge = async (id: string) => {
    const res = await fetch(`/api/knowledge?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      await loadKnowledge(kbSearch);
    }
  };

  return (
    <section className="flex h-[680px] flex-col rounded-lg border border-slate-200 bg-white lg:sticky lg:top-20 lg:h-[calc(100vh-6.5rem)]">
      <header className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-700">
            <Bot className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-[14px] font-semibold tracking-tight text-slate-900">
              Operations Assistant
            </h2>
            <p className="text-[11px] text-slate-500">
              Scoped to {role.replace("_", " ")}
            </p>
          </div>
        </div>
        {panelTab === "CHAT" && (
          <button
            type="button"
            onClick={() => agent.newSession()}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 hover:bg-slate-50"
          >
            New Chat
          </button>
        )}
      </header>

      <div className="flex border-b border-slate-200 bg-slate-50/70 px-4 text-[12px] font-medium">
        <button
          type="button"
          onClick={() => setPanelTab("CHAT")}
          className={`flex items-center gap-1.5 border-b-2 px-3 py-2 transition-colors ${
            panelTab === "CHAT"
              ? "border-slate-900 text-slate-900"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          <Bot className="h-3.5 w-3.5" />
          Ask Assistant
        </button>
        <button
          type="button"
          onClick={() => {
            setPanelTab("KNOWLEDGE");
            void loadKnowledge(kbSearch);
          }}
          className={`flex items-center gap-1.5 border-b-2 px-3 py-2 transition-colors ${
            panelTab === "KNOWLEDGE"
              ? "border-slate-900 text-slate-900"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          <BookOpen className="h-3.5 w-3.5" />
          Feed Knowledge ({knowledgeEntries.length})
        </button>
      </div>

      {panelTab === "KNOWLEDGE" ? (
        <div className="flex-1 space-y-4 overflow-y-auto p-4 text-[13px]">
          {canFeedKnowledge && (
            <form
              onSubmit={handleSaveKnowledge}
              className="space-y-3 rounded-md border border-slate-200 bg-slate-50/50 p-3.5"
            >
              <div>
                <h3 className="text-[13px] font-semibold text-slate-900">
                  Feed Information to Assistant
                </h3>
                <p className="text-[12px] text-slate-500">
                  Save custom rules, rates, transporter instructions, or operational notes in the backend so the assistant answers questions using your data.
                </p>
              </div>

              {knowledgeNotice && (
                <div
                  className={`rounded border px-3 py-2 text-[12px] ${
                    knowledgeNotice.tone === "error"
                      ? "border-rose-200 bg-rose-50 text-rose-700"
                      : "border-emerald-200 bg-emerald-50 text-emerald-800"
                  }`}
                >
                  {knowledgeNotice.text}
                </div>
              )}

              <input
                required
                minLength={2}
                maxLength={140}
                value={kbTitle}
                onChange={(e) => setKbTitle(e.target.value)}
                placeholder="Title (e.g. North Zone Rate Rule or Carrier SLA)"
                className={INPUT_CLASS}
              />

              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label="Knowledge Category"
                  value={kbCategory}
                  onChange={(e) =>
                    setKbCategory(e.target.value as KnowledgeEntryRow["category"])
                  }
                  className={INPUT_CLASS}
                >
                  {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Knowledge Visibility"
                  value={kbVisibility}
                  onChange={(e) =>
                    setKbVisibility(
                      e.target.value as KnowledgeEntryRow["visibility"]
                    )
                  }
                  className={INPUT_CLASS}
                >
                  <option value="INTERNAL_TEAM">Managers & Owners only</option>
                  <option value="ALL_ROLES">Visible to All Roles</option>
                </select>
              </div>

              <input
                value={kbTags}
                onChange={(e) => setKbTags(e.target.value)}
                placeholder="Tags (optional, comma-separated)"
                className={INPUT_CLASS}
              />

              <textarea
                required
                minLength={3}
                rows={4}
                value={kbContent}
                onChange={(e) => setKbContent(e.target.value)}
                placeholder="Write the exact rules, facts, pricing agreements, contacts, or instructions you want the assistant to remember..."
                className={INPUT_CLASS}
              />

              <button
                type="submit"
                disabled={savingKnowledge}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-[12px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingKnowledge ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                {savingKnowledge ? "Saving..." : "Save to Knowledge Base"}
              </button>
            </form>
          )}

          <div className="space-y-2.5">
            <div className="flex gap-2">
              <input
                value={kbSearch}
                onChange={(e) => setKbSearch(e.target.value)}
                placeholder="Filter saved entries..."
                className={INPUT_CLASS}
              />
              <button
                type="button"
                onClick={() => void loadKnowledge(kbSearch)}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50"
              >
                Search
              </button>
            </div>

            {loadingKnowledge ? (
              <div className="flex items-center gap-2 py-4 text-[12px] text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Loading stored entries...
              </div>
            ) : knowledgeEntries.length === 0 ? (
              <p className="rounded-md border border-dashed border-slate-200 p-4 text-[12px] text-slate-500">
                {canFeedKnowledge
                  ? "No custom entries stored yet. Add notes above so the assistant can reference them when answering questions."
                  : "No shared company notes available for your role."}
              </p>
            ) : (
              <ul className="space-y-2">
                {knowledgeEntries.map((item) => (
                  <li
                    key={item._id}
                    className="rounded-md border border-slate-200 bg-white p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h4 className="text-[13px] font-semibold text-slate-900">
                          {item.title}
                        </h4>
                        <div className="mt-0.5 flex flex-wrap gap-1.5 text-[11px] text-slate-500">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">
                            {CATEGORY_LABELS[item.category]}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5">
                            {item.visibility === "ALL_ROLES"
                              ? "All roles"
                              : "Managers & Owners"}
                          </span>
                        </div>
                      </div>
                      {canFeedKnowledge && (
                        <button
                          type="button"
                          aria-label={`Delete ${item.title}`}
                          onClick={() => void handleDeleteKnowledge(item._id)}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-[12px] leading-relaxed text-slate-700">
                      {item.content}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="flex-1 space-y-3 overflow-y-auto p-4 text-[13px]">
            {agent.messages.length === 0 && (
              <div className="rounded-md border border-dashed border-slate-200 bg-slate-50/70 p-4 text-[13px] leading-relaxed text-slate-600">
                Ask any question about your shipments, quotes, invoices, claims,
                or custom information saved under{" "}
                <button
                  type="button"
                  onClick={() => setPanelTab("KNOWLEDGE")}
                  className="font-medium text-slate-900 underline underline-offset-2"
                >
                  Feed Knowledge
                </button>
                .
              </div>
            )}

            {agent.messages.map((message) => (
              <article
                key={message.id}
                className={`rounded-md px-3.5 py-2.5 text-[13px] leading-relaxed ${
                  message.role === "user"
                    ? "ml-6 bg-slate-900 text-white"
                    : "mr-2 border border-slate-200 bg-slate-50/80 text-slate-800"
                }`}
              >
                <div className="mb-1 text-[10px] font-semibold tracking-wider uppercase opacity-65">
                  {message.role}
                </div>
                <div className="space-y-1.5">
                  {message.parts.map((part, idx) => {
                    if (part.type === "text") {
                      return message.role === "user" ? (
                        <p key={part.id ?? idx} className="whitespace-pre-wrap">
                          {part.text}
                        </p>
                      ) : (
                        <FormattedAssistantText
                          key={part.id ?? idx}
                          content={part.text}
                        />
                      );
                    }
                    if (part.type === "tool") {
                      return (
                        <div
                          key={part.callId}
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-700"
                        >
                          <span className="font-semibold text-slate-900">
                            {part.name}
                          </span>{" "}
                          <span className="text-slate-500">({part.state})</span>
                        </div>
                      );
                    }
                    return null;
                  })}
                </div>
              </article>
            ))}

            {pendingRequests.map(({ interactionId, request }) => (
              <div
                key={interactionId}
                className="rounded-md border border-amber-300 bg-amber-50 p-3.5 text-[13px] text-amber-950"
              >
                <div className="mb-1 flex items-center gap-1.5 font-semibold">
                  <ShieldAlert className="h-4 w-4 text-amber-700" />
                  <span>
                    {request.kind === "approval"
                      ? "Manager Approval Required"
                      : "Agent Confirmation"}
                  </span>
                </div>
                <p className="mb-3 whitespace-pre-wrap">{request.prompt}</p>
                <div className="flex flex-wrap gap-2">
                  {request.options?.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={isResuming}
                      onClick={() =>
                        void agent.respond([{ interactionId, optionId: opt.id }])
                      }
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-medium ${
                        opt.style === "danger"
                          ? "bg-rose-700 text-white hover:bg-rose-800"
                          : "bg-emerald-700 text-white hover:bg-emerald-800"
                      }`}
                    >
                      {opt.style === "danger" ? (
                        <XCircle className="h-3.5 w-3.5" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}

            {agent.error && (
              <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-700">
                <div>Assistant notice: {agent.error.message}</div>
                {/credits|429|rate limit|econnreset|fetch failed/i.test(
                  agent.error.message
                ) && (
                  <div className="mt-1 text-[12px] text-rose-600">
                    The AI provider is temporarily rate-limited or unreachable.
                    Your stored knowledge base entries remain searchable under
                    the Feed Knowledge tab.
                  </div>
                )}
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitPrompt(draft);
            }}
            className="flex items-center gap-2 border-t border-slate-200 p-3.5"
          >
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={isResuming}
              aria-label="Message Operations Assistant"
              placeholder="Ask a question about operations or saved knowledge..."
              className="flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none"
            />
            <button
              type="submit"
              disabled={disabled || !draft.trim()}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {isBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Send
            </button>
          </form>
        </>
      )}
    </section>
  );
}
