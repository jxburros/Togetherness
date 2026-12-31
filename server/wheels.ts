import { createHash } from 'node:crypto';
import { InputError } from './providers.js';
import { MIN_AGE_DAYS } from './registries.js';

const dependencies: Record<string,string[]> = {
  networkx:[],simpy:[],numpy:[],scipy:['numpy'],pandas:['numpy','python-dateutil','six','tzdata','pytz'],
  matplotlib:['numpy','contourpy','cycler','fonttools','kiwisolver','packaging','pillow','pyparsing','python-dateutil','six'],
  pint:['flexcache','flexparser','platformdirs','typing-extensions'],pymupdf:[],
  pytest:['colorama','iniconfig','packaging','pluggy','pygments','exceptiongroup','tomli','typing-extensions'],
  tree_sitter:[], opencv:['numpy'],
};
const names:Record<string,string>={opencv:'opencv-python-headless',tree_sitter:'tree-sitter'};
const limit=64*1024*1024;
export const wheelEntries=Object.keys(dependencies);

export function compatibleWheel(filename:string,tags:Set<string>) {
  if(!/^[a-z0-9_+.-]+\.whl$/i.test(filename)) return false;
  const fields=filename.slice(0,-4).split('-');
  if(fields.length<5) return false;
  const [py,abi,platform]=fields.slice(-3);
  return py!.split('.').some(p=>abi!.split('.').some(a=>platform!.split('.').some(s=>tags.has([p,a,s].join('-')))));
}

/** Only prebuilt wheels from the project index. No package is imported or built on the host. */
export async function prepareWheels(ids:string[],tags:string[],get:typeof fetch=fetch){
  const supported=new Set(tags.slice(0,4000));
  const packages=new Set<string>();
  for(const id of ids){
    if(!Object.hasOwn(dependencies,id)) throw new InputError('No automatic wheel setup for '+id+'.');
    packages.add(names[id]??id);
    for(const dep of dependencies[id]!) packages.add(dep);
  }
  async function download(url:string,max:number){
    const response=await get(url,{redirect:'error',signal:AbortSignal.timeout(90000)});
    if(!response.ok||!response.body||Number(response.headers.get('content-length'))>max) throw new InputError('Could not read '+new URL(url).hostname+' within the size limit.');
    const chunks:Buffer[]=[];
    let size=0;
    for await(const chunk of response.body){
      if((size+=chunk.length)>max) throw new InputError('Package exceeds the transfer limit.');
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  const files=[];
  let total=0;
  for (const name of packages){
    const index=JSON.parse((await download('https://pypi.org/pypi/'+name+'/json',32*1024*1024)).toString());
    const versions=Object.keys(index.releases).filter(v=>/^\d+(\.\d+){1,3}$/.test(v)).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
    let selected;
    for(const version of versions){
      selected=index.releases[version].find((f:any)=>!f.yanked && f.size<=limit && f.packagetype==='bdist_wheel' &&
        Date.now()-Date.parse(f.upload_time_iso_8601)>=MIN_AGE_DAYS*86400000 && compatibleWheel(f.filename,supported));
      if(selected) break;
    }
    if(!selected) throw new InputError('No compatible wheel under 64 MB for '+name+'. Install it offline on the machine.');
    const url=new URL(selected.url);
    if(url.origin!=='https://files.pythonhosted.org'||url.username||url.password) throw new InputError('Unexpected package source.');
    const bytes=await download(url.href,limit);
    if(createHash('sha256').update(bytes).digest('hex')!==selected.digests.sha256) throw new InputError('Checksum mismatch for '+name+'.');
    if((total+=bytes.length)>384*1024*1024) throw new InputError('Prepare fewer packages at once.');
    files.push({path:'wheels/'+selected.filename,bytes:bytes.length,hash:selected.digests.sha256 as string,read:()=>bytes});
  }
  return files;
}
