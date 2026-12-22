/**
 * A pass-through fetch that watches a streaming response go by.
 *
 * The model library reports answer text and reasoning as they stream, but for
 * most providers it only reports a tool call once the whole call has arrived.
 * File contents travel as tool-call arguments, so without this the app's live
 * output count would sit still for the whole of a large write_file and then
 * jump. The tap reads the same bytes the library reads, picks out tool-call
 * argument fragments, and reports them the moment they arrive. It never
 * changes, delays or drops a byte.
 */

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
export function createSseTap(onArguments: (text: string) => void): { push(chunk: Uint8Array): void } {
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
      }
    },
  };
}

export function meteredFetch(onArguments: (text: string) => void, base: typeof fetch = globalThis.fetch): typeof fetch {
  return async (input, init) => {
    const response = await base(input, init);
    const type = response.headers.get('content-type') ?? '';
    if (!response.ok || !response.body || !/event-stream/i.test(type)) return response;
    const tap = createSseTap(onArguments);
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
