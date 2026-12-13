import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateRequestHeaders } from "@/auth/session";
import {
  addKnowledgeEntry,
  deleteKnowledgeEntry,
  listKnowledgeEntries,
  searchKnowledgeEntriesForAgent,
} from "@/services/knowledge.service";
import { handleApiError, parseJsonBody } from "@/lib/http";
import { ValidationError } from "@/lib/errors";

const createKnowledgeSchema = z.object({
  title: z.string().min(2).max(140),
  category: z
    .enum([
      "RATE_RULE",
      "TRANSPORTER_NOTE",
      "DEALER_INSTRUCTION",
      "SOP_POLICY",
      "GENERAL",
    ])
    .optional(),
  content: z.string().min(3).max(20_000),
  tags: z.array(z.string().max(40)).max(12).optional(),
  visibility: z.enum(["INTERNAL_TEAM", "ALL_ROLES"]).optional(),
});

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const { searchParams } = new URL(request.url);
    const q = searchParams.get("q")?.trim();
    if (q) {
      const searchResult = await searchKnowledgeEntriesForAgent(auth, q, 20);
      const entries = await listKnowledgeEntries(auth);
      const hasSearchTokens = q
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .some((t) => t.length >= 2);
      const matchedIds = new Set(
        searchResult.matches
          .filter((m) => !hasSearchTokens || m.relevanceScore > 0)
          .map((m) => m.id)
      );
      return NextResponse.json({
        ok: true,
        entries: entries.filter((e) => matchedIds.has(e._id)),
        totalAvailable: searchResult.totalAvailable,
      });
    }

    const entries = await listKnowledgeEntries(auth);
    return NextResponse.json({
      ok: true,
      entries,
      totalAvailable: entries.length,
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const body = await parseJsonBody(request, createKnowledgeSchema);
    const entry = await addKnowledgeEntry(auth, {
      ...body,
      sourceType: "MANUAL_FEED",
    });
    return NextResponse.json({ ok: true, entry }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await authenticateRequestHeaders(request.headers);
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id")?.trim();
    if (!id) {
      throw new ValidationError("Missing knowledge entry id query parameter.");
    }
    const result = await deleteKnowledgeEntry(auth, id);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return handleApiError(err);
  }
}
