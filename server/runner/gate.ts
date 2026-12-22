export const RETRY_BASE_MS = Number(process.env.TOGETHERNESS_RETRY_BASE_MS ?? 1500);
/** Longest single wait when a rate-limited provider does not say how long to wait. */
const RATE_LIMIT_STEP_MAX_MS = 60_000;
/** Waiting this long in a row without one successful call means the limit is not a passing one. */
const RATE_LIMIT_GIVE_UP_MS = Number(process.env.TOGETHERNESS_RATE_LIMIT_GIVE_UP_MS ?? 10 * 60_000);
/** How long after a provider stops answering it is tried again. Doubles with each failure. */
const recoverMs = () => Number(process.env.TOGETHERNESS_RECOVER_MS ?? 60_000);
const RECOVER_MAX_MS = 30 * 60_000;

/** A connection whose provider is turning requests away for now. */
export interface Throttle {
  since: number;
  /** No request goes out on the connection before this time. */
  until: number;
  /** When the latest refusal was counted; requests sent before it say nothing new. */
  at: number;
  refusals: number;
  waitedMs: number;
}

/** A connection whose provider cannot be used. One request at a time may find out whether that has changed. */
interface Outage {
  detail: string;
  at: number;
  failures: number;
  retryAt: number;
  /** The agent that is trying it now. */
  trial: object | null;
}

/**
 * What all runs share about each provider connection: how many requests are in
 * flight, whether the provider is limiting them, and whether it can be used at
 * all. Limits belong to the account, so what one run finds out holds for all.
 */
export class ProviderGate {
  private inFlight = new Map<string, number>();
  private throttles = new Map<string, Throttle>();
  private outages = new Map<string, Outage>();
  private members = new Map<object, { connections: Set<string>; onChange: () => void }>();
  /** Connections each run has requests waiting for. */
  private wanted = new Map<object, Set<string>>();
  /** When each run last got a place on a connection, as a running number. */
  private served = new Map<object, Map<string, number>>();
  private turn = 0;

  join(run: object, connections: Iterable<string>, onChange: () => void): void {
    this.members.set(run, { connections: new Set(connections), onChange });
  }

  leave(run: object): void {
    const connections = this.members.get(run)?.connections ?? [];
    this.members.delete(run);
    this.wanted.delete(run);
    this.served.delete(run);
    // With nobody left to notice a recovery, what is known goes stale: the next run finds out for itself.
    for (const id of connections) {
      if (this.users(id) > 0) continue;
      this.throttles.delete(id);
      this.outages.delete(id);
    }
    this.changed();
  }

  private users(connectionId: string): number {
    return [...this.members.values()].filter((member) => member.connections.has(connectionId)).length;
  }

  private changed(): void {
    for (const member of [...this.members.values()]) member.onChange();
  }

  private changeIn(ms: number): void {
    setTimeout(() => this.changed(), ms + 5).unref();
  }

  // ---- places ----------------------------------------------------------

  /** Say which connections a run has requests waiting for, so that runs take turns. */
  want(run: object, connections: Set<string>): void {
    const before = this.wanted.get(run);
    if (connections.size) this.wanted.set(run, connections);
    else this.wanted.delete(run);
    // Someone may have been letting this run go first.
    if ([...before ?? []].some((id) => !connections.has(id)) && this.members.size > 1) setImmediate(() => this.changed());
  }

  /** Take a place for one request, if there is one and it is this run's turn. */
  take(run: object, connectionId: string, most: number): boolean {
    const throttle = this.throttles.get(connectionId);
    if (throttle && Date.now() < throttle.until) return false;
    const inFlight = this.inFlight.get(connectionId) ?? 0;
    // After a rate limit, one request at a time until one gets through.
    if (inFlight >= (throttle ? 1 : most)) return false;
    const last = (other: object) => this.served.get(other)?.get(connectionId) ?? 0;
    for (const [other, connections] of this.wanted) if (other !== run && connections.has(connectionId) && last(other) < last(run)) return false;
    this.inFlight.set(connectionId, inFlight + 1);
    if (!this.served.has(run)) this.served.set(run, new Map());
    this.served.get(run)!.set(connectionId, this.turn += 1);
    return true;
  }

  release(connectionId: string): void {
    this.inFlight.set(connectionId, Math.max(0, (this.inFlight.get(connectionId) ?? 1) - 1));
    this.changed();
  }

  // ---- rate limits -----------------------------------------------------

  throttle(connectionId: string): Throttle | null {
    return this.throttles.get(connectionId) ?? null;
  }

  /**
   * The provider refused a request with a rate limit: hold the connection for
   * as long as it asks, or for a growing interval if it does not say. Returns
   * the wait, `counted` if another request had already reported this refusal,
   * or null once waiting has stopped making sense.
   */
  hold(connectionId: string, sentAt: number, askedMs: number | undefined): { delay: number; counted: boolean } | null {
    const now = Date.now();
    const current = this.throttles.get(connectionId);
    // Requests that were in flight together are refused together; that is one refusal.
    const counted = !!current && sentAt <= current.at;
    const refusals = (current?.refusals ?? 0) + (counted ? 0 : 1);
    const delay = Math.max(askedMs ?? 0, Math.min(RATE_LIMIT_STEP_MAX_MS, RETRY_BASE_MS * 2 ** (refusals - 1)));
    const waitedMs = (current?.waitedMs ?? 0) + (counted ? 0 : delay);
    if (delay > RATE_LIMIT_GIVE_UP_MS || waitedMs > RATE_LIMIT_GIVE_UP_MS) {
      this.throttles.delete(connectionId);
      return null;
    }
    const until = Math.max(current?.until ?? 0, now + delay);
    this.throttles.set(connectionId, { since: current?.since ?? now, until, at: counted ? current.at : now, refusals, waitedMs });
    this.changed();
    this.changeIn(until - now);
    return { delay, counted };
  }

  // ---- outages ---------------------------------------------------------

  /** Why this agent cannot use the connection, or null if it can. */
  down(connectionId: string, agent: object): string | null {
    const outage = this.outages.get(connectionId);
    return outage && outage.trial !== agent ? outage.detail : null;
  }

  retryAt(connectionId: string): number | null {
    return this.outages.get(connectionId)?.retryAt ?? null;
  }

  /** The connection could not be used. It is tried again later. */
  fail(connectionId: string, detail: string, sentAt: number, agent: object): void {
    const current = this.outages.get(connectionId);
    // Sent before the outage was known, so it says nothing new.
    if (current && current.trial !== agent && sentAt <= current.at) return;
    const failures = (current?.failures ?? 0) + 1;
    const delay = Math.min(RECOVER_MAX_MS, recoverMs() * 2 ** (failures - 1));
    this.outages.set(connectionId, { detail, at: Date.now(), failures, retryAt: Date.now() + delay, trial: null });
    this.changed();
    this.changeIn(delay);
  }

  /** Let this agent find out whether the connection works again, if it is time and nobody else is. */
  claim(connectionId: string, agent: object): boolean {
    const outage = this.outages.get(connectionId);
    if (!outage || outage.trial || Date.now() < outage.retryAt) return false;
    outage.trial = agent;
    return true;
  }

  /** The agent stopped before it found out. */
  unclaim(agent: object): void {
    for (const outage of this.outages.values()) {
      if (outage.trial !== agent) continue;
      outage.trial = null;
      outage.retryAt = Date.now() + recoverMs();
      this.changeIn(recoverMs());
    }
  }

  /** A request got through. */
  succeeded(connectionId: string, sentAt: number): void {
    const throttle = this.throttles.get(connectionId);
    const outage = this.outages.get(connectionId);
    const cleared = [throttle && sentAt > throttle.at && this.throttles.delete(connectionId), outage && sentAt >= outage.at && this.outages.delete(connectionId)];
    if (cleared.some(Boolean)) this.changed();
  }

  /** The user asked to try again, or changed something about the connection. `now` also tells the runs. */
  retry(connectionId: string, now = false): void {
    const outage = this.outages.get(connectionId);
    if (!outage) return;
    if (this.users(connectionId) <= 1 && !outage.trial) this.outages.delete(connectionId);
    else Object.assign(outage, { failures: 0, retryAt: Date.now() });
    if (now) this.changed();
  }
}
