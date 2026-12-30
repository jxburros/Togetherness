import { useState } from 'react';
import { api, count, dateTime, useAction, useLive } from './api';
import { HomeForm, OpenFolder, PathField, type FoldersState, type WorkspaceView } from './Folders';
import { Dialog, Hint } from './ui';

export interface MachineView {
  id: string; name: string; kind: 'vm' | 'computer'; address: string; port: number; paired: boolean; problem: string | null; checkedAt: number | null;
  info: { version: string; platform: string; release: string; arch: string; hostname: string; cpus: number; memory: number; disk: { free: number; size: number } | null; tools: Record<string, string>; shutIn: boolean; admin: boolean; internet: boolean } | null;
}

const KINDS = { vm: 'Virtual machine', computer: 'Connected computer' };
const SYSTEMS: Record<string, string> = { linux: 'Linux', win32: 'Windows', darwin: 'macOS' };
const gigabytes = (bytes: number) => `${Math.round(bytes / 1024 ** 3)} GB`;

/** Places runs work in, and the machines that run commands for them. */
export function WorkspaceSettings({ folders }: { folders: FoldersState }) {
  const machines = useLive<MachineView[]>('/machines', ['folders']);
  const [adding, setAdding] = useState(false);
  const [machine, setMachine] = useState<MachineView | 'new' | null>(null);
  return (
    <>
      <div className="row between"><div className="helped"><h2>Workspaces</h2><Hint about="workspaces">A workspace is a place runs work in: a folder on this computer, in which each run can get a folder of its own. With a machine, agents can also run commands there, such as builds and tests. Files are always kept here, and the machine gets copies of them. That way the machine can be emptied at any time, and nothing it does can cost you your work.</Hint></div>
        <button className="btn" onClick={() => setAdding(true)}>Add a workspace</button></div>
      <ul className="list">{folders.workspaces.map((space) => <WorkspaceRow key={space.id} space={space} machines={machines.data ?? []} folders={folders} />)}</ul>
      {adding ? <WorkspaceForm machines={machines.data ?? []} onClose={() => setAdding(false)} /> : null}

      <div className="row between"><div className="helped"><h2>Machines</h2><Hint about="machines">A virtual machine on this computer, or a PC on a cable or on your network, that is set apart for running what agents write. Togetherness starts every connection, so the machine needs no way to reach this computer, and it is never sent an API key.</Hint></div>
        <button className="btn" onClick={() => setMachine('new')}>Add a machine</button></div>
      {machines.data?.length ? <ul className="list">{machines.data.map((one) => <MachineRow key={one.id} machine={one} onEdit={() => setMachine(one)} />)}</ul> : machines.data ? <p className="muted">None yet. Without one, agents can still check code and run JavaScript and Python in the closed-off browser.</p> : null}
      {machine ? <MachineForm machine={machine === 'new' ? null : machine} onClose={() => setMachine(null)} /> : null}
    </>
  );
}

function WorkspaceRow({ space, machines, folders }: { space: WorkspaceView; machines: MachineView[]; folders: FoldersState }) {
  const [name, setName] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const action = useAction();
  return (
    <li className="list-row workspace-row">
      <div>
        {name === null ? <strong>{space.name}</strong> : (
          <form className="row" onSubmit={(event) => { event.preventDefault(); void action.run(async () => { await api('PATCH', `/workspaces/${space.id}`, { name }); setName(null); }); }}>
            <input autoFocus aria-label="Name of the workspace" maxLength={60} value={name} onChange={(event) => setName(event.target.value)} /><button className="btn" disabled={!name.trim()}>Save</button>
          </form>
        )}
        <div className="small muted">{space.path ? <><code>{space.path}</code>{space.exists ? '' : ' (not found)'}</> : 'No folder yet'}{space.main ? <> <button className="btn link flush" onClick={() => setMoving(!moving)}>{space.path ? 'Change' : 'Choose one'}</button></> : null}</div>
        {space.main && (moving || !space.path) ? <HomeForm state={folders} onDone={moving ? () => setMoving(false) : undefined} /> : null}
        {action.error ? <p className="error">{action.error}</p> : null}
      </div>
      <label>Commands run on
        <select value={space.machineId ?? ''} disabled={action.busy} onChange={(event) => action.run(() => api('PATCH', `/workspaces/${space.id}`, { machineId: event.target.value || null }))}>
          <option value="">No machine</option>{machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.name}</option>)}
        </select>
      </label>
      <span className="small muted num">{space.runs ? count(space.runs, 'run') : 'No runs yet'}</span>
      <div className="row wrap">
        {space.main && space.exists ? <OpenFolder of="/folders/home" button /> : null}
        <button className="btn" onClick={() => setName(name === null ? space.name : null)}>{name === null ? 'Rename' : 'Cancel'}</button>
        {space.main ? null : <button className="btn" disabled={action.busy} onClick={() => { if (window.confirm(`Take "${space.name}" off the list? Its folder and everything in it stay where they are.`)) void action.run(() => api('DELETE', `/workspaces/${space.id}`)); }}>Remove</button>}
      </div>
    </li>
  );
}

function WorkspaceForm({ machines, onClose }: { machines: MachineView[]; onClose: () => void }) {
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [machineId, setMachineId] = useState('');
  const action = useAction();
  return (
    <Dialog title="New workspace" onClose={onClose} foot={<><span className="grow error">{action.error}</span><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={action.busy || !name.trim() || !path.trim()} onClick={() => action.run(async () => { await api('POST', '/workspaces', { name, path, machineId: machineId || null }); onClose(); })}>Add workspace</button></>}>
      <div className="fields">
        <label className="full">Name<input autoFocus maxLength={60} value={name} onChange={(event) => setName(event.target.value)} /></label>
        <div className="full"><label id="space-folder">Folder on this computer</label><PathField labelledBy="space-folder" value={path} placeholder="Absolute path to a folder you already have" onChange={setPath} /></div>
        <label className="full">Commands run on
          <select value={machineId} onChange={(event) => setMachineId(event.target.value)}><option value="">No machine</option>{machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.name}</option>)}</select>
          <Hint about="machines for a workspace">{machines.length ? 'Agents on runs in this workspace can then run commands there. You can switch that off for a run.' : 'Add a machine first, and choose it here or in the list afterwards.'}</Hint>
        </label>
      </div>
    </Dialog>
  );
}

function MachineRow({ machine, onEdit }: { machine: MachineView; onEdit: () => void }) {
  const action = useAction();
  const { info } = machine;
  const warnings = [
    ...(info?.internet ? ['Commands on it can reach the internet. For risky code, take its internet away.'] : []),
    ...(info && !info.shutIn ? ['Its system does not shut commands in, so they can do whatever its user can. Keep nothing else on it.'] : []),
  ];
  return (
    <li className="list-row machine-row">
      <div>
        <strong>{machine.name}</strong> <span className={`chip ${machine.problem ? 'stop' : ''}`}>{machine.problem ? 'Not reached' : 'Ready'}</span>
        <div className="small muted">{KINDS[machine.kind]} at {machine.address}:{machine.port}{machine.checkedAt ? `, checked ${dateTime(machine.checkedAt)}` : ', not checked yet'}</div>
        {machine.problem ? <p className="small error">{machine.problem}</p> : null}
        {machine.paired ? null : <p className="small error">Its pairing code did not come along when you moved. Enter it again with Edit.</p>}
        {warnings.map((warning) => <p key={warning} className="small warn">{warning}</p>)}
        {action.error ? <p className="small error">{action.error}</p> : null}
      </div>
      <div className="small">
        {info ? <>{SYSTEMS[info.platform] ?? info.platform}, {count(info.cpus, 'processor')}, {gigabytes(info.memory)} memory{info.disk ? `, ${gigabytes(info.disk.free)} of disk free` : ''}
          <div className="muted">{Object.keys(info.tools).join(', ') || 'No development tools found'}</div></> : null}
      </div>
      <div className="row wrap">
        <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', `/machines/${machine.id}/check`))}>{action.busy ? 'Checking…' : 'Check'}</button>
        <button className="btn" onClick={onEdit}>Edit</button>
        <button className="btn" disabled={action.busy} onClick={() => { if (window.confirm(`Delete all copies of files, builds and caches on ${machine.name}? Your working folders on this computer are not touched.`)) void action.run(() => api('POST', `/machines/${machine.id}/wipe`)); }}>Empty it</button>
        <button className="btn" disabled={action.busy} onClick={() => { if (window.confirm(`Take ${machine.name} off the list?`)) void action.run(() => api('DELETE', `/machines/${machine.id}`)); }}>Remove</button>
      </div>
    </li>
  );
}

export function MachineForm({ machine, onClose }: { machine: MachineView | null; onClose: () => void }) {
  const [name, setName] = useState(machine?.name ?? '');
  const [kind, setKind] = useState<MachineView['kind']>(machine?.kind ?? 'vm');
  const [address, setAddress] = useState(machine ? `${machine.address}:${machine.port}` : '');
  const [code, setCode] = useState('');
  const action = useAction();
  const save = () => action.run(async () => {
    await api(machine ? 'PATCH' : 'POST', machine ? `/machines/${machine.id}` : '/machines', { name, kind, address, code });
    onClose();
  });
  return (
    <Dialog title={machine ? `Edit ${machine.name}` : 'New machine'} onClose={onClose} foot={<><span className="grow error" role="alert">{action.error}</span><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={action.busy || !name.trim() || !address.trim() || (!machine?.paired && !code.trim())} onClick={save}>{action.busy ? 'Connecting…' : machine ? 'Connect and save' : 'Connect'}</button></>}>
      {machine ? null : (
        <ol className="setup-steps">
          <li>On the machine, install <a href="https://nodejs.org" target="_blank" rel="noreferrer">Node.js</a> 22 or newer and whatever agents should have, such as Go or Rust. Take its internet away afterwards.</li>
          <li><a href="/api/machines/runner" download>Download the runner</a>, one small file, and copy it there.</li>
          <li>Start it there with <code>node togetherness-runner.mjs</code>. It shows an address and a pairing code.</li>
          <li>Enter both here.</li>
        </ol>
      )}
      <div className="fields">
        <label>Name<input autoFocus={!!machine} maxLength={40} value={name} placeholder="Such as Workshop PC" onChange={(event) => setName(event.target.value)} /></label>
        <label>What it is<select value={kind} onChange={(event) => setKind(event.target.value as MachineView['kind'])}><option value="vm">{KINDS.vm}</option><option value="computer">{KINDS.computer}</option></select></label>
        <label>Address<input value={address} placeholder="192.168.56.10" spellCheck={false} onChange={(event) => setAddress(event.target.value)} /></label>
        <label className="full">Pairing code<input value={code} placeholder={machine?.paired ? 'Leave empty to keep the one it has' : 'XXXXX-XXXXX-XXXXX-XXXXX-XXXXX'} spellCheck={false} autoComplete="off" onChange={(event) => setCode(event.target.value)} />
          <Hint about="the pairing code">Everything between the two computers is encrypted with it, and nobody without it can use the machine. It is kept like an API key, and never shown again.</Hint></label>
      </div>
    </Dialog>
  );
}
