import mongoose from "mongoose";
import { requireRole } from "@/auth/rbac";
import type { AuthContext } from "@/auth/types";
import { connectToDatabase } from "@/db/connection";
import {
  KnowledgeEntryModel,
  type KnowledgeCategory,
  type KnowledgeVisibility,
} from "@/db/models";
import { recordAuditLog } from "@/db/optimistic";
import { sanitizeUntrustedContent } from "@/engines/security.engine";
import { AuthorizationError } from "@/auth/types";
import { ResourceNotFoundError, toObjectId, ValidationError } from "@/lib/errors";

export interface KnowledgeEntryDto {
  _id: string;
  title: string;
  category: KnowledgeCategory;
  content: string;
  tags: string[];
  visibility: KnowledgeVisibility;
  sourceType: "MANUAL_FEED" | "AGENT_FEED";
  createdByRole: string;
  createdAt: string;
  updatedAt: string;
}

function serializeKnowledgeEntry(doc: {
  _id: unknown;
  title: string;
  category: KnowledgeCategory;
  content: string;
  tags?: string[];
  visibility: KnowledgeVisibility;
  sourceType: "MANUAL_FEED" | "AGENT_FEED";
  createdByRole: string;
  createdAt?: Date;
  updatedAt?: Date;
}): KnowledgeEntryDto {
  return {
    _id: String(doc._id),
    title: doc.title,
    category: doc.category,
    content: doc.content,
    tags: Array.isArray(doc.tags) ? doc.tags : [],
    visibility: doc.visibility,
    sourceType: doc.sourceType,
    createdByRole: doc.createdByRole,
    createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : new Date().toISOString(),
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : new Date().toISOString(),
  };
}

function buildVisibilityFilter(auth: AuthContext): Record<string, unknown> {
  if (auth.role === "DISPATCH_MANAGER" || auth.role === "COMPANY_OWNER") {
    return {};
  }
  return { visibility: "ALL_ROLES" };
}

export async function addKnowledgeEntry(
  auth: AuthContext,
  input: {
    title: string;
    category?: KnowledgeCategory;
    content: string;
    tags?: string[];
    visibility?: KnowledgeVisibility;
    sourceType?: "MANUAL_FEED" | "AGENT_FEED";
  }
): Promise<KnowledgeEntryDto> {
  requireRole(auth, ["DISPATCH_MANAGER", "COMPANY_OWNER"]);
  const title = input.title.trim();
  const content = input.content.trim();
  if (title.length < 2 || title.length > 140) {
    throw new ValidationError("Title must be between 2 and 140 characters.");
  }
  if (content.length < 3 || content.length > 20_000) {
    throw new ValidationError("Knowledge details must be between 3 and 20,000 characters.");
  }

  await connectToDatabase();

  const normalizedTags = Array.from(
    new Set(
      (input.tags ?? [])
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0 && t.length <= 40)
    )
  ).slice(0, 12);

  const sanitized = sanitizeUntrustedContent("CHAT_ATTACHMENT", `${title}\n${content}`, 20_000);
  const injectionSignals = sanitized.injectionSignalsDetected;
  const entry = await KnowledgeEntryModel.create({
    companyId: new mongoose.Types.ObjectId(auth.companyId),
    title,
    category: input.category ?? "GENERAL",
    content,
    tags: normalizedTags,
    visibility: input.visibility ?? "INTERNAL_TEAM",
    sourceType: input.sourceType ?? "MANUAL_FEED",
    promptInjectionSignals: injectionSignals,
    createdByUserId: new mongoose.Types.ObjectId(auth.userId),
    createdByRole: auth.role,
    active: true,
  });

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "KNOWLEDGE_ENTRY_CREATED",
    resourceType: "KnowledgeEntry",
    resourceId: String(entry._id),
    metadata: {
      category: entry.category,
      visibility: entry.visibility,
      sourceType: entry.sourceType,
      injectionSignalsCount: injectionSignals.length,
    },
  });

  return serializeKnowledgeEntry(entry);
}

export async function listKnowledgeEntries(
  auth: AuthContext,
  options?: { category?: KnowledgeCategory; limit?: number }
): Promise<KnowledgeEntryDto[]> {
  await connectToDatabase();
  const filter: Record<string, unknown> = {
    companyId: new mongoose.Types.ObjectId(auth.companyId),
    active: true,
    ...buildVisibilityFilter(auth),
  };
  if (options?.category) {
    filter.category = options.category;
  }
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
  const docs = await KnowledgeEntryModel.find(filter)
    .sort({ updatedAt: -1 })
    .limit(limit)
    .lean();

  return docs.map(serializeKnowledgeEntry);
}

export async function searchKnowledgeEntriesForAgent(
  auth: AuthContext,
  query?: string,
  limit = 8
): Promise<{
  totalAvailable: number;
  matches: Array<{
    id: string;
    title: string;
    category: KnowledgeCategory;
    tags: string[];
    relevanceScore: number;
    contentBoundary: string;
    updatedAt: string;
  }>;
}> {
  await connectToDatabase();
  const baseFilter: Record<string, unknown> = {
    companyId: new mongoose.Types.ObjectId(auth.companyId),
    active: true,
    ...buildVisibilityFilter(auth),
  };

  const docs = await KnowledgeEntryModel.find(baseFilter)
    .sort({ updatedAt: -1 })
    .limit(100)
    .lean();

  const tokens = (query ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);

  const scored = docs.map((doc) => {
    const titleLower = doc.title.toLowerCase();
    const contentLower = doc.content.toLowerCase();
    const tagsLower = (doc.tags ?? []).join(" ").toLowerCase();
    const catLower = doc.category.toLowerCase();

    let score = 0;
    for (const token of tokens) {
      if (titleLower.includes(token)) score += 3;
      if (tagsLower.includes(token)) score += 2;
      if (catLower.includes(token)) score += 1.5;
      if (contentLower.includes(token)) score += 1;
    }
    return { doc, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (
      new Date(b.doc.updatedAt ?? 0).getTime() -
      new Date(a.doc.updatedAt ?? 0).getTime()
    );
  });

  const maxItems = Math.min(Math.max(limit, 1), 15);
  const chosen =
    tokens.length > 0 && scored.some((item) => item.score > 0)
      ? scored.filter((item) => item.score > 0).slice(0, maxItems)
      : scored.slice(0, maxItems);

  return {
    totalAvailable: docs.length,
    matches: chosen.map(({ doc, score }) => ({
      id: String(doc._id),
      title: doc.title,
      category: doc.category,
      tags: doc.tags ?? [],
      relevanceScore: score,
      contentBoundary: sanitizeUntrustedContent(
        "CHAT_ATTACHMENT",
        doc.content,
        20_000
      ).wrappedText,
      updatedAt: doc.updatedAt
        ? new Date(doc.updatedAt).toISOString()
        : new Date().toISOString(),
    })),
  };
}

export async function deleteKnowledgeEntry(
  auth: AuthContext,
  entryId: string
): Promise<{ deleted: true; entryId: string }> {
  requireRole(auth, ["DISPATCH_MANAGER", "COMPANY_OWNER"]);
  await connectToDatabase();
  const objId = toObjectId(entryId, "entryId");
  const entry = await KnowledgeEntryModel.findOne({
    _id: objId,
    companyId: new mongoose.Types.ObjectId(auth.companyId),
    active: true,
  });
  if (!entry) {
    throw new ResourceNotFoundError("Knowledge entry not found in your company.");
  }
  if (
    auth.role === "COMPANY_OWNER" &&
    String(entry.createdByUserId) !== auth.userId
  ) {
    throw new AuthorizationError(
      "Company Owners can only remove knowledge notes they created."
    );
  }

  entry.active = false;
  await entry.save();

  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    actorRole: auth.role,
    action: "KNOWLEDGE_ENTRY_DELETED",
    resourceType: "KnowledgeEntry",
    resourceId: String(entry._id),
    metadata: { title: entry.title },
  });

  return { deleted: true, entryId: String(entry._id) };
}
