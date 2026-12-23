import type { Response } from 'express';

/**
 * Server-sent events for the UI. Events are only "something under this topic
 * changed" hints; the browser refetches the state it shows. Bursts (streamed
 * token counts, many activity rows) are coalesced so a busy run does not flood
 * the page.
 */
export class EventHub {
  private clients = new Set<Response>();
  private pending = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private beat: NodeJS.Timeout | undefined;

  constructor(private coalesceMs = 150) {}

  attach(res: Response): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    this.clients.add(res);
    // Proxies between this server and a device away from home drop connections that stay quiet.
    this.beat ??= setInterval(() => { for (const client of this.clients) client.write(':\n\n'); }, 25_000).unref();
    res.on('close', () => this.clients.delete(res));
  }

  emit(topic: string): void {
    this.pending.add(topic);
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), this.coalesceMs);
    this.timer.unref?.();
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.pending.size === 0) return;
    const payload = `data: ${JSON.stringify({ topics: [...this.pending] })}\n\n`;
    this.pending.clear();
    for (const client of this.clients) client.write(payload);
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
    clearInterval(this.beat);
    for (const client of this.clients) client.end();
    this.clients.clear();
  }
}
