import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseEnvFile} from '../../scripts/runtime-config.mjs';

const directory=process.env.LIT_DEPLOY_DIR;
assert.ok(directory);
const config=parseEnvFile(await readFile(directory+'/stack.env','utf8'));
assert.equal(config.DEPLOY_MODE,'staging');
const site=new URL(config.SITE_URL);
assert.equal(site.hostname,'127.0.0.1');

// Use a bucket specific to this synthetic rehearsal. Credentials stay in the local process.
const bucket='lit-fixture-'+Date.now();
const file=bucket+'/document/cover.png';
const storage=(path,{method='GET',key=config.SERVICE_ROLE_KEY,body,type='application/json'}={})=>
  fetch(site.origin+'/storage/v1/'+path,{method,headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':type},
    body,signal:AbortSignal.timeout(8000),redirect:'error'});
const created=await storage('bucket',{method:'POST',
  body:JSON.stringify({name:bucket,id:bucket,public:false,file_size_limit:1048576,allowed_mime_types:['image/png']})});
assert.ok(created.ok,'Private bucket creation status '+created.status);
const png=await readFile(new URL('../../public/icons/icon-192.png',import.meta.url));
const sent=await storage('object/'+file,{method:'POST',body:png,type:'image/png'});
assert.ok(sent.ok,'PNG upload status '+sent.status);
const wrong=await storage('object/'+bucket+'/document/other.txt',{method:'POST',body:'Wrong MIME',type:'text/plain'});
assert.ok(!wrong.ok,'MIME policy rejected a plain text upload');
const publicObject=await fetch(site.origin+'/storage/v1/object/public/'+file,{signal:AbortSignal.timeout(8000)});
assert.ok(!publicObject.ok,'The public file route blocked access to a private object');
const privateObject=await storage('object/authenticated/'+file,{key:config.ANON_KEY});
assert.ok(!privateObject.ok,'The anonymous API key cannot read a private object');
const sign=await storage('object/sign/'+file,{method:'POST',body:JSON.stringify({expiresIn:30})});
assert.ok(sign.ok,'Signed URL status '+sign.status);
const packet=await sign.json();
const signedPath=packet.signedURL||packet.signedUrl;
assert.ok(signedPath,'Expected a short-lived URL');
const signedURL=new URL(signedPath.startsWith('/object/')?'/storage/v1'+signedPath:signedPath,site);
assert.equal(signedURL.origin,site.origin);
const retrieved=await fetch(signedURL,{signal:AbortSignal.timeout(8000),redirect:'error'});
assert.ok(retrieved.ok,'Signed object status '+retrieved.status);
assert.deepEqual(Buffer.from(await retrieved.arrayBuffer()),png);
assert.match(retrieved.headers.get('cache-control')||'',/no-store/);
console.log('Storage: private bucket, binary equality, MIME and signed access passed');

const socketUrl=new URL('/realtime/v1/websocket',site);
socketUrl.protocol='ws:';
socketUrl.search=new URLSearchParams({apikey:config.ANON_KEY,vsn:'1.0.0'}).toString();
await new Promise((resolve,reject)=>{
  const socket=new WebSocket(socketUrl);
  const timeout=setTimeout(()=>{socket.close();reject(new Error('Realtime WebSocket timed out'));},8000);
  socket.addEventListener('open',()=>socket.send(JSON.stringify({
    topic:'realtime:fixture',event:'phx_join',payload:{config:{broadcast:{self:true}}},ref:'1'
  })));
  socket.addEventListener('message',event=>{
    const packet=JSON.parse(event.data);
    if(packet.event!=='phx_reply'||packet.ref!=='1')return;
    clearTimeout(timeout);
    socket.close(1000);
    if(packet.payload.status==='ok')resolve();
    else reject(new Error('Realtime rejected the fixture channel'));
  });
  socket.addEventListener('error',()=>{
    clearTimeout(timeout);
    reject(new Error('Realtime WebSocket failed'));
  });
});
console.log('Realtime: WebSocket through Nginx joined a synthetic channel');
