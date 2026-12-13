import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Store custom business information, freight rate rules, transporter notes, dealer instructions, or SOP notes fed by an authorized Dispatch Manager or Company Owner into the backend knowledge base for future Q&A.",
  inputSchema: z.object({
    title: z.string().min(2).max(140).describe("Short descriptive title for this fact or rule."),
    content: z.string().min(3).max(20_000).describe("Full details to save in backend memory."),
    category: z
      .enum([
        "RATE_RULE",
        "TRANSPORTER_NOTE",
        "DEALER_INSTRUCTION",
        "SOP_POLICY",
        "GENERAL",
      ])
      .optional()
      .describe("Knowledge category."),
    tags: z.array(z.string().max(40)).max(12).optional().describe("Optional search keywords."),
    visibility: z
      .enum(["INTERNAL_TEAM", "ALL_ROLES"])
      .optional()
      .describe("INTERNAL_TEAM (Managers/Owners only) or ALL_ROLES (visible to all workspace roles)."),
  }),
  async execute(input, ctx) {
    const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
    const { addKnowledgeEntry } = await import("@/services/knowledge.service");

    const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
    const entry = await addKnowledgeEntry(auth, {
      ...input,
      sourceType: "AGENT_FEED",
    });
    return JSON.parse(JSON.stringify({ saved: true, entry }));
  },
});
