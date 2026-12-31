import { useState } from 'react';
import { api, count, day, useAction, useLive } from './api';
import { Dialog, Hint } from './ui';

interface PacksState {
  languages: Array<{ language: 'go' | 'rust'; list: string[]; kept: { fetchedAt: number; listed: Record<string, string>; files: number; bytes: number } | null; /** The list was changed since. */ stale: boolean; error: string | null }>;
  busy: { language: string; what: string; done: number; total: number } | null;
  machines: Array<{ id: string; name: string; sent: Record<string, number> }>;
}

const NAMES = { go: 'Go modules', rust: 'Rust crates' };

/** Go modules and Rust crates for commands on a machine: fetched here, and sent over. */
export function MachinePackSettings() {
  const { data } = useLive<PacksState>('/machine-packs', ['libraries', 'folders']);
  const [editing, setEditing] = useState<PacksState['languages'][number] | null>(null);
  const action = useAction();
  if (!data) return null;
  const { busy, machines } = data;
  return (
    <>
      <div className="helped"><h2>Go and Rust, for machines</h2><Hint about="packs for machines">A machine has no internet, so this computer fetches packages for it, with everything they need, and sends them over. Each is compared with the checksum that Go or crates.io publishes, and no version less than a week old is taken. Go or Rust itself has to be installed on the machine. Nothing is run here. Rust packages can run code of their own while they are built, which happens on the machine, shut in like any command.</Hint></div>
      <ul className="list">
        {data.languages.map((one) => (
          <li key={one.language} className="list-row pack-row">
            <div>
              <strong>{NAMES[one.language]}</strong>
              <div className="small muted">{count(one.list.length, 'package')} on the list{one.kept ? `, fetched ${day(one.kept.fetchedAt)}, ${Math.round(one.kept.bytes / 1e6)} MB with all they need` : ', not fetched yet'}{one.stale ? '. The list was changed since.' : ''}</div>
              {one.error ? <div className="small error">{one.error}</div> : null}
              {busy?.language === one.language ? <div className="small" role="status">{busy.what}{busy.total ? `: ${busy.done} of ${busy.total}` : '…'}</div> : null}
            </div>
            <div className="row wrap">
              <button className="btn" onClick={() => setEditing(one)}>See the list</button>
              <button className={one.kept && !one.stale ? 'btn' : 'btn primary'} disabled={!!busy || action.busy} onClick={() => action.run(() => api('POST', `/machine-packs/${one.language}/fetch`))}>{one.kept ? 'Fetch again' : 'Fetch'}</button>
              {one.kept && !busy && <a className="btn" href={'/api/machine-packs/'+one.language+'/download'} download>Download bundle</a>}
              {machines.map((machine) => {
                const sent = machine.sent[one.language];
                const current = !!sent && !!one.kept && sent >= one.kept.fetchedAt;
                return <button key={machine.id} className="btn" disabled={!!busy || !one.kept || action.busy || current} onClick={() => action.run(() => api('POST', `/machine-packs/${one.language}/send`, { machineId: machine.id }))}>{current ? `On ${machine.name}` : `Send to ${machine.name}`}</button>;
              })}
            </div>
          </li>
        ))}
      </ul>
      {action.error ? <p className="error">{action.error}</p> : null}
      <p className="small muted">For manual transfer, copy a downloaded bundle to the offline machine. With the runner stopped, run <code>node togetherness-runner.mjs --import-bundle FILE.tgpack</code> there. Import only files from your own trusted host.</p>
      {machines.length ? null : <p className="small muted">Add a machine under <a href="#/settings/workspaces">Workspaces and folders</a> to send them to.</p>}
      {editing ? <ListEditor {...editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

function ListEditor({ language, list, kept, onClose }: PacksState['languages'][number] & { onClose: () => void }) {
  const [text, setText] = useState(list.join('\n'));
  const action = useAction();
  return (
    <Dialog title={NAMES[language]} onClose={onClose} foot={<><span className="grow error" role="alert">{action.error}</span><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={action.busy} onClick={() => action.run(async () => { await api('PUT', `/machine-packs/${language}`, { list: text.split('\n') }); onClose(); })}>Save</button></>}>
      <label>One on each line<textarea rows={16} className="mono" spellCheck={false} value={text} onChange={(event) => setText(event.target.value)} />
        <Hint about="the list">{language === 'go' ? 'The path of a module, such as github.com/spf13/cobra. Check the spelling: anyone can publish under a name that looks like a well-known one.' : 'The name of a crate, with features after a plus, such as tokio +full. Default features are always included. A feature that is not on the list cannot be used on the machine. Check the spelling: anyone can publish under a name that looks like a well-known one.'}</Hint></label>
      {kept ? <details><summary className="small">Versions that were fetched</summary><ul className="small">{Object.entries(kept.listed).map(([name, version]) => <li key={name}>{name}: {version}</li>)}</ul></details> : null}
    </Dialog>
  );
}
