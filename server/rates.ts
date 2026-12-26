import fs from 'node:fs';
import type { Db } from './db.js';
import { findAppFile } from './paths.js';

export interface CatalogEntry {
  provider: string;
  model: string;
  input: number;
  output: number;
  cachedInput?: number | null;
  cacheWrite?: number | null;
  /** For one picture, minute or page, for a model that is priced by those. */
  unit?: number;
  /** What the provider charges for its faster service, where it has one. */
  fast?: { input: number; output: number };
  source?: string;
  note?: string;
}

export interface RateCatalog {
  version: string;
  currency: string;
  effectiveDate: string;
  entries: CatalogEntry[];
  origin: string;
}

function validate(raw: unknown, origin: string): RateCatalog {
  const data = raw as Partial<RateCatalog> | null;
  if (!data || typeof data.version !== 'string' || !Array.isArray(data.entries)) throw new Error('Rate catalog is missing "version" or "entries".');
  const entries = data.entries.filter((entry): entry is CatalogEntry =>
    !!entry && typeof entry.provider === 'string' && typeof entry.model === 'string' &&
    Number.isFinite(entry.input) && Number.isFinite(entry.output) && entry.input >= 0 && entry.output >= 0);
  return {
    version: data.version,
    currency: typeof data.currency === 'string' ? data.currency : 'USD',
    effectiveDate: typeof data.effectiveDate === 'string' ? data.effectiveDate : data.version,
    entries,
    origin,
  };
}

export function bundledCatalog(): RateCatalog {
  const file = findAppFile('catalog/rates.json');
  return validate(JSON.parse(fs.readFileSync(file, 'utf8')), 'bundled catalog');
}

/**
 * The rate catalog in use: the URL from settings when one is configured,
 * otherwise the file that ships with the app. Kept configurable so automatic
 * price updates can be added later.
 */
export async function loadCatalog(db: Db): Promise<RateCatalog> {
  const url = db.getSetting<string>('catalogUrl', '').trim();
  if (!url) return bundledCatalog();
  if (!/^https:\/\//i.test(url)) throw new Error('The rate catalog URL must start with https://');
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!response.ok) throw new Error(`Rate catalog request failed with HTTP ${response.status}.`);
  return validate(await response.json(), url);
}

/** The model itself, or the one it is a dated or "latest" version of. Any other suffix may be a different model at a different price. */
export function findRate(catalog: RateCatalog, provider: string, model: string): CatalogEntry | null {
  const candidates = catalog.entries.filter((entry) => entry.provider === provider);
  const undated = model.replace(/[-@](?:\d{4}-?\d{2}-?\d{2}|\d{4}|latest)$/, '');
  return candidates.find((entry) => entry.model === model) ?? candidates.find((entry) => entry.model === undated) ?? null;
}

export interface PriceCandidate {
  model: string;
  manualOverride: boolean;
  current: { input: number | null; output: number | null; cachedInput: number | null; cacheWrite: number | null };
  catalog: { input: number; output: number; cachedInput: number | null; cacheWrite: number | null };
  source?: string;
  note?: string;
}

interface ModelRow {
  model: string;
  input_rate: number | null;
  output_rate: number | null;
  cached_input_rate: number | null;
  cache_write_rate: number | null;
  rate_source: string | null;
}

const same = (a: number | null | undefined, b: number | null | undefined) => (a ?? null) === (b ?? null);

export async function priceCandidates(db: Db, connectionId: string): Promise<{ catalog: Omit<RateCatalog, 'entries'>; candidates: PriceCandidate[]; unmatched: string[] }> {
  const conn = db.get<{ provider: string }>('SELECT provider FROM connections WHERE id = ?', connectionId);
  if (!conn) throw new Error('Unknown connection');
  const catalog = await loadCatalog(db);
  const models = db.all<ModelRow>('SELECT * FROM models WHERE connection_id = ? ORDER BY model', connectionId);
  const candidates: PriceCandidate[] = [];
  const unmatched: string[] = [];
  for (const row of models) {
    const entry = findRate(catalog, conn.provider, row.model);
    if (!entry) {
      unmatched.push(row.model);
      continue;
    }
    const unchanged = same(row.input_rate, entry.input) && same(row.output_rate, entry.output) &&
      same(row.cached_input_rate, entry.cachedInput) && same(row.cache_write_rate, entry.cacheWrite);
    if (unchanged) continue;
    candidates.push({
      model: row.model,
      manualOverride: row.rate_source === 'manual',
      current: { input: row.input_rate, output: row.output_rate, cachedInput: row.cached_input_rate, cacheWrite: row.cache_write_rate },
      catalog: { input: entry.input, output: entry.output, cachedInput: entry.cachedInput ?? null, cacheWrite: entry.cacheWrite ?? null },
      source: entry.source,
      note: entry.note,
    });
  }
  const { entries: _entries, ...meta } = catalog;
  return { catalog: meta, candidates, unmatched };
}

/** Apply catalog rates to the named models only. Requests already dispatched keep the rates they were snapshotted with. */
export async function applyCatalogRates(db: Db, connectionId: string, models: string[]): Promise<number> {
  const conn = db.get<{ provider: string }>('SELECT provider FROM connections WHERE id = ?', connectionId);
  if (!conn) throw new Error('Unknown connection');
  const catalog = await loadCatalog(db);
  let applied = 0;
  for (const model of models) {
    const entry = findRate(catalog, conn.provider, model);
    if (!entry) continue;
    applied += db.run(
      `UPDATE models SET input_rate = ?, output_rate = ?, cached_input_rate = ?, cache_write_rate = ?, effective_date = ?, rate_source = 'catalog', catalog_version = ?,
         fast_input_rate = COALESCE(?, fast_input_rate), fast_output_rate = COALESCE(?, fast_output_rate), unit_rate = COALESCE(?, unit_rate)
       WHERE connection_id = ? AND model = ?`,
      entry.input, entry.output, entry.cachedInput ?? null, entry.cacheWrite ?? null, catalog.effectiveDate, catalog.version, entry.fast?.input ?? null, entry.fast?.output ?? null, entry.unit ?? null, connectionId, model,
    ).changes;
  }
  return applied;
}

/** Seed rates for a model that was just added to a connection, from the bundled catalog. */
export function seedRate(provider: string, model: string): { entry: CatalogEntry; version: string; effectiveDate: string } | null {
  try {
    const catalog = bundledCatalog();
    const entry = findRate(catalog, provider, model);
    return entry ? { entry, version: catalog.version, effectiveDate: catalog.effectiveDate } : null;
  } catch {
    return null;
  }
}
