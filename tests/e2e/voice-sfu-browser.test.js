import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createServer} from 'node:http';
import pg from 'pg';
import {createBrowserHarness,createBackendFixture,PROFILE} from './browser-harness.js';
import {communityDatabase,people,clubSettings} from '../helpers/community-database.js';
import {VoiceStore} from '../../server/communication/VoiceStore.js';
import {VoiceService,livekitMedia} from '../../server/communication/VoiceService.js';
import {communicationHandler} from '../../server/communication/http.js';

const enabled=Boolean(process.env.LIT_COMMUNITY_TEST_DATABASE_URL&&process.env.LIT_TEST_LIVEKIT_URL);
const id=()=>crypto.randomUUID();

test('browser SFU: both clients receive audio and video, navigate and lose revoked access', {skip:enabled?false:'Requires loopback PostgreSQL and LiveKit fixture'},async t=>{
  const db=await communityDatabase({wiki:true,bots:true});
  const pool=new pg.Pool({connectionString:process.env.LIT_COMMUNITY_TEST_DATABASE_URL});
  const media=livekitMedia({url:process.env.LIT_TEST_LIVEKIT_URL,publicUrl:process.env.LIT_TEST_LIVEKIT_URL.replace('http','ws'),
    key:process.env.LIT_TEST_LIVEKIT_KEY||'devkey',secret:process.env.LIT_TEST_LIVEKIT_SECRET||'secret'});
  const voice=new VoiceService({store:new VoiceStore(pool),media});
  const room=id(),flood=id();
  const actors=people.slice(0,2).map((person,index)=>({...person,token:'browser-sfu-user-'+index}));
  await db.admin(async sql=>{
    await sql.query("insert into public.lit_conversations(id,conversation_type,title,created_by) values($1,'group','Редакция журнала',$2)",[room,actors[0].id]);
    for(const actor of actors)await sql.query("insert into public.lit_conversation_members(conversation_id,user_id) values($1,$2)",[room,actor.id]);
  });
  let handle;
  const server=createServer((request,response)=>handle(request,response));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const serviceURL='http://127.0.0.1:'+server.address().port;
  const harness=await createBrowserHarness({environment:{VITE_COMMUNICATION_URL:serviceURL}});
  t.after(async()=>{await harness.close();await new Promise(resolve=>server.close(resolve));await pool.end();await db.close();});
  handle=communicationHandler({origin:harness.baseURL,voice,authenticate:async token=>{
    const actor=actors.find(person=>person.token===token);
    if(!actor)throw Object.assign(new Error(),{code:'session'});
    return {id:actor.id,expiresAt:Date.now()+60_000};
  }});
  const fixtureFor=actor=>{
    const fixture=createBackendFixture({profile:PROFILE,posts:false});
    fixture.session={...fixture.session,access_token:actor.token,user:{id:actor.id}};
    fixture.tables.lit_profiles=actors.map(person=>({...PROFILE,...person,account_role:person.role,author_verified:person.role==='author'}));
    fixture.tables.lit_conversation_members=actors.map(person=>({conversation_id:room,user_id:person.id,role:'member'}));
    fixture.tables.lit_conversations=[{id:room,title:'Редакция журнала',conversation_type:'group',created_by:actors[0].id}];
    return fixture;
  };
  const clients=await Promise.all(actors.map((actor,index)=>harness.scenario(t,{path:'/#/messages',fixture:fixtureFor(actor),...(index?{viewport:{width:430,height:932}}:{})})));
  await clients[0].page.evaluate(()=>{
    // Use a reproducible browser-generated picture instead of the OS screen picker.
    navigator.mediaDevices.getDisplayMedia=async constraints=>{
      window.__shareAudioRequested=constraints.audio;
      const canvas=document.createElement('canvas');
      canvas.width=420;canvas.height=240;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#48426b';ctx.fillRect(0,0,420,240);
      const stream=canvas.captureStream(12);
      const track=stream.getVideoTracks()[0];
      track.requestFrame();
      let color=false;
      window.__screenFrames=window.setInterval(()=>{
        if(track.readyState!=='live'){window.clearInterval(window.__screenFrames);return;}
        ctx.fillStyle=color?'#48426b':'#354576';ctx.fillRect(0,0,420,240);color=!color;
      },90);
      return stream;
    };
  });
  for(const client of clients){
    await client.context.grantPermissions(['camera','microphone']);
    const call=client.page.locator('.page [data-action="start-call"][data-mode="video"]');
    await call.waitFor({timeout:15000});
    await call.click();
  }
  for(const {page,errors} of clients){
    try{
      await page.locator('.group-call-tile audio').waitFor({state:'attached',timeout:18000});
      await page.waitForFunction(()=>[...document.querySelectorAll('.group-call-tile video')].filter(video=>video.videoWidth>0).length===2&&
        document.querySelector('.group-call-tile audio')?.currentTime>0.1,null,{timeout:15000});
    }catch(error){throw new Error(error.message+' '+JSON.stringify(errors));}
  }
  assert.equal((await media.participants('group-'+room)).size,2);
  const a=clients[0].page,b=clients[1].page;
  if(process.env.FRAKTUM_COMMUNICATION_SCREENSHOTS==='1'){
    await fs.mkdir('docs/screenshots',{recursive:true});
    await a.screenshot({path:'docs/screenshots/communication-group-call.png',animations:'disabled'});
  }
  await a.getByRole('button',{name:'Экран',exact:true}).click();
  await b.getByText(/Камера включена · Экран/).waitFor();
  await b.waitForFunction(()=>[...document.querySelectorAll('.group-call-tile video')].some(video=>video.videoWidth===420),null,{timeout:15000});
  assert.equal(await a.evaluate(()=>window.__shareAudioRequested),false);
  await a.getByRole('button',{name:'Экран',exact:true}).click();
  await b.getByText(/Камера включена · Экран/).waitFor({state:'hidden'});
  await a.getByRole('button',{name:'Микрофон',exact:true}).click();
  await b.getByText('Микрофон выключен · Камера включена',{exact:true}).waitFor();
  await a.getByRole('button',{name:'Входящий звук',exact:true}).click();
  await b.getByText(/Входящий звук отключён/).waitFor();
  const audio=a.locator('.group-call-tile audio');
  assert.equal(await audio.evaluate(mediaElement=>mediaElement.muted),true);
  await a.getByRole('button',{name:'Входящий звук',exact:true}).click();
  await a.getByRole('slider',{name:'Громкость',exact:true}).fill('0.4');
  assert.equal(await audio.evaluate(mediaElement=>mediaElement.volume),0.4);
  assert.equal(await b.locator('.group-call-tile audio').evaluate(mediaElement=>mediaElement.volume),1);
  await a.getByRole('button',{name:'Развернуть',exact:true}).click();
  assert.equal(await a.locator('.group-call').getAttribute('data-mode'),'full');
  await a.getByRole('button',{name:'Свернуть',exact:true}).click();
  await a.evaluate(()=>{location.hash='/create';});
  await a.waitForURL('**/#/create');
  assert.equal(await a.locator('.group-call').getAttribute('data-mode'),'mini');
  assert.equal((await media.participants('group-'+room)).size,2);

  await db.admin(sql=>sql.query('delete from public.lit_conversation_members where conversation_id=$1 and user_id=$2',[room,actors[1].id]));
  await voice.reconcile();
  await b.locator('.group-call').waitFor({state:'detached'});
  assert.equal((await media.participants('group-'+room)).size,1);
  await assert.rejects(voice.join('group',room,{id:actors[1].id,expiresAt:Date.now()+60_000}),{code:'42501'});
  await a.getByRole('button',{name:'Покинуть',exact:true}).click();
  await a.locator('.group-call').waitFor({state:'detached'});

  await db.save(actors[0].id,flood,{...clubSettings('race-flood'),format:'flood'});
  const secret='f'.repeat(64);
  await db.rpc(actors[0].id,'flood_pass',['create',flood,{secret,uses:2,hours:2}]);
  await db.admin(async sql=>{
    await sql.query("insert into public.lit_profiles(id) select gen_random_uuid() from generate_series(1,98)");
    await sql.query(`insert into public.lit_community_members(community_id,user_id,role,status)
      select $1,id,'member','active' from public.lit_profiles where id<>all($2::uuid[])`,[flood,people.map(person=>person.id)]);
  });
  const contention=await Promise.allSettled(people.slice(1).map(async person=>{
    const connection=await pool.connect();
    try{
      await connection.query('begin');
      await connection.query("select set_config('request.jwt.claim.sub',$1,true)",[person.id]);
      await connection.query('set local role authenticated');
      const result=await connection.query("select public.lit_community_flood_pass('redeem',null,$1) result",[{secret}]);
      await connection.query('commit');
      return result.rows[0].result;
    }catch(error){await connection.query('rollback');throw error;}
    finally{connection.release();}
  }));
  assert.equal(contention.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(contention.find(result=>result.status==='rejected').reason.code,'PT409');
  assert.equal((await db.get(actors[0].id,flood)).members,100);
});
