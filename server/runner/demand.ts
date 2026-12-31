import type { ToolCall, ToolSchema } from '@jxburros/ai-nugget';
import { validateToolArgs } from '@jxburros/ai-nugget/agent';
import type { Kit } from '../outside-tools.js';

export function descriptions(value: unknown) {
  return value === 'full' || value === 'demand' ? value : 'auto';
}

export function onDemand(kits: Kit[], choice: unknown, led: boolean) {
  if (!kits.length || led || choice === 'full') return false;
  return choice === 'demand' || kits.reduce((n,k) => n+JSON.stringify(k.schemas).length+k.instructions.length,0) > 12000;
}

export function directory(kits: Array<Pick<Kit,'schemas'>>): ToolSchema[] {
  const index = kits.flatMap(k => k.schemas.map(s => s.name+' — '+s.description.replace(/\s+/g,' ').slice(0,100)));
  return [{
    name: 'open_tools', description: 'Return descriptions, instructions and parameters for these added tools by name.\n'+index.join('\n'),
    parameters: {type:'object', properties:{names:{type:'array',items:{type:'string'}}},required:['names']},
  },{
    name:'use_tool', description:'Run one added tool by name with its arguments, whether or not it has been opened.',
    parameters:{type:'object',properties:{name:{type:'string'},arguments:{type:'object',properties:{}}},required:['name','arguments']},
  }];
}

function distance(a: string,b: string) {
  const d = Array.from({length:b.length+1},(_,i)=>i);
  for(const [i,x] of [...a.slice(0,64)].entries()){
    let prev=i;
    d[0]=i+1;
    for(let j=1;j<=b.length;j++){
      const old=d[j]!;
      d[j]=Math.min(old+1,d[j-1]!+1,prev+Number(x!==b[j-1]));
      prev=old;
    }
  }
  return d[b.length]!;
}

export function unknownName(kits:Kit[], name:string) {
  const near=kits.flatMap(k=>[...k.names.keys()]).sort((a,b)=>distance(name,a)-distance(name,b)).slice(0,3);
  return {ok:false,error:'Unknown added tool. Closest names: '+near.join(', ')};
}

export function validateAdded(kit: Kit, call: ToolCall) {
  const schema=kit.schemas.find(s=>s.name===call.name)!;
  return validateToolArgs({...schema,execute:()=>undefined},call);
}
