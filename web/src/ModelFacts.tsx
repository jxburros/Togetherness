/** The same as in server/facts.ts. */
export interface Facts { context?: number; output?: number; knowledge?: string; released?: string; retiring?: string | true }

export const size = (tokens: number) => (tokens >= 1_000_000 ? `${Number((tokens / 1_000_000).toFixed(2))}M` : tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens));
const month = (text: string) => new Date(`${text.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString([], { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** What is known about a model, in one line. */
export function factsLine(facts: Facts, extra: { speed?: number | null; inputRate?: number | null; outputRate?: number | null; currency?: string; maxOutputTokens?: number | null } = {}): string {
  const reply = Math.min(facts.output ?? Infinity, extra.maxOutputTokens ?? Infinity);
  const price = (rate: number) => `${!extra.currency || extra.currency === 'USD' ? '$' : `${extra.currency} `}${rate}`;
  return [
    ...(facts.context ? [`${size(facts.context)} context`] : []),
    ...(Number.isFinite(reply) ? [`replies up to ${size(reply)} tokens`] : []),
    ...(facts.knowledge ? [`knowledge to ${month(facts.knowledge)}`] : []),
    ...(facts.released ? [`released ${month(facts.released)}`] : []),
    ...(extra.speed ? [`about ${extra.speed} tokens a second for you, waiting included`] : []),
    ...(extra.inputRate != null && extra.outputRate != null ? [`${price(extra.inputRate)} in, ${price(extra.outputRate)} out per million tokens`] : []),
  ].join(' · ');
}

export function Retiring({ facts }: { facts: Facts }) {
  if (!facts.retiring) return null;
  return <span className="chip est">{facts.retiring === true ? 'Being retired' : `Retires ${facts.retiring}`}</span>;
}
