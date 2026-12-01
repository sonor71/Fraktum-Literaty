import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createTurnIssuer} from '../../server/communication/turn.js';
import {buildRtcConfiguration} from '../../src/webrtc-config.js';
import {createRuntimeConfig,parseEnvFile} from '../../scripts/runtime-config.mjs';

const execute=promisify(execFile);
test('dedicated deployments issue scoped short-lived TURN and have no foreign default STUN',async()=>{
  const secret='only-a-synthetic-turn-secret-for-unit-test';
  const now=100000;
  const issuer=createTurnIssuer({urls:'turns:rtc.fixture.test:5349?transport=tcp',secret,now:()=>now,
    permitted:async(call,actor)=>call==='correct-call'&&actor==='actor'});
  await assert.rejects(issuer('other-call',{id:'actor',expiresAt:170000}),{code:'42501'});
  const packet=await issuer('correct-call',{id:'actor',expiresAt:170000});
  assert.equal(packet.expires,170);
  assert.equal(packet.iceServers[0].username,'170:actor');
  assert.equal(packet.iceServers[0].credential,createHmac('sha1',secret).update('170:actor').digest('base64'));
  const config={VITE_RTC_INDEPENDENT:'true'};
  assert.deepEqual(buildRtcConfiguration(config).iceServers,[]);
  assert.deepEqual(buildRtcConfiguration(config,packet).iceServers,packet.iceServers);
  assert.throws(()=>createRuntimeConfig({...config,VITE_SUPABASE_URL:'http://127.0.0.1',
    VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_unit',VITE_TURN_URL:'turn:relay.test:3478',
    VITE_TURN_USERNAME:'never-public',VITE_TURN_CREDENTIAL:'never-public'}),/server-issued/);
});

test('instance configuration is private, stage is loopback-only and refresh retains secrets',async t=>{
  const root=await mkdtemp(join(tmpdir(),'literary-config-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const cli='scripts/infrastructure/configure.mjs';
  const args=[cli,'--directory',root,'--mode','staging','--rtc','ws://127.0.0.1:8788','--commit','a'.repeat(40),'--build','unit'];
  await assert.rejects(execute(process.execPath,[...args,'--site','http://example.test:8843']),/isolated/);
  await execute(process.execPath,[...args,'--site','http://127.0.0.1:8843']);
  const filename=join(root,'stack.env');
  const first=parseEnvFile(await readFile(filename,'utf8'));
  const runtime=await readFile(join(root,'public','runtime-config.js'),'utf8');
  assert.equal((await stat(filename)).mode&0o777,0o600);
  assert.match(runtime,/127\.0\.0\.1:8843/);
  for(const field of ['POSTGRES_PASSWORD','JWT_SECRET','SERVICE_ROLE_KEY','LIVEKIT_API_SECRET','TURN_SHARED_SECRET']){
    assert.ok(first[field]);
    assert.ok(!runtime.includes(first[field]),field+' was exposed');
  }
  await execute(process.execPath,[...args,'--site','http://127.0.0.1:8843','--refresh']);
  const second=parseEnvFile(await readFile(filename,'utf8'));
  assert.equal(second.JWT_SECRET,first.JWT_SECRET);
  assert.equal(second.BACKUP_INSTANCE,first.BACKUP_INSTANCE);
});
