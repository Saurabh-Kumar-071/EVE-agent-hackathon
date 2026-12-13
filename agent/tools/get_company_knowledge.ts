import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Search custom notes, SOP rules, rate agreements, and preferences manually saved in the Feed Knowledge base. (Use get_workspace_data for structured dealers, transporters, route lanes, shipments, claims, and team accounts.)",
  inputSchema: z.object({
    query: z
      .string()
      .optional()
      .describe(
        "Optional search keywords or question topic. Omit to retrieve the most recent saved company knowledge entries."
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(15)
      .optional()
      .describe("Maximum number of saved entries to return (default 8)."),
  }),
  async execute(input, ctx) {
    const { resolveAuthFromEveContext } = await import("@/auth/eve-context");
    const { searchKnowledgeEntriesForAgent } = await import(
      "@/services/knowledge.service"
    );

    const auth = await resolveAuthFromEveContext(ctx.session.auth.current);
    const result = await searchKnowledgeEntriesForAgent(
      auth,
      input.query,
      input.limit ?? 8
    );
    return JSON.parse(JSON.stringify(result));
  },
});
