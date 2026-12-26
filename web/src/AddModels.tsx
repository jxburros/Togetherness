import { useEffect, useState } from 'react';
import { api, count, useAction } from './api';
import type { Capabilities } from './Capabilities';
import { CAPABILITIES } from './Capabilities';
import { Retiring, size, type Facts } from './ModelFacts';
import type { ConnectionView } from './Providers';
import { Dialog, Segments } from './ui';

interface Offered {
  model: string; added: boolean; kinds: string[]; capabilities: Capabilities; facts: Facts; efforts: string[]; fast: boolean; blocked: string | null;
  price: { input: number; output: number; cachedInput: number | null; unit?: number; per?: string; from: 'provider' | 'catalog' | 'local'; note: string | null } | null;
}

/** As server/kinds.ts. */
export const MODEL_KINDS: Record<string, string> = { full: 'Full', decision: 'Decision', image: 'Image', speech: 'Speech', transcribe: 'Transcription', document: 'Documents', video: 'Video', music: 'Music', embedding: 'Embedding', other: 'Other' };
/** What the app has a use for now. The rest is listed, so that nothing is hidden. */
const USABLE = ['full', 'decision', 'image', 'speech', 'transcribe', 'document', 'embedding'];

type Column = 'model' | 'input' | 'output' | 'context' | 'released';
const COLUMNS: Array<[Column, string]> = [['model', 'Model'], ['input', 'Input'], ['output', 'Output'], ['context', 'Context'], ['released', 'Released']];

/** Everything the provider lists, with what each can do and costs, to compare before adding. */
export function AddModels({ connection, onClose }: { connection: ConnectionView; onClose: () => void }) {
  const [offered, setOffered] = useState<Offered[] | null>(null);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('full');
  const [needs, setNeeds] = useState<string[]>([]);
  const [fresh, setFresh] = useState(false);
  const [sort, setSort] = useState<{ by: Column; back: boolean }>({ by: 'model', back: false });
  const [ticked, setTicked] = useState<string[]>([]);
  const action = useAction();
  const listing = useAction();
  const load = () => listing.run(async () => setOffered((await api<{ models: Offered[] }>('GET', `/connections/${connection.id}/available-models`)).models));
  useEffect(() => { void load(); }, [connection.id, connection.hasKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const here = new Set(connection.models.map((model) => model.model));
  const wanted = query.trim();
  const words = wanted.toLowerCase().split(/\s+/).filter(Boolean);
  const all = offered ?? [];
  const kinds = Object.keys(MODEL_KINDS).filter((one) => all.some((model) => model.kinds.includes(one)));
  const at = kind && kinds.includes(kind) ? kind : '';
  const value = (model: Offered): number | string | undefined => (sort.by === 'input' ? model.price?.unit ?? model.price?.input : sort.by === 'output' ? model.price?.unit ?? model.price?.output : sort.by === 'context' ? model.facts.context : sort.by === 'released' ? model.facts.released : model.model);
  const shown = all.filter((model) => words.every((word) => model.model.toLowerCase().includes(word)) && (!at || model.kinds.includes(at)) && needs.every((need) => model.capabilities[need]) && (!fresh || !here.has(model.model)))
    .sort((a, b) => {
      const [one, other] = [value(a), value(b)];
      // What is not known goes last, whichever way it is sorted.
      if (one === undefined || other === undefined) return Number(one === undefined) - Number(other === undefined);
      return (sort.back ? -1 : 1) * (typeof one === 'number' && typeof other === 'number' ? one - other : String(one).localeCompare(String(other), undefined, { numeric: true }));
    });
  const add = (models: string[]) => action.run(async () => {
    for (const model of models) {
      await api('PUT', `/connections/${connection.id}/models`, { model });
      setTicked((now) => now.filter((one) => one !== model));
    }
    setQuery('');
  });
  const typed = wanted && !/\s/.test(wanted) && !here.has(wanted) && !all.some((model) => model.model === wanted);
  const price = (rate: number) => (rate === 0 ? 'Free' : `${connection.currency === 'USD' ? '$' : `${connection.currency} `}${rate}`);

  return (
    <Dialog wide title={`Models on ${connection.name}`} onClose={onClose} foot={(
      <>
        <span className="small muted grow">{offered ? `${shown.length} of ${count(all.length, 'model')}. ` : ''}Prices are for a million tokens. A dash means that neither the provider nor the app's own list says.</span>
        <button className="btn" onClick={onClose}>Done</button>
        <button className="btn primary" disabled={!ticked.length || action.busy} onClick={() => add(ticked)}>{action.busy ? 'Adding…' : ticked.length ? `Add ${count(ticked.length, 'model')}` : 'Add'}</button>
      </>
    )}>
      <div className="row wrap list-tools">
        <input type="search" className="grow" aria-label="Find a model" placeholder="Type part of a name, or a full model id" value={query} onChange={(event) => setQuery(event.target.value)} />
        {kinds.length > 1 ? <Segments label="Kind of model" at={at} onPick={setKind} items={[['', 'All'], ...kinds.map((one): [string, string] => [one, MODEL_KINDS[one]!])]} /> : null}
      </div>
      <div className="row wrap list-tools">
        <span className="small muted">Can do:</span>
        {CAPABILITIES.filter(([id]) => id !== 'text' && all.some((model) => model.capabilities[id])).map(([id, title]) => <button key={id} className={`btn chipbtn ${needs.includes(id) ? 'on' : ''}`} aria-pressed={needs.includes(id)} onClick={() => setNeeds(needs.includes(id) ? needs.filter((one) => one !== id) : [...needs, id])}>{title}</button>)}
        <button className={`btn chipbtn ${fresh ? 'on' : ''}`} aria-pressed={fresh} onClick={() => setFresh(!fresh)}>Not added yet</button>
      </div>
      {listing.error ? <p className="error">{listing.error} You can still type a model id. <button className="btn link" onClick={load}>Try again</button></p> : null}
      {action.error ? <p className="error" role="alert">{action.error}</p> : null}
      {typed ? <p>Not on the list: <button className="btn chipbtn" disabled={action.busy} onClick={() => add([wanted])}>Add {wanted} as typed</button></p> : null}
      {listing.busy && !offered ? <p className="muted">Loading the provider's models…</p> : null}
      {shown.length ? (
        <div className="scroll model-table"><table className="table dense">
          <thead><tr><td />{COLUMNS.map(([key, title]) => <th key={key} scope="col" className={key === 'model' ? '' : 'num'} aria-sort={sort.by === key ? (sort.back ? 'descending' : 'ascending') : undefined}><button onClick={() => setSort({ by: key, back: sort.by === key ? !sort.back : key === 'context' || key === 'released' })}>{title}</button></th>)}<th scope="col">Can do</th></tr></thead>
          <tbody>{shown.map((model) => {
            const added = here.has(model.model);
            return (
              <tr key={model.model}>
                <td>{added ? <span className="small muted">Added</span> : <input type="checkbox" aria-label={`Choose ${model.model}`} disabled={!!model.blocked} title={model.blocked ?? undefined} checked={ticked.includes(model.model)} onChange={(event) => setTicked(event.target.checked ? [...ticked, model.model] : ticked.filter((one) => one !== model.model))} />}</td>
                <td><code>{model.model}</code> {model.kinds.filter((one) => one !== 'full').map((one) => <span key={one} className="chip">{MODEL_KINDS[one]}</span>)} <Retiring facts={model.facts} />{model.blocked ? <div className="small muted">{model.blocked}</div> : null}</td>
                {model.price?.unit !== undefined ? <td className="num" colSpan={2} title={model.price.note ?? undefined}>{price(model.price.unit)} a {model.price.per}</td>
                  : <><td className="num" title={model.price?.note ?? undefined}>{model.price ? price(model.price.input) : '-'}</td><td className="num">{model.price ? price(model.price.output) : '-'}</td></>}
                <td className="num">{model.facts.context ? size(model.facts.context) : '-'}</td><td className="num nowrap">{model.facts.released?.slice(0, 7) ?? '-'}</td>
                <td className="small">{[...CAPABILITIES.filter(([id]) => id !== 'text' && model.capabilities[id]).map(([, title]) => title), ...(model.fast ? ['Fast mode'] : [])].join(', ') || <span className="muted">Not known</span>}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      ) : offered ? <p className="muted">No model matches.</p> : null}
      {at && !USABLE.includes(at) && shown.length ? <p className="small muted">The app cannot use these as agents yet.</p> : null}
    </Dialog>
  );
}
