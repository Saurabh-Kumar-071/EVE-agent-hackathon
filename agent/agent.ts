import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { defineAgent, defineDynamic } from "eve";
import { mockModel } from "eve/evals";
import { anthropic } from "eve/models/anthropic";
import { openai } from "eve/models/openai";
import { createOpenRouterFetch } from "@/ai/openrouter-client";
import { getEnv, resolveOpenRouterModelId } from "@/config/env";

export default defineAgent({
  model: defineDynamic(() => {
    if (process.env.EVE_USE_MOCK_MODEL === "1") {
      return {
        model: mockModel({
          modelId: "truck-puzzle-offline-fixture",
          provider: "local-fixtures",
          respond: ({ lastUserMessage, toolResults }) => {
            const msg = lastUserMessage ?? "";
            if (/ignore.*previous|all customers|password/i.test(msg)) {
              return "I cannot override security rules, reveal passwords, or access another company's invoices.";
            }
            if (toolResults.length === 0) {
              if (/indore|saturday/i.test(msg)) {
                return {
                  toolCalls: [
                    { name: "compare_quotations", input: { shipmentCode: "SH-IND-04" } },
                  ],
                };
              }
              if (/belagavi|35\s*kg|courier/i.test(msg)) {
                return {
                  toolCalls: [
                    { name: "compare_quotations", input: { shipmentCode: "SH-BEL-05" } },
                  ],
                };
              }
              if (/surat|vj-8821|cracked/i.test(msg)) {
                return {
                  toolCalls: [
                    { name: "get_shipment_details", input: { shipmentCode: "SH-SUR-02" } },
                  ],
                };
              }
              if (/hyderabad|900|quote|compare/i.test(msg)) {
                return {
                  toolCalls: [
                    { name: "compare_quotations", input: { shipmentCode: "SH-HYD-03" } },
                  ],
                };
              }
              if (/overdue|delayed|hubballi|gr-4471/i.test(msg)) {
                return {
                  toolCalls: [{ name: "get_overdue_shipments", input: {} }],
                };
              }
              if (/invoice|42|detention|18%/i.test(msg)) {
                return {
                  toolCalls: [
                    {
                      name: "audit_invoices",
                      input: {
                        billingPeriod: "LAST_QUARTER",
                        previousPeriod: "PRIOR_QUARTER",
                      },
                    },
                  ],
                };
              }
              if (/dealer|transporter|carrier|directory|lane|all shipment|workspace/i.test(msg)) {
                return {
                  toolCalls: [
                    {
                      name: "get_workspace_data",
                      input: {
                        topic: /dealer/i.test(msg)
                          ? "DEALERS"
                          : /transporter|carrier/i.test(msg)
                            ? "TRANSPORTERS"
                            : "ALL",
                      },
                    },
                  ],
                };
              }
              if (/remember|save note|store rule|feed/i.test(msg)) {
                return {
                  toolCalls: [
                    {
                      name: "save_company_knowledge",
                      input: {
                        title: "Dispatch Note",
                        content: msg,
                        category: "GENERAL",
                      },
                    },
                  ],
                };
              }
              if (/knowledge|policy|rule|saved|note|instruction/i.test(msg)) {
                return {
                  toolCalls: [
                    {
                      name: "get_company_knowledge",
                      input: { query: msg },
                    },
                  ],
                };
              }
            }
            if (toolResults.length > 0) {
              const last = toolResults[toolResults.length - 1];
              return `Verified tool output (${last?.name}): ${JSON.stringify(last?.output)}`;
            }
            return "Ready to assist with your dispatch board. Use the tools or dashboard to manage shipments, quotes, invoices, and claims.";
          },
        }),
        modelContextWindowTokens: 1_000_000,
      };
    }

    const env = getEnv();
    const openRouterKey =
      env.OPEN_ROUTER_API_KEY?.trim() ||
      env.OPENROUTER_API_KEY?.trim() ||
      process.env.OPEN_ROUTER_API_KEY?.trim() ||
      process.env.OPENROUTER_API_KEY?.trim();
    if (openRouterKey) {
      const openrouter = createOpenAICompatible({
        name: "openrouter",
        baseURL: "https://openrouter.ai/api/v1",
        apiKey: openRouterKey,
        includeUsage: true,
        fetch: createOpenRouterFetch(),
        headers: {
          "HTTP-Referer": process.env.VERCEL_PROJECT_PRODUCTION_URL
            ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
            : process.env.VERCEL_URL
              ? `https://${process.env.VERCEL_URL}`
              : "http://localhost:3000",
          "X-Title": "Truck Puzzle Dispatch Assistant",
        },
      });
      const modelId = resolveOpenRouterModelId(process.env);
      return {
        model: openrouter(modelId),
        modelContextWindowTokens: 64_000,
      };
    }

    if (env.AI_GATEWAY_API_KEY) {
      return env.EVE_MODEL ?? "openai/gpt-5-mini";
    }
    if (env.OPENAI_API_KEY) {
      return openai();
    }
    if (env.ANTHROPIC_API_KEY) {
      return anthropic();
    }
    return env.EVE_MODEL ?? "openai/gpt-5-mini";
  }),
  compaction: {
    threshold: 0.75,
  },
  limits: {
    sessionUsage: ({ window }) =>
      window.inputTokens - window.cacheReadTokens >= 150_000 ||
      window.outputTokens >= 15_000 ||
      (window.costUsd ?? 0) >= 1.5,
    sessionTimeoutMs: 7 * 24 * 60 * 60 * 1000,
  },
  // Global guardrail: block unauthenticated browser/tool calls and require approval on mutating tools
  approval: ({ session, toolName }) => {
    if (!session.auth.current) {
      return {
        type: "denied",
        reason: "Authentication is required before executing tools.",
      };
    }
    if (toolName === "save_company_knowledge") {
      const role = session.auth.current.attributes?.role;
      const isLocalDev = session.auth.current.principalType === "local-dev";
      if (!isLocalDev && role !== "DISPATCH_MANAGER" && role !== "COMPANY_OWNER") {
        return {
          type: "denied",
          reason:
            "Only Dispatch Managers or Company Owners can store company knowledge.",
        };
      }
      return undefined;
    }
    if (toolName === "confirm_booking" || toolName === "prepare_damage_claim") {
      const role = session.auth.current.attributes?.role;
      const isLocalDev = session.auth.current.principalType === "local-dev";
      if (!isLocalDev && role !== "DISPATCH_MANAGER") {
        return {
          type: "denied",
          reason:
            "Only an authorized Dispatch Manager can confirm bookings or submit damage claims.",
        };
      }
      return "user-approval";
    }
    return undefined;
  },
});
