import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { patchOf } from '../server/export.js';
import { checks, patterns } from './study-checks.js';

type Row = { id: number; agent_id: string; turn: number; kind: string; ts: number; content: any };
type Message = { source: number; role: string; content: string; tool_calls?: any[]; tool_call_id?: string; read?: any; media?: boolean };
const json = JSON.stringify;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const parse = (s: string) => { try { return JSON.parse(s); } catch { return null; } };
const user = (source: number, content: string): Message => ({ source, role: 'user', content });
const trimNote = json({ trimmed: true, note: 'This older tool result was removed to save context. Call the tool again if you need it.' });

/** Replay at the runner boundary. Messages are immutable here, even when the runner changed one in place. */
export function* replay(data: any, agent: any, index: number) {
  const rows: Row[] = data.transcript.filter((r: Row) => r.agent_id === agent.id);
  let history: Message[] = [], system = '', tools: any[] = [], mode = 'native', model = agent.model;
  let added: Row[] = [], start = 0, turn = -1, count = 0, current: any, lastReply: any;
  const legacy = !rows.some(r => r.kind === 'call');
  const changes = (data.activity ?? []).filter((a: any) => a.agent_name === agent.name && /trimmed|dropped|earlier turns|shortened/i.test(a.summary));
  let gap = legacy ? 'Older export. Request boundaries, tool IDs, retries and context changes are inferred.' : '';
  for (const row of rows) {
    const { kind, content: c, id } = row;
    if (turn !== row.turn) { turn = row.turn; count = 0; start = history.length; }
    if (kind === 'call' || (legacy && kind === 'reply')) {
      if (current) yield current;
      if (legacy) {
        while (changes.length && changes[0].ts <= row.ts) {
          const change = changes.shift();
          if (/trimmed/i.test(change.summary)) {
            history = history.map((m, i) => i < start && m.role === 'tool' && m.content.length > 1200
              ? { ...m, content: trimNote, read: undefined } : m);
          } else {
            history = [user(id, 'Earlier turns were dropped because the conversation no longer fit the model. Reread files as needed before acting; the board follows as far as there is room.'), ...history.slice(start)];
            start = 1;
          }
        }
      } else {
        mode = c.mode;
        model = c.model;
        if (history.length !== c.length) gap = 'Message count differs from the request.';
      }
      const messages = [{ source: rows.findLast(r => r.id <= id && r.kind === 'system')?.id, role: 'system', content: system }, ...history];
      current = { id: 'A'+(index+1)+'.T'+turn+'.C'+(++count), at: row.ts, turn, call: count, model, mode, tools,
        added, messages, source: id, request: legacy ? data.calls?.filter((a: any) => a.agentId === agent.id && a.turn === turn)[count-1]?.id : c.id,
        gaps: [gap, !system && 'Missing system prompt', c.signed && 'Provider state omitted', history.some(m => m.media) && 'Media represented by captions', agent.lead && 'Decision model prompt unavailable'].filter(Boolean) };
      added = [];
      if (!legacy) continue;
    }
    if (kind === 'reply') {
      if (!current) continue;
      current.reply = row;
      lastReply = c;
      if (!c.failed) {
        const native = mode === 'native' && c.calls?.length && !c.truncated;
        history.push({ source: id, role: 'assistant', content: c.text || (c.truncated ? '(response cut off)' : c.calls?.length ? '' : '(no content)'),
          ...(native ? { tool_calls: c.calls.map((t: any) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.raw || json(t.arguments) } })) } : {}) });
      }
      continue;
    }
    added.push(row);
    if (kind === 'system') {
      if (legacy && system && /brought back|recap/i.test(rows.find(r => r.id > id && r.kind === 'briefing')?.content ?? '')) history = [];
      system = c;
      mode = system.includes('Tool <name> returned:') ? 'promptJson' : 'native';
    } else if (kind === 'tools') tools = c;
    else if (kind === 'change') {
      if (c.action === 'restart') history = [];
      else if (c.action === 'drop turns') history = [user(id, c.content), ...history.slice(c.count)];
      else if (history[c.index]) history[c.index] = { ...history[c.index], source: id, content: c.content, read: undefined, media: false };
      else gap = 'Missing message for change '+id;
    } else if (kind === 'results') {
      if (current) current.results = row;
      for (const [i, t] of c.entries()) {
        const result = parse(t.result);
        let read;
        if (result?.ok && ['read_file','write_file'].includes(t.name)) {
          const content = t.name === 'read_file' ? result.content : lastReply?.calls?.[i]?.arguments?.content;
          if (typeof content === 'string') {
            const [from,to,total] = result.lines?.match(/\d+/g)?.map(Number) ?? [1,Infinity,Infinity];
            read = { path: result.path, revision: result.revision, from, to, total, chars: content.length, written: t.name === 'write_file' };
          }
        }
        history.push({ source: id, role: 'tool', tool_call_id: t.id, content: t.result, name: t.name, read } as Message);
      }
      if (current) { yield current; current = null; }
    } else history.push({ ...user(id,c), media: kind === 'notice' && /\[(picture|[a-z]+\/[^\]]+)\]$/.test(c) });
  }
  if (current) yield current;
}

export function prompt(call: any) {
  const messages = call.messages.map(({source, read, media, name, ...m}: any) => {
    if (call.mode === 'promptJson') return m.role === 'tool'
      ? { role: 'user', content: 'Tool '+name+' returned: '+m.content } : { role: m.role, content: m.content };
    return name ? { ...m, name } : m;
  });
  return { gaps: call.gaps, model: call.model, messages, tools: call.mode === 'native' ? call.tools : undefined };
}

function measure(stats: any, call: any) {
  stats.calls++;
  stats.toolChars += json(call.tools).length;
  for (const t of call.tools) stats.offered.add(t.name);
  const prior = [];
  for (const m of call.messages) {
    const r = m.read;
    if (!r) continue;
    if (!r.written) {
      const size = r.chars <= 4000 ? 'small' : r.chars <= 40000 ? 'medium' : 'large';
      stats[size] += r.chars;
      if (prior.some(p => p.path === r.path && p.revision === r.revision && p.from <= r.from && p.to >= r.to)) stats.repeats += r.chars;
    }
    prior.push(r);
  }
}

function stream(name: string) {
  if (/^(post_message|respond_to_post|private_message|finish_turn|send_private|global_post|send_private_message|post_to_global_board|pass_work|ask_decision)$/.test(name)) return 'public';
  if (/diary/.test(name)) return 'reflective';
  return /^(write_file|edit_file|move_file|delete_file|run_command|run_code)$/.test(name) ? 'code' : 'action';
}

// Render agent output literally, even when it contains Markdown or an unfinished code block.
function literal(text: string) {
  const fence = '~'.repeat(Array.from(text.matchAll(/^ *~+/gm)).reduce((n, m) => Math.max(n, m[0].trim().length + 1), 3));
  return fence+'\n'+text+'\n'+fence;
}

export async function study(data: any, out: string) {
  if (!Array.isArray(data.transcript) || !data.transcript.length) throw Error('Export Data and Transcripts together first.');
  const {run, agents} = data;
  const texts = path.join(out, 'texts');
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  fs.mkdirSync(texts, { mode: 0o700 });
  const save = (name: string, content: string) => fs.writeFileSync(path.join(out,name),content,{flag:'wx',mode:0o600});
  const hashes = new Set<string>();
  const keep = (text: string) => {
    const key = hash(text);
    if (!hashes.has(key)) save('texts/'+key, text);
    hashes.add(key);
    return { file:'texts/'+key, chars:text.length };
  };
  const active = ['diary','reportCards','sharedSpace','runCode','machine','privateMessages','leaders','globalBoard','fallback'].filter(k => run[k]);
  if (data.web) active.push('web');
  const md = ['# Run '+run.number+' '+(run.title ?? ''),new Date(run.startedAt).toISOString()+' · '+Math.round(run.activeMs/60000)+' min · '+(run.appVersion ? 'app '+run.appVersion : 'app version not recorded'),
    'Directive · '+run.directive, 'Outcome · '+(run.outcome ?? run.status),
    'Limits · '+run.callsUsed+'/'+run.limits.maxCalls+' calls, '+run.limits.maxMinutes+' min, '+run.limits.turnSteps+' steps per turn',
    ...(active.length ? ['Enabled · '+active.join(', ')] : [])];
  const records: any[] = [], measures = [], analysis = patterns(data);
  for (const [i,a] of agents.entries()) md.push('A'+(i+1)+' '+a.name+' · '+a.model+(a.movedTo ? ' → '+a.movedTo.model : '')+' · '+(a.instructions ? 'instructions v'+(a.agentVersion ?? '?') : 'no instructions')+' · '+a.turns+' turns, '+a.calls+' calls'+(a.standby?' · standby':'')+(data.leadership?.leaders?.some((l:any)=>l.name===a.name)?' · leader':''));
  for (const [index,agent] of agents.entries()) {
    const stats = { calls:0, toolChars:0, small:0, medium:0, large:0, repeats:0, offered:new Set<string>(), used:new Set<string>(), again:0, partial:0, refusedEdits:0, reopened:0 };
    const opened = new Set();
    for (const call of replay(data,agent,index)) {
      measure(stats,call);
      const base = { run:run.number, agent:agent.name, model:call.model, turn:call.turn, call:call.call, at:call.at };
      const add = (suffix:string, source:number, stream:string, kind:string, fields:object) => records.push({ ...base,id:call.id+'.'+suffix, source, stream, kind, ...fields });
      md.push('## '+call.id+' · '+agent.name+(call.gaps.length ? '\n\n'+call.gaps.join(' · '):''));
      for (const r of call.added) {
        const text = typeof r.content === 'string' ? r.content : json(r.content);
        const ref = keep(text);
        const summary = r.kind === 'results' ? r.content.map((t:any) => {
          const v=parse(t.result);
          return [v?.tool ?? t.name,v?.path,v?.revision,v?.lines,v?.ok===false?'refused':''].filter(Boolean).join(' ');
        }).join(', ') : r.kind;
        const posts = r !== call.added[0] ? [] : (data.inPrompt ?? []).filter((p:any)=>p.agentId===agent.id && p.kind==='post' && p.fromCall===call.request).map((p:any)=>'#'+p.ref);
        add('given'+r.id,r.id,'given',r.kind,{...ref,summary,posts});
        md.push('New · ['+summary+' #'+r.id+']('+ref.file+') · '+ref.chars+' characters '+posts.join(' '));
        if (['briefing','notice','update'].includes(r.kind) && text.length <= 1200) md.push(literal(text));
      }
      if (!call.reply) { md.push('No reply recorded for request '+call.source); continue; }
      const {id,content:c}=call.reply;
      if (c.failed || c.truncated) md.push('Cut off · '+(c.failed || 'output limit'));
      for (const kind of ['reasoning','text']) if (c[kind]) {
        add(kind,id,'private',kind,{text:c[kind],failed:c.failed,truncated:c.truncated});
        md.push('**'+kind+' #'+id+'**',literal(c[kind]));
      }
      for (const [i,t] of (c.calls ?? []).entries()) {
        const result = parse(call.results?.content[i]?.result);
        const name = t.name==='use_tool' ? result?.tool ?? t.name : t.name;
        stats.used.add(name);
        if (t.name==='read_file' && t.arguments?.again) stats.again++;
        if (result?.lines) stats.partial++;
        if (name==='edit_file' && result?.ok===false) stats.refusedEdits++;
        if (name==='open_tools' && Array.isArray(t.arguments?.names)) for (const n of t.arguments.names) { if(opened.has(n)) stats.reopened++; opened.add(n); }
        const raw = t.raw || (typeof t.arguments==='string' ? t.arguments : json(t.arguments ?? {}));
        const ref = keep(raw);
        const change = name==='write_file' && result?.ok && data.changes?.find((x:any)=>x.path===result.path && x.rev_after===result.revision && x.agent_name===agent.name);
        add('tool'+(i+1),id,stream(name),name,{...ref, text:raw.length<=2000 ? raw : undefined, called:t.name, refused:result?.ok===false, result:call.results?.id, executed:!!result });
        md.push('**'+name+' #'+id+'**'+(result?.ok===false?' (refused)':'')+' [arguments, '+raw.length+' characters]('+ref.file+')',literal(change ? patchOf(change) : raw));
      }
      analysis.observe(call,agent);
    }
    const req=(data.requests??[]).filter((r:any)=>r.agent_name===agent.name && r.prov_input!=null);
    const input=req.reduce((n:number,r:any)=>n+r.prov_input,0);
    const cached=req.reduce((n:number,r:any)=>n+(r.prov_cached??0),0);
    measures.push({agent:agent.name,...stats,offered:[...stats.offered],used:[...stats.used],unused:[...stats.offered].filter(n=>!stats.used.has(n)),
      estimatedReadTokens:Math.ceil((stats.small+stats.medium+stats.large)/4),estimatedRepeatTokens:Math.ceil(stats.repeats/4),estimatedToolTokens:Math.ceil(stats.toolChars/4),
      providerInput:req.length?input:null,providerCached:req.length?cached:null,cachedShare:input?cached/input:null,inputPerReportedCall:req.length?input/req.length:null});
  }
  if (data.cards?.length) md.push('## Report cards');
  for (const [i,card] of (data.cards??[]).entries()) {
    const id='card'+(i+1);
    records.push({id,run:run.number,source:card.id??i,stream:'reflective',kind:'report card',card});
    md.push('### '+id+' '+(card.agentName ?? card.name ?? ''), literal(json(card.answers ?? card,null,2)));
  }
  save('corpus.jsonl',records.map(r=>json(r)).join('\n')+'\n');
  const report = { measurements:measures, ...analysis.finish(), code:await checks(data) };
  save('analysis.json',json(report,null,2)+'\n');
  md.push('## Measurements', 'Estimated at four characters per token. Read counts include every subsequent request retaining the text. [Code checks, oddities and habits](analysis.json).',
    ...measures.map(m=>m.agent+' · '+m.calls+' calls · reads ~'+m.estimatedReadTokens+' tokens ('+m.estimatedRepeatTokens+' repeated) · tools ~'+m.estimatedToolTokens+' · reported input '+(m.providerInput??'unknown')+' · cached '+(m.providerCached??'unknown')));
  save('study.md',md.join('\n\n')+'\n');
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, dest, ...more]=process.argv.slice(2);
  if (!dest) throw Error('Supply run.json and a new output folder, or run.json prompt A1.T1.C1');
  const read = (p:string)=>JSON.parse(fs.readFileSync(p,'utf8'));
  const data=read(file);
  if (dest==='prompt') {
    const agent=Number(/^A(\d+)\./.exec(more[0])?.[1])-1;
    if (data.agents[agent]) for(const call of replay(data,data.agents[agent],agent)) if(call.id===more[0]) {
      process.stdout.write(json(prompt(call),null,2)+'\n');
      process.exitCode=0;
      break;
    }
    if (process.exitCode!==0) throw Error('Call not found');
  } else {
    const comparison=[];
    for(const [i,d] of [data,...more.map(read)].entries()) {
      const report=await study(d,more.length?path.join(dest,String(i+1)):dest);
      comparison.push({run:d.run.number,version:d.run.appVersion,agents:d.agents.map((a:any)=>({name:a.name,model:a.model,instructions:hash(a.instructions??'')})),habits:report.habits,measurements:report.measurements});
    }
    if (more.length) fs.writeFileSync(path.join(dest,'comparison.json'),json(comparison,null,2)+'\n',{flag:'wx',mode:0o600});
  }
}
