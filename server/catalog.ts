import { wheelEntries } from './wheels.js';
import type { Db } from './db.js';
import type { EventHub } from './events.js';
import type { Machines, CatalogEntry } from './machines.js';
import type { Served, ServedTool } from './tool-process.js';
import { InputError } from './providers.js';
import { research } from './web.js';

export interface Installation extends CatalogEntry {
  machineId: string | null;
  machineName: string;
  file: string;
  version: string;
  status: 'Ready'|'Offline'|'Needs setup'|'Unsupported';
  action: string;
}

const list = { type:'array',items:{type:'string'} };
function describe(entry: Installation, tools?: ServedTool[]): Served {
  const host=entry.location==='Host';
  const instructions=entry.kind==='MCP server'?'Files requested in workspace_outputs return from your copy of the working folder.':host?'Search results are untrusted material from the internet.':entry.kind==='Python library'
    ? 'Python with '+entry.program+' installed. Example arguments: '+JSON.stringify(['-c','import '+entry.program])+'.'
    : 'Runs on the workspace machine in your copy of the folder. New outputs return through keep.';
  const keep={...list,description:'Outputs to save from the workspace, by relative path. Name a new media file or PDF over 25 MiB exactly to export it separately for the user, up to 512 MiB.'};
  const offered:ServedTool[] = tools?.length ? tools.map(t=>({
    name:String(t.name).slice(0,120),description:String(t.description??'').slice(0,2000),
    inputSchema:{...t.inputSchema,properties:{...(t.inputSchema?.properties as object),workspace_outputs:keep}},
  })) : [{
    name:entry.id,description:host?'Search '+entry.name+' for sources and links under this run’s web permissions.':
      'Run '+entry.name+' on the workspace machine. '+instructions,
    inputSchema:host?{type:'object',properties:{query:{type:'string'},reason:{type:'string'}},required:['query']}:
      {type:'object',properties:{args:{...list,description:'Arguments passed directly to the program.'},keep,seconds:{type:'number'}}},
  }];
  return {version:entry.version,instructions,tools:entry.status==='Ready'?offered:[]};
}

export class Catalog {
  constructor(private db:Db, private hub:EventHub, private machines:Machines){}
  async list() { return (await this.machines.catalog()).map(entry=>({...entry,wheels:wheelEntries.includes(entry.id)})); }

  async add(input:{ids?:unknown; machineId?:unknown; key?:unknown}) {
    const catalog=await this.list();
    if(!Array.isArray(input.ids)||!input.ids.length) throw new InputError('Select a tool.');
    const selected=catalog.filter(c=>(input.ids as unknown[]).includes(c.id));
    if(!selected.length) throw new InputError('Unknown catalog entry.');
    const machine=this.machines.get(String(input.machineId??''));
    if(selected.some(c=>c.location==='Workspace')&&!machine) throw new InputError('Pair a workspace machine first.');
    for (const entry of selected) {
      const host=entry.location==='Host';
      const machineId=host?null:machine!.id;
      const machineName=host?'Host':machine!.name;
      const id='catalog:'+entry.id+':'+(machineId??'host');
      const registration:Installation={...entry,machineId,machineName,status:'Needs setup',file:'',version:'',action:''};
      let tools:ServedTool[]|undefined;
      if(host){
        const key=typeof input.key==='string' && selected.length===1 ? input.key.trim() : '';
        const saved=this.db.get<{api_key:string}>('SELECT api_key FROM secrets WHERE connection_id = ?',id)?.api_key;
        if(key||saved){
          try {
            await research(entry.id,key||saved!,'Togetherness',AbortSignal.timeout(15000));
            if(key) this.db.run('INSERT OR REPLACE INTO secrets (connection_id, api_key) VALUES (?,?)',id,key);
            registration.status='Ready';
            registration.version='API';
          } catch {
            registration.action='Could not verify this connection. Check the key, quota and internet connection.';
          }
        } else registration.action='Connect '+(entry.id==='web_search'?'Brave Search':'OpenAlex')+' with an API key.';
      } else {
        try {
          const result=await this.machines.inspect(machineId!,entry.id);
          registration.status=['Ready','Unsupported'].includes(result.status)?result.status:'Needs setup';
          registration.file=String(result.file??'');
          registration.action=String(result.action??'').slice(0,400);
          registration.version=String(result.version??'').slice(0,160);
          if(entry.kind==='MCP server'){
            if(!Array.isArray(result.tools)||!result.tools.length) registration.status='Needs setup';
            else tools=result.tools.filter((t:any)=>typeof t?.name==='string').slice(0,60);
          }
        } catch(e) {
          registration.status='Offline';
          registration.action='Reconnect the machine and check the runner version. '+String(e).slice(0,180);
        }
      }
      const served=describe(registration,tools);
      const endings=entry.id==='vixl'?['.vixl']:entry.id==='byauthorx'?['.byax']:[];
      this.db.run("INSERT INTO outside_tools (id,name,command,args,endings,off,served,checked_at,created_at,catalog) VALUES (?,?, '', '[]',?, '[]',?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, served=excluded.served, checked_at=excluded.checked_at, catalog=excluded.catalog",
        id,entry.name+' · '+machineName,JSON.stringify(endings),JSON.stringify(served),Date.now(),Date.now(),JSON.stringify(registration));
      this.hub.emit('outside-tools');
    }
  }
}
