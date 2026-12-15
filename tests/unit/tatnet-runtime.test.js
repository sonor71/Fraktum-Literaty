import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {storageSignedUrl,workAssetPath} from '../../src/editor/WorkAsset.js';
import {createRuntimeConfig} from '../../scripts/runtime-config.mjs';
import {supabaseAuthenticator} from '../../server/collaboration/auth.js';

const key='sb_publishable_test_key';
const endpoints={
  VITE_SUPABASE_URL:'https://api.example.test/tatnet/',
  VITE_SUPABASE_PUBLISHABLE_KEY:key,
  VITE_COLLABORATION_URL:'wss://collab.example.test/literary',
  VITE_COMMUNICATION_URL:'https://gateway.example.test',
  LIT_TATNET_LIVEKIT_URL:'wss://rtc.example.test'
};

test('TatNet gateway base paths and approved signed Storage URLs retain their scope',()=>{
  const base=createRuntimeConfig(endpoints).VITE_SUPABASE_URL;
  const object='/object/sign/lit-work-assets/owner/folder/a%20b.png?token=sample';
  const full=base+'/storage/v1'+object;
  assert.equal(storageSignedUrl(base,object),full);
  assert.equal(storageSignedUrl(base,'/storage/v1'+object),full);
  assert.equal(storageSignedUrl(base,full),full);
  assert.equal(workAssetPath(full),'owner/folder/a b.png');
  assert.throws(()=>storageSignedUrl(base,full.replace('api.example.test','elsewhere.example.test')));
  assert.throws(()=>storageSignedUrl(base,full.replace('lit-work-assets','lit-message-media')));
  assert.throws(()=>storageSignedUrl(base,full.replace('/tatnet','')));
  assert.throws(()=>createRuntimeConfig({...endpoints,VITE_SUPABASE_URL:'http://api.example.test'}),/requires HTTPS/);
});

test('collaboration and call services validate a session through the TatNet Auth gateway path',async t=>{
  const actor=crypto.randomUUID();
  let upstream;
  const server=createServer((request,response)=>{
    upstream={url:request.url,apiKey:request.headers.apikey,auth:request.headers.authorization};
    response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({id:actor}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const expires=Math.floor(Date.now()/1000)+60;
  const claims=Buffer.from(JSON.stringify({sub:actor,exp:expires})).toString('base64url');
  const token='header.'+claims+'.signature';
  const auth=supabaseAuthenticator({url:'http://127.0.0.1:'+server.address().port+'/tatnet/api/',key});
  assert.deepEqual(await auth(token),{id:actor,expiresAt:expires*1000});
  assert.deepEqual(upstream,{url:'/tatnet/api/auth/v1/user',apiKey:key,auth:'Bearer '+token});
  assert.throws(()=>supabaseAuthenticator({url:'https://api.example.test/tatnet?other=1',key}),/no credentials, query or fragment/);
});

test('TatNet Nginx and public runtime config list specific Supabase and media hosts without backend secrets',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'literary-tatnet-config-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const args=['scripts/infrastructure/configure-tatnet-web.mjs','--directory',directory];
  const run=environment=>promisify(execFile)(process.execPath,args,{env:{...endpoints,...environment}});
  await run({SUPABASE_SERVICE_ROLE_KEY:'server-only-value',DATABASE_URL:'server-dsn'});
  const [nginx,runtime]=await Promise.all(['site.conf','runtime-config.js'].map(name=>readFile(join(directory,name),'utf8')));
  for(const origin of ['https://api.example.test','wss://api.example.test','wss://collab.example.test',
    'https://gateway.example.test','https://rtc.example.test','wss://rtc.example.test'])assert.ok(nginx.includes(origin));
  assert.match(nginx,/Cache-Control no-store/);
  assert.match(runtime,/"VITE_RTC_INDEPENDENT":"true"/);
  assert.doesNotMatch(runtime,/server-only-value|server-dsn/);
  await assert.rejects(run({VITE_TURN_URL:'turns:rtc.example.test',VITE_TURN_USERNAME:'name',VITE_TURN_CREDENTIAL:'secret'}),
    /server-issued TURN credentials/);
  const claims=Buffer.from('{"role":"authenticated"}').toString('base64url');
  await assert.rejects(run({VITE_SUPABASE_PUBLISHABLE_KEY:'eyJ0eXAiOiJKV1QifQ.'+claims+'.signed'}),
    /must have the anon role/);
});
