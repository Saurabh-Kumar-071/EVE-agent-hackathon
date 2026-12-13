import { redactSecrets } from "@/config/env";

export const MAX_AI_PROMPT_CHARS = 8_000;
export const MAX_HISTORY_MESSAGES = 40;
export const DEFAULT_OPENROUTER_TIMEOUT_MS = 30_000;

export type OpenRouterFailureCategory =
  | "INVALID_API_KEY"
  | "RATE_LIMITED"
  | "MODEL_UNAVAILABLE"
  | "PROVIDER_UNAVAILABLE"
  | "TIMEOUT"
  | "MALFORMED_RESPONSE"
  | "STREAM_INTERRUPTED"
  | "UNKNOWN";

export interface ClassifiedOpenRouterFailure {
  category: OpenRouterFailureCategory;
  statusCode?: number;
  retryable: boolean;
  retryAfterSeconds?: number;
  safeMessage: string;
}

export interface ValidatedPromptSummary {
  text: string;
  fileCount: number;
}

export interface SanitizedHistoryEntry {
  role: "user" | "assistant";
  text: string;
}

/**
 * Extracts text from either a plain string or an array of MessagePart objects.
 */
export function extractTextAndFilesFromMessage(message: unknown): {
  text: string;
  fileCount: number;
  hasUnsupportedPart: boolean;
} {
  if (typeof message === "string") {
    return { text: message, fileCount: 0, hasUnsupportedPart: false };
  }
  if (!Array.isArray(message)) {
    return { text: "", fileCount: 0, hasUnsupportedPart: true };
  }

  const textChunks: string[] = [];
  let fileCount = 0;
  let hasUnsupportedPart = false;

  for (const part of message) {
    if (!part || typeof part !== "object") {
      hasUnsupportedPart = true;
      continue;
    }
    const candidate = part as { type?: unknown; text?: unknown; mediaType?: unknown };
    if (candidate.type === "text" && typeof candidate.text === "string") {
      textChunks.push(candidate.text);
    } else if (
      candidate.type === "file" &&
      typeof candidate.mediaType === "string" &&
      candidate.mediaType.trim().length > 0
    ) {
      fileCount += 1;
    } else {
      hasUnsupportedPart = true;
    }
  }

  return {
    text: textChunks.join("\n"),
    fileCount,
    hasUnsupportedPart,
  };
}

/**
 * Validates inbound AI assistant user prompts against empty/null-byte/oversized/unsupported inputs.
 */
export function validateAiPrompt(
  message: unknown,
  maxChars: number = MAX_AI_PROMPT_CHARS
):
  | { ok: true; value: ValidatedPromptSummary }
  | { ok: false; code: string; error: string } {
  const { text, fileCount, hasUnsupportedPart } =
    extractTextAndFilesFromMessage(message);

  if (hasUnsupportedPart) {
    return {
      ok: false,
      code: "unsupported_input",
      error: "Message contains unsupported or malformed content parts.",
    };
  }

  if (text.includes("\u0000")) {
    return {
      ok: false,
      code: "invalid_characters",
      error: "Message contains invalid binary control bytes.",
    };
  }

  const trimmed = text.trim();
  if (trimmed.length === 0 && fileCount === 0) {
    return {
      ok: false,
      code: "empty_message",
      error: "Message cannot be empty.",
    };
  }

  if (text.length > maxChars) {
    return {
      ok: false,
      code: "message_too_long",
      error: `Message exceeds the ${maxChars.toLocaleString("en-US")}-character safety limit.`,
    };
  }

  return {
    ok: true,
    value: {
      text: trimmed,
      fileCount,
    },
  };
}

/**
 * Defensive sanitizer for stored or rehydrated conversation history so missing or corrupted
 * records cannot crash model context construction or overflow limits.
 */
export function sanitizeConversationHistory(
  rawHistory: unknown,
  options: { maxMessages?: number; maxTotalChars?: number } = {}
): { entries: SanitizedHistoryEntry[]; droppedCount: number; truncated: boolean } {
  if (!Array.isArray(rawHistory)) {
    return { entries: [], droppedCount: rawHistory ? 1 : 0, truncated: false };
  }

  const maxMessages = options.maxMessages ?? MAX_HISTORY_MESSAGES;
  const maxTotalChars = options.maxTotalChars ?? 24_000;

  const clean: SanitizedHistoryEntry[] = [];
  let droppedCount = 0;

  for (const item of rawHistory) {
    if (!item || typeof item !== "object") {
      droppedCount += 1;
      continue;
    }
    const entry = item as { role?: unknown; text?: unknown; content?: unknown };
    if (entry.role !== "user" && entry.role !== "assistant") {
      droppedCount += 1;
      continue;
    }
    const rawText =
      typeof entry.text === "string"
        ? entry.text
        : typeof entry.content === "string"
          ? entry.content
          : "";
    const normalized = rawText.replace(/\u0000/g, "").trim();
    if (!normalized) {
      droppedCount += 1;
      continue;
    }
    clean.push({
      role: entry.role,
      text:
        normalized.length > MAX_AI_PROMPT_CHARS
          ? normalized.slice(0, MAX_AI_PROMPT_CHARS)
          : normalized,
    });
  }

  const sliced = clean.slice(-maxMessages);
  let truncated = clean.length > sliced.length;

  const bounded: SanitizedHistoryEntry[] = [];
  let runningChars = 0;
  for (let i = sliced.length - 1; i >= 0; i--) {
    const item = sliced[i]!;
    if (runningChars + item.text.length > maxTotalChars && bounded.length > 0) {
      truncated = true;
      break;
    }
    bounded.unshift(item);
    runningChars += item.text.length;
  }

  return {
    entries: bounded,
    droppedCount,
    truncated,
  };
}

export function classifyOpenRouterFailure(params: {
  status?: number;
  bodyText?: string;
  retryAfterHeader?: string | null;
  error?: unknown;
}): ClassifiedOpenRouterFailure {
  const status = params.status;
  const rawErrMsg =
    params.error instanceof Error
      ? params.error.message
      : typeof params.error === "string"
        ? params.error
        : "";
  const combined = redactSecrets(
    `${params.bodyText ?? ""} ${rawErrMsg}`.trim()
  ).slice(0, 600);
  const lower = combined.toLowerCase();

  if (
    params.error instanceof Error &&
    (params.error.name === "TimeoutError" ||
      params.error.name === "AbortError" ||
      /timed out|timeout|aborted/i.test(rawErrMsg))
  ) {
    return {
      category: "TIMEOUT",
      statusCode: status ?? 504,
      retryable: true,
      safeMessage: "OpenRouter request timed out before returning a response.",
    };
  }

  if (status === 401 || status === 403 || /invalid api key|unauthorized|user not found/i.test(lower)) {
    return {
      category: "INVALID_API_KEY",
      statusCode: status ?? 401,
      retryable: false,
      safeMessage:
        "OpenRouter authentication failed. Verify OPEN_ROUTER_API_KEY in .env.local.",
    };
  }

  if (status === 402 || /insufficient credits|never purchased credits/i.test(lower)) {
    return {
      category: "MODEL_UNAVAILABLE",
      statusCode: 402,
      retryable: false,
      safeMessage:
        "OpenRouter reported insufficient credits for the requested model. Use openrouter/free or another free tier model.",
    };
  }

  if (status === 429 || /rate limit|too many requests/i.test(lower)) {
    const parsedRetry = Number(params.retryAfterHeader ?? "");
    return {
      category: "RATE_LIMITED",
      statusCode: 429,
      retryable: true,
      retryAfterSeconds: Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : 2,
      safeMessage: "OpenRouter rate limit reached. Please retry shortly.",
    };
  }

  if (status === 404 || /no endpoints found|model.*not found|not a valid model id/i.test(lower)) {
    return {
      category: "MODEL_UNAVAILABLE",
      statusCode: status ?? 404,
      retryable: false,
      safeMessage:
        "Configured OpenRouter model is unavailable. Verify OPEN_ROUTER_MODEL (e.g. openrouter/free).",
    };
  }

  if (
    /premature close|stream.*interrupt|unexpected end of json|incomplete chunk/i.test(lower)
  ) {
    return {
      category: "STREAM_INTERRUPTED",
      statusCode: status ?? 502,
      retryable: true,
      safeMessage: "OpenRouter response stream was interrupted unexpectedly.",
    };
  }

  if (/malformed|not valid json|non-json|missing response content/i.test(lower)) {
    return {
      category: "MALFORMED_RESPONSE",
      statusCode: status ?? 502,
      retryable: false,
      safeMessage: "OpenRouter returned an invalid or empty response payload.",
    };
  }

  if (
    (status !== undefined && status >= 500) ||
    /econnreset|enotfound|etimedout|fetch failed|network|service unavailable/i.test(lower)
  ) {
    return {
      category: "PROVIDER_UNAVAILABLE",
      statusCode: status ?? 503,
      retryable: true,
      safeMessage: "OpenRouter service is temporarily unavailable.",
    };
  }

  return {
    category: "UNKNOWN",
    statusCode: status,
    retryable: false,
    safeMessage: combined || "AI provider request failed unexpectedly.",
  };
}

/**
 * Validates non-streaming OpenRouter JSON completion payloads so malformed JSON
 * or missing assistant content never crashes downstream consumers ungracefully.
 */
export function parseOpenRouterJsonPayload(rawText: string):
  | { ok: true; content: string; hasToolCalls: boolean; raw: Record<string, unknown> }
  | { ok: false; failure: ClassifiedOpenRouterFailure } {
  if (!rawText || rawText.trim().length === 0) {
    return {
      ok: false,
      failure: classifyOpenRouterFailure({
        status: 502,
        bodyText: "Missing response content",
      }),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      failure: classifyOpenRouterFailure({
        status: 502,
        bodyText: "OpenRouter returned non-JSON malformed payload",
      }),
    };
  }

  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      failure: classifyOpenRouterFailure({
        status: 502,
        bodyText: "OpenRouter returned non-object JSON payload",
      }),
    };
  }

  const record = parsed as Record<string, unknown>;
  if ("error" in record && record.error) {
    const errObj =
      typeof record.error === "object" && record.error !== null
        ? (record.error as { message?: unknown; code?: unknown })
        : {};
    const status =
      typeof errObj.code === "number" ? errObj.code : 502;
    return {
      ok: false,
      failure: classifyOpenRouterFailure({
        status,
        bodyText:
          typeof errObj.message === "string"
            ? errObj.message
            : JSON.stringify(record.error),
      }),
    };
  }

  const choices = record.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return {
      ok: false,
      failure: classifyOpenRouterFailure({
        status: 502,
        bodyText: "Missing response content: empty choices array",
      }),
    };
  }

  const first = choices[0] as {
    message?: { content?: unknown; tool_calls?: unknown };
  };
  const msg = first?.message;
  const content =
    typeof msg?.content === "string" ? msg.content : "";
  const hasToolCalls =
    Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0;

  if (!content.trim() && !hasToolCalls) {
    return {
      ok: false,
      failure: classifyOpenRouterFailure({
        status: 502,
        bodyText: "Missing response content in first choice",
      }),
    };
  }

  return {
    ok: true,
    content,
    hasToolCalls,
    raw: record,
  };
}

function createNormalizedJsonErrorResponse(
  failure: ClassifiedOpenRouterFailure,
  statusFallback = 502
): Response {
  const status = failure.statusCode ?? statusFallback;
  return new Response(
    JSON.stringify({
      error: {
        message: redactSecrets(failure.safeMessage),
        type: failure.category,
        code: String(status),
      },
    }),
    {
      status,
      headers: {
        "content-type": "application/json",
      },
    }
  );
}

/**
 * Custom fetch wrapper passed to `@ai-sdk/openai-compatible` for OpenRouter:
 * - Enforces hard timeout via AbortController
 * - Retries transient 429/5xx/network errors up to `maxRetries`
 * - Scrubs leaked secrets and normalizes non-JSON / empty / HTML upstream errors
 * - Preserves streaming `text/event-stream` responses untouched
 */
export function createOpenRouterFetch(options: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
} = {}): typeof fetch {
  const baseFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_OPENROUTER_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? 1;
  const retryDelayMs = options.retryDelayMs ?? 150;

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort(new DOMException("OpenRouter request timeout", "TimeoutError"));
      }, timeoutMs);

      const upstreamSignal = init?.signal;
      const onUpstreamAbort = () => controller.abort(upstreamSignal?.reason);
      if (upstreamSignal) {
        if (upstreamSignal.aborted) {
          controller.abort(upstreamSignal.reason);
        } else {
          upstreamSignal.addEventListener("abort", onUpstreamAbort, { once: true });
        }
      }

      try {
        const res = await baseFetch(input, {
          ...init,
          signal: controller.signal,
        });

        clearTimeout(timer);
        upstreamSignal?.removeEventListener("abort", onUpstreamAbort);

        const contentType = (res.headers.get("content-type") ?? "").toLowerCase();

        if (!res.ok) {
          const text = (await res.text().catch(() => "")).slice(0, 2000);
          const classified = classifyOpenRouterFailure({
            status: res.status,
            bodyText: text,
            retryAfterHeader: res.headers.get("retry-after"),
          });
          if (classified.retryable && attempt < maxRetries) {
            await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
            continue;
          }
          return createNormalizedJsonErrorResponse(classified, res.status);
        }

        // Preserve valid SSE streams untouched while verifying non-streaming JSON responses
        if (contentType.includes("text/event-stream")) {
          return res;
        }

        const cloned = res.clone();
        const bodyText = await cloned.text().catch(() => "");
        const check = parseOpenRouterJsonPayload(bodyText);
        if (!check.ok) {
          return createNormalizedJsonErrorResponse(check.failure, 502);
        }

        return res;
      } catch (err) {
        clearTimeout(timer);
        upstreamSignal?.removeEventListener("abort", onUpstreamAbort);
        lastError = err;

        const classified = classifyOpenRouterFailure({ error: err });
        if (classified.retryable && attempt < maxRetries && !upstreamSignal?.aborted) {
          await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
          continue;
        }
        return createNormalizedJsonErrorResponse(classified, classified.statusCode ?? 503);
      }
    }

    const fallback = classifyOpenRouterFailure({ error: lastError });
    return createNormalizedJsonErrorResponse(fallback, 503);
  };
}
