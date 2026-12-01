import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';

const buckets=new Set(['lit-avatars','lit-banners','lit-work-assets','lit-post-media','lit-community-media','lit-wiki-media']);
const supported=new Set(['image/png','image/jpeg','image/webp','image/gif','image/avif','video/mp4','video/webm','audio/mpeg','audio/ogg','audio/webm','application/pdf']);
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

function endpoint(settings){
  const origin=new URL(settings.url);
  if(origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/'||
     (origin.protocol!=='https:'&&!(origin.protocol==='http:'&&['127.0.0.1','localhost'].includes(origin.hostname)))){
    throw new Error('Storage endpoint must be a trusted HTTPS origin or loopback fixture');
  }
  if(!settings.key)throw new Error('Missing private Storage API credential');
  return {...settings,url:origin.origin};
}
function itemPath(item){
  if(!buckets.has(item.bucket)||typeof item.name!=='string'||item.name.length>1024||item.name.split('/').some(part=>!part||part==='.'||part==='..'||/[\\\x00-\x1f\x7f]/.test(part))||
     !supported.has(item.type)||!Number.isSafeInteger(item.bytes)||item.bytes<1||item.bytes>52_428_800||!(/^[a-f0-9]{64}$/.test(item.sha256))){
    throw new Error('Unsupported or invalid Literary object manifest entry');
  }
  return [item.bucket,...item.name.split('/')].map(encodeURIComponent).join('/');
}
function request(store,path,options={}){
  return fetch(store.url+path,{
    ...options,
    headers:{apikey:store.key,Authorization:'Bearer '+store.key,...options.headers},
    redirect:'error',signal:AbortSignal.timeout(90_000)
  });
}
async function objectBytes(store,path,item,mayBeAbsent=false){
  const response=await request(store,'/storage/v1/object/authenticated/'+path);
  if(!response.ok){
    if(mayBeAbsent){
      if(response.status===404){await response.body?.cancel();return null;}
      if(response.status===400){
        const body=await response.json().catch(()=>({}));
        if(body.error==='not_found'||body.error==='Object not found'||body.statusCode==='404')return null;
      }
    }
    await response.body?.cancel();
    throw new Error('Storage read failed: '+response.status);
  }
  let size=0;
  const blocks=[];
  for await(const block of response.body){
    size+=block.length;
    if(size>item.bytes)throw new Error('Object exceeds reviewed byte count');
    blocks.push(block);
  }
  const bytes=Buffer.concat(blocks);
  const type=response.headers.get('content-type')?.split(';')[0];
  if(bytes.length!==item.bytes||sha256(bytes)!==item.sha256||type!==item.type){
    throw new Error('Object bytes or MIME differ from the approved manifest');
  }
  return bytes;
}

async function main(){
  const {values}=parseArgs({options:{manifest:{type:'string'},apply:{type:'boolean'}}});
  if(!values.manifest)throw new Error('Provide --manifest approved-files.json');
  const source=endpoint({url:process.env.LIT_SOURCE_STORAGE_URL,key:process.env.LIT_SOURCE_STORAGE_KEY});
  const target=endpoint({url:process.env.LIT_TARGET_STORAGE_URL,key:process.env.LIT_TARGET_STORAGE_KEY});
  if(source.url===target.url||process.env.LIT_TARGET_STORAGE_CONFIRM!==target.url)throw new Error('Confirm the exact separate Storage target origin');
  const objects=JSON.parse(await readFile(values.manifest,'utf8'));
  if(!Array.isArray(objects))throw new Error('Expected file manifest array');
  const paths=objects.map(itemPath);
  if(new Set(paths).size!==paths.length)throw new Error('Duplicate object path');
  for(const name of new Set(objects.map(item=>item.bucket))){
    const [from,to]=await Promise.all([source,target].map(async side=>{
      const response=await request(side,'/storage/v1/bucket/'+name);
      if(!response.ok)throw new Error('Export and import buckets must already exist');
      return response.json();
    }));
    if(from.public!==to.public||(!['lit-avatars','lit-banners'].includes(name)&&to.public))throw new Error('Bucket visibility must match and private media must stay private');
  }
  if(values.apply){
    for(const [index,item] of objects.entries()){
      const path=paths[index];
      try{
        const bytes=await objectBytes(source,path,item);
        if(await objectBytes(target,path,item,true))continue;
        const result=await request(target,'/storage/v1/object/'+path,{
          method:'POST',headers:{'Content-Type':item.type,'x-upsert':'false'},body:bytes
        });
        if(!result.ok)throw new Error('Storage write failed: '+result.status);
        await result.body?.cancel();
        await objectBytes(target,path,item);
      }catch(error){throw new Error('Object '+(index+1)+': '+error.message);}
    }
  }
  console.log(JSON.stringify({mode:values.apply?'verified':'dry-run',objects:objects.length,bytes:objects.reduce((n,item)=>n+item.bytes,0)}));
}
main().catch(error=>{
  console.error(error.message);
  process.exitCode=1;
});
