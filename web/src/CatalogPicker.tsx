import {useState} from 'react';
import {api,useAction,useLive} from './api';
import {MachineForm,type MachineView} from './Workspaces';
import {MachinePackSettings} from './MachinePacks';
import type {FoldersState} from './Folders';
import type {OutsideTool} from './Tools';

export interface CatalogItem {
  wheels?:boolean; id:string; name:string; program:string; kind:string; location:'Host'|'Workspace'; setup:string;
  machineId?:string|null; machineName?:string; status?:string; action?:string; file?:string;
}

export function CatalogPicker({installed}:{installed:OutsideTool[]}) {
  const [open,show]=useState(false);
  const [adding,pair]=useState(false);
  const [chosen,select]=useState<string[]>([]);
  const [target,setTarget]=useState('');
  const [search,filter]=useState('');
  const [profile,setProfile]=useState<File|null>(null);
  const [offline,setOffline]=useState<string[]>([]);
  const [keys,setKeys]=useState<Record<string,string>>({});
  const machines=useLive<MachineView[]>('/machines',['folders']).data??[];
  const spaces=useLive<FoldersState>('/folders',['folders']).data?.workspaces??[];
  const entries=useLive<CatalogItem[]>('/catalog',[]).data??[];
  const selected=target||spaces.find(s=>s.main)?.machineId||machines.find(m=>m.paired)?.id||'';
  const machine=machines.find(m=>m.id===selected);
  const action=useAction();
  const add=(ids:string[])=>action.run(async()=>{
    const key=ids.length===1?keys[ids[0]!]:undefined;
    await api('POST','/catalog',{ids,machineId:selected,key});
    setKeys({});
    select(chosen.filter(x=>!ids.includes(x)));
  });
  const bundles=entries.filter(e=>e.wheels&&chosen.includes(e.id)).map(e=>e.id);
  const toggle=(id:string)=>select(chosen.includes(id)?chosen.filter(x=>x!==id):[...chosen,id]);
  const rows=entries.filter(e=>[e.name,e.kind,e.location,e.program].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const registered=installed.filter(t=>t.catalog);
  return <>
    <div className="row wrap">
      <button className="btn primary" aria-expanded={open} onClick={()=>show(!open)}>{open?'Close catalog':'Add tools'}</button>
      <span className="small muted">{registered.filter(t=>!t.missing).length} ready · {registered.filter(t=>t.missing).length} need attention</span>
    </div>
    {open && <section className="outside-tool">
      <div className="row wrap">
        <label className="grow">Workspace machine
          <select value={selected} onChange={e=>{setTarget(e.target.value);select([])}}>
            {!selected && <option value="">None paired</option>}
            {machines.filter(m=>m.paired).map(m=><option key={m.id} value={m.id}>{m.name} · {m.info?.platform} {m.info?.arch}</option>)}
          </select>
        </label>
        <button className="btn" onClick={()=>pair(true)}>Add a machine</button>
      </div>
      {adding && <MachineForm machine={null} onClose={()=>pair(false)}/>}
      <details>
        <summary>Transfer Python libraries without a connection</summary>
        <p className="small">On the offline machine, run <code>node togetherness-runner.mjs --python-profile python.json</code>. Copy the compatibility profile here and select all the packages you want in one environment.</p>
        <input type="file" aria-label="Python compatibility profile" accept=".json" onChange={e=>setProfile(e.target.files?.[0]??null)}/>
        <div className="row wrap">{entries.filter(e=>e.wheels).map(e=>
          <label className="check" key={e.id}><input type="checkbox" checked={offline.includes(e.id)}
            onChange={()=>setOffline(offline.includes(e.id)?offline.filter(id=>id!==e.id):[...offline,e.id])}/>{e.name}</label>)}</div>
        <button className="btn" disabled={!profile || !offline.length || action.busy} onClick={()=>action.run(async()=>{
          if (!profile || profile.size>1024*1024) throw Error('Select a runner profile of up to 1 MiB.');
          const {tags}=JSON.parse(await profile.text());
          const response=await fetch('/api/catalog/wheels/download',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:offline,tags})});
          if(!response.ok) throw Error((await response.json()).error ?? 'Could not prepare the bundle.');
          const link=document.createElement('a');
          link.href=URL.createObjectURL(await response.blob());
          link.download='togetherness-python.tgpack';
          link.click();
          setTimeout(()=>URL.revokeObjectURL(link.href),60000);
        })}>Download Python bundle</button>
        <p className="small">Copy your trusted bundle back to the offline machine. Stop the runner and run <code>node togetherness-runner.mjs --import-bundle togetherness-python.tgpack</code>. Start it again and check the tools after pairing.</p>
      </details>
      {machine && <p className="small">{spaces.filter(s=>s.machineId===machine.id).map(s=>s.name).join(', ') || 'No workspace assigned.'} <a href="#/settings/workspaces">Manage workspaces</a> · <a href="/api/machines/runner" download>Download current runner</a></p>}
      {!machine && <p className="small"><a href="/api/machines/runner" download>Download current runner</a></p>}
      {machine?.info?.internet && <p className="error">This machine can reach the internet. Isolate it before running tools.</p>}
      <div className="row wrap">
        <input className="grow" type="search" aria-label="Search tools" placeholder="Search by name, kind or location" value={search} onChange={e=>filter(e.target.value)}/>
        <button className="btn primary" disabled={!chosen.length||action.busy} onClick={()=>add(chosen)}>{action.busy?'Checking…':'Add selected ('+chosen.length+')'}</button>
      </div>
      {bundles.length>0 && <div className="outside-tool">
        <p>Download prebuilt Python wheels and dependencies from PyPI on this host. Verify and install them offline on {machine?.name} in a new isolated environment. Include every Python library you want together. Recheck Python tools after switching environments.</p>
        <button className="btn" disabled={action.busy||!machine} onClick={()=>action.run(async()=>{
          await api('POST','/catalog/wheels',{ids:bundles,machineId:selected});
          select(chosen.filter(id=>!bundles.includes(id)));
        })}>Prepare offline bundle and install ({bundles.length})</button>
      </div>}
      <p className="small muted">{rows.length} matches · With commands off, NumPy offers summary statistics, NetworkX shortest paths and Pint unit conversions. Other workspace tools need commands enabled. A shell can use other installed software.</p>
      <ul className="list" style={{maxHeight:'52vh',overflowY:'auto'}}>
        {rows.map(e=>{
          const host=e.location==='Host';
          const found=registered.find(t=>t.catalog?.id===e.id && (host || t.catalog?.machineId===selected));
          return <li className="list-row" key={e.id}>
            <div className="grow">
              <label className="check"><input type="checkbox" disabled={(!host&&!machine)||action.busy} checked={chosen.includes(e.id)} onChange={()=>toggle(e.id)}/>{e.name}</label>
              <div className="small muted">{e.kind} · {host?'Host':machine?.name??'Workspace'} · {found?.catalog?.status??'Not added'}</div>
            </div>
            <button className="btn small" disabled={(!host&&!machine)||action.busy} onClick={()=>add([e.id])}>{found?'Check again':'Add'}</button>
          </li>;
        })}
      </ul>
      <details><summary>Prepare offline bundle · Go and Rust</summary><MachinePackSettings/></details>
    </section>}
    {action.error && <p role="alert" className="error">{action.error}</p>}
    {registered.map(t=>{
      const c=t.catalog!;
      const check=()=>action.run(async()=>{await api('POST','/catalog',{ids:[c.id],machineId:c.machineId,key:keys[c.id]});setKeys({});});
      return <div key={t.id} className="outside-tool">
        <div className="row wrap">
          <strong className="grow">{t.name}</strong><span>{c.status}</span>
          <button className="btn small" disabled={action.busy} onClick={check}>Check again</button>
          <button className="btn small" disabled={action.busy} onClick={()=>action.run(()=>api('DELETE','/tools/'+t.id))}>Remove</button>
        </div>
        <div className="small muted">{c.kind} · {t.version || c.program}</div>
        {c.action && <p className="small">{c.action}</p>}
        {c.location==='Host' && t.missing && <div className="row wrap">
          <input className="grow" type="password" autoComplete="off" placeholder={c.name+' API key'} aria-label={c.name+' API key'} value={keys[c.id]??''} onChange={e=>setKeys({...keys,[c.id]:e.target.value})}/>
          <button className="btn" disabled={!keys[c.id]||action.busy} onClick={check}>Save and test</button>
        </div>}
        <details><summary className="small">Setup instructions and actions</summary>
          {c.machineId && <p>Install <code>{c.program}</code> on {c.machineName} and make it available to the runner. {c.setup}. Check again after installation.</p>}
          {c.file && <code>{c.file}</code>}
          {t.tools.map(tool=><label className="check" key={tool.name}><input type="checkbox" checked={tool.on} onChange={e=>action.run(()=>api('POST','/tools/'+t.id+'/switch',{tool:tool.name,on:e.target.checked}))}/>{tool.name}</label>)}
        </details>
      </div>;
    })}
  </>;
}
