import { createDefaultRedactor, type Usage } from '@jxburros/ai-nugget';

/**
 * A pass-through fetch that watches a streaming response go by.
 *
 * The model library reports answer text and reasoning as they stream, but for
 * most providers it only reports a tool call once the whole call has arrived.
 * File contents travel as tool-call arguments, so without this the app's live
 * output count would sit still for the whole of a large write_file and then
 * jump. The tap reads the same bytes the library reads, picks out tool-call
 * argument fragments, and reports them the moment they arrive. It never
 * changes or drops a byte.
 *
 * It also passes on three things the library's own events and errors lose: that
 * a Responses reply was cut off at the output limit, whether a 429 is a
 * billing problem rather than a rate limit, and the full text of an error,
 * which the library cuts at 200 characters.
 */

export interface WireObserver {
  onArguments(text: string): void;
  /** The provider took the request and is working on it. */
  onAccepted?(): void;
  /** A Responses reply ended early; `usage` is what the provider reported for it. */
  onIncomplete?(usage: Usage): void;
  /** A 429 that waiting cannot fix (no credit, spend limit reached). */
  onQuotaExhausted?(): void;
  /** The provider's whole explanation of a failed request, with secrets removed. */
  onErrorMessage?(message: string): void;
}

/** The explanation in a provider's error body, if it has one in the usual place. */
function errorMessage(body: string, headers: Headers): string | null {
  let message: unknown;
  try {
    const parsed = JSON.parse(body) as any;
    message = (Array.isArray(parsed) ? parsed[0] : parsed)?.error?.message;
  } catch { /* not JSON */ }
  if (typeof message !== 'string' || !message.trim()) return null;
  // A provider may quote the credential it was sent.
  const sent = ['authorization', 'x-api-key', 'x-goog-api-key', 'api-key'].map((name) => headers.get(name)?.replace(/^Bearer /i, '').trim());
  return createDefaultRedactor(sent.filter((secret): secret is string => !!secret)).redact(message).replace(/\s+/g, ' ').trim();
}

// OpenAI's documented billing and quota codes. A temporary limit uses other
// codes, and Google words both alike, so only exact codes count.
const QUOTA_CODES = new Set([
  'insufficient_quota', 'credit_balance_exhausted', 'organization_spend_limit_exceeded', 'project_spend_limit_exceeded',
  'api_key_spend_limit_exceeded', 'organization_usage_limit_exceeded', 'billing_not_active', 'billing_hard_limit_reached',
]);

/** Whether a 429 response body says the account is out of credit or over a spend limit. */
export function isQuotaExhausted(body: string): boolean {
  try {
    const error = (JSON.parse(body) as { error?: { code?: unknown; type?: unknown } } | null)?.error;
    return QUOTA_CODES.has(String(error?.code)) || QUOTA_CODES.has(String(error?.type));
  } catch {
    return false;
  }
}

/** Tool-call argument fragments carried by one streamed event, for the wire formats in use. */
export function argumentFragments(event: unknown): string[] {
  if (!event || typeof event !== 'object') return [];
  const record = event as Record<string, any>;
  const found: string[] = [];
  // OpenAI-style chat completions (OpenAI, Meta, Moonshot, and compatible endpoints).
  if (Array.isArray(record.choices)) {
    for (const choice of record.choices) {
      const calls = choice?.delta?.tool_calls;
      if (!Array.isArray(calls)) continue;
      for (const call of calls) {
        if (typeof call?.function?.name === 'string') found.push(call.function.name);
        if (typeof call?.function?.arguments === 'string') found.push(call.function.arguments);
      }
    }
  }
  // Anthropic Messages.
  if (record.type === 'content_block_delta' && record.delta?.type === 'input_json_delta' && typeof record.delta.partial_json === 'string') {
    found.push(record.delta.partial_json);
  }
  // OpenAI Responses.
  if (record.type === 'response.function_call_arguments.delta' && typeof record.delta === 'string') found.push(record.delta);
  return found.filter((text) => text.length > 0);
}

/** Incremental server-sent-events reader that reports argument fragments from each `data:` line. */
export function createSseTap(onArguments: (text: string) => void, onIncomplete?: (usage: Usage) => void): { push(chunk: Uint8Array): void } {
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    push(chunk) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let event: unknown;
        try { event = JSON.parse(payload); } catch { continue; }
        for (const fragment of argumentFragments(event)) onArguments(fragment);
        const record = event as Record<string, any> | null;
        if (record?.type === 'response.incomplete') {
          const usage = record.response?.usage;
          onIncomplete?.({
            inputTokens: usage?.input_tokens,
            outputTokens: usage?.output_tokens,
            cachedInputTokens: usage?.input_tokens_details?.cached_tokens,
            cacheWriteTokens: usage?.input_tokens_details?.cache_write_tokens,
            estimated: false,
          });
        }
      }
    },
  };
}

export function meteredFetch(observer: WireObserver, base: typeof fetch = globalThis.fetch): typeof fetch {
  return async (input, init) => {
    const response = await base(input, init);
    if (response.status >= 400) {
      const text = await response.clone().text().catch(() => '');
      if (response.status === 429 && isQuotaExhausted(text)) observer.onQuotaExhausted?.();
      const message = errorMessage(text, new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)));
      if (message) observer.onErrorMessage?.(message);
    }
    if (response.ok) observer.onAccepted?.();
    const type = response.headers.get('content-type') ?? '';
    if (!response.ok || !response.body || !/event-stream/i.test(type)) return response;
    const tap = createSseTap(observer.onArguments, observer.onIncomplete);
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        // Metering must never be able to break the call it is watching.
        try { tap.push(chunk); } catch { /* ignore */ }
        controller.enqueue(chunk);
      },
    }));
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}
