import { spawnSync } from 'node:child_process';
import { diffLines } from 'diff';
import { work } from '../server/code.js';

export function patterns(data:any) {
  const oddities:any[]=[], habits:any[]=[], previous=new Map(), phrases=new Map<string,any[]>();
  function observe(call:any,agent:any) {
    const c=call.reply.content;
    const prior=previous.get(agent.id);
    const actions=(c.calls??[]).map((t:any)=>t.name);
    const flag=(kind:string,quote:string)=>{
      const source=call.messages.find((m:any)=>m.content?.includes(quote))?.source;
      oddities.push({id:call.id,kind,quote,prompted:!!source,source});
    };
    const profile=prior?.profile??{agent:agent.name,steps:{},starts:[],ends:[],sequences:{},afterErrors:[],answers:[],asks:[],objects:[],rewrites:[],edits:[],changesOfPosition:[]};
    if(!prior) habits.push(profile);
    profile.steps[call.turn]=(profile.steps[call.turn]??0)+1;
    if(!prior||prior.turn!==call.turn) profile.starts.push({id:call.id,actions});
    if(prior?.error) profile.afterErrors.push({id:call.id,actions});
    let last=prior?.last, lastName=prior?.lastName,error=false;
    for(const [i,t] of (c.calls??[]).entries()) {
      const spec=call.tools.find((s:any)=>s.name===t.name);
      const args=t.arguments??{};
      const raw=t.raw||JSON.stringify(args);
      try { JSON.parse(raw); } catch { flag('malformed arguments',raw); }
      if(!spec) flag('unknown tool',t.name);
      else if(spec.parameters?.properties && spec.parameters.additionalProperties!==true && typeof args==='object')
        for(const k of Object.keys(args)) if(!Object.hasOwn(spec.parameters.properties,k)) flag('unlisted parameter',k);
      if(t.name+raw===last) flag('repeated call',raw);
      if(lastName) (profile.sequences[lastName+' → '+t.name]??=[]).push(call.id);
      last=t.name+raw;lastName=t.name;
      if(t.name==='finish_turn') profile.ends.push({id:call.id,action:args.action});
      if(args.reply_to) profile.answers.push({id:call.id,to:(data.posts??[]).filter((p:any)=>[args.reply_to].flat().includes(p.id)).map((p:any)=>p.author)});
      if(args.ask) profile.asks.push(call.id);
      if(args.action==='object_to_handoff') profile.objects.push(call.id);
      if(t.name==='edit_file') profile.edits.push({id:call.id,chars:raw.length});
      if(t.name==='write_file') profile.rewrites.push(call.id);
      try { if(JSON.parse(call.results.content[i].result).ok===false) error=true; } catch {}
    }
    previous.set(agent.id,{profile,last,lastName,error,turn:call.turn});
    for(const text of [c.reasoning,c.text,...(c.calls??[]).flatMap((t:any)=>[t.arguments?.body,t.arguments?.note,t.arguments?.handoff])]) {
      if(typeof text!=='string') continue;
      if((text.match(/^\s*\x60{3}/gm)?.length??0)%2) flag('open fence',text.slice(text.lastIndexOf('\x60\x60\x60')));
      for(const m of text.matchAll(/<\|[^|\n]{1,60}\|>|�|[\p{Script=Han}\p{Script=Cyrillic}\p{Script=Arabic}]{2,}/gu)) flag('possible script change or stray token',m[0]);
      const passages=new Set();
      for(const m of text.matchAll(/[^\n.!?]{28,}/g)) { if(passages.has(m[0])) flag('repeated passage',m[0]); passages.add(m[0]); }
      if(/\b(tested|fixed)\b/i.test(text)&&!(data.codeRuns??[]).some((r:any)=>r.agent_name===agent.name&&r.ts<=call.at)&&!call.messages.some((m:any)=>['check_code','run_code','run_command'].includes(m.name))) flag('claim without a visible check',text);
      if(/changed my mind|on second thought|i take that back/i.test(text)) profile.changesOfPosition.push(call.id);
      const words=[...text.matchAll(/[\p{L}']+/gu)];
      for(let i=0;i<words.length;i++) for(const size of [1,3]) {
        if(!words[i+size-1]) continue;
        const quote=text.slice(words[i].index,words[i+size-1].index!+words[i+size-1][0].length);
        if(quote.length<6||quote.length>80) continue;
        const list=phrases.get(quote)??[];
        if(list.at(-1)?.id!==call.id) list.push({id:call.id,agent:agent.name,at:call.at,request:call.request,source:call.messages.find((m:any)=>m.content?.includes(quote))?.source});
        phrases.set(quote,list);
      }
    }
  }
  function finish(){
    for(const [quote,list] of phrases){
      if(list.length<2) continue;
      list.sort((a,b)=>a.at-b.at);
      const first=list[0], next=list.find(x=>x.agent!==first.agent);
      if(!next&&list.length>=3) oddities.push({kind:'signature candidate',quote,...first,count:list.length,prompted:!!first.source});
      if(next) {
        const post=data.posts?.find((p:any)=>p.author===first.agent&&p.body.includes(quote));
        const agent=data.agents.find((a:any)=>a.name===next.agent);
        const visible=!!post&&!!data.inPrompt?.some((p:any)=>p.agentId===agent.id&&p.kind==='post'&&p.level==='full'&&Number(p.ref)===post.id&&p.fromCall<=next.request&&(!p.untilCall||p.untilCall>next.request));
        oddities.push({kind:'shared phrase',quote,first:first.id,...next,prompted:!!next.source,visiblePost:visible?post.id:null});
      }
    }
    return {oddities,habits};
  }
  return {observe,finish};
}

/** Virtual filenames only. No file from the export is opened, imported or executed. */
export async function checks(data:any){
  const files=new Map<string,string>(), owners=new Map<string,string[]>(), replaced:any[]=[], turns:any[]=[];
  const changes=data.changes??[];
  const boundaries=data.transcript.filter((r:any)=>r.kind==='results').map((r:any)=>({ts:r.ts,id:r.id,agent:r.agent_id,turn:r.turn}));
  const ends=boundaries.filter((b:any,i:number)=>!boundaries.slice(i+1).some((n:any)=>n.turn===b.turn&&n.agent===b.agent));
  let index=0;
  for(const end of [...ends,{ts:Infinity,id:'final'}]){
    const changed=new Set<string>();
    while(index<changes.length&&changes[index].ts<=end.ts){
      const c=changes[index++], name=c.path, after=c.op==='delete'?'':c.after;
      const old=files.get(name)??c.before??'';
      const before=owners.get(name)??[];
      let off=0;
      const now=[];
      for(const part of diffLines(old,after,{maxEditLength:4000})??[{removed:true,count:before.length},{added:true,count:after.split('\n').length}]){
        for(let i=0;i<part.count;i++){
          if(part.added) now.push(c.agent_name);
          else {
            const author=before[off++]??'pre-existing';
            if(!part.removed) now.push(author);
            else if(author!==c.agent_name) replaced.push({path:name,author,by:c.agent_name,change:c.id});
          }
        }
      }
      owners.set(name,now);
      if(c.op==='delete') files.delete(name); else files.set(name,after);
      changed.add(name);
    }
    if(!changed.size) continue;
    const only=[...files.keys()].filter(p=>/\.(?:[cm]?[jt]sx?|json)$/i.test(p));
    const result:any=only.length?await work({kind:'check',only,files:[...files].map(([path,content])=>({path,content})),libraries:{dir:'',listed:{},types:{},packages:{}}},new AbortController().signal):{problems:[]};
    const notChecked=[];
    for(const [name,text] of files) if(!only.includes(name)){
      if(!name.endsWith('.py')) {notChecked.push(name);continue;}
      const py=spawnSync('python',['-I','-S','-B','-c','import ast,sys; ast.parse(sys.stdin.buffer.read())'],{input:text,timeout:3000,encoding:'utf8',windowsHide:true});
      if(py.error||py.status===null) notChecked.push(name);
      else if(py.status) result.problems.push({path:name,message:py.stderr.trim()});
    }
    turns.push({source:end.id,turn:end.turn,agent:end.agent,notChecked,...result});
  }
  return {scope:'Recorded changes only. Missing files and packages may be outside the export. Line attribution uses exact matches.',turns,
    survival:[...owners].map(([path,lines])=>({path,lines:Object.fromEntries([...new Set(lines)].map(a=>[a,lines.filter(x=>x===a).length]))})),replaced};
}
