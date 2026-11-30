import test from 'node:test';
import assert from 'node:assert/strict';
import {communityDatabase,clubSettings,people,legacyClub} from '../helpers/community-database.js';

const [owner,reader,outsider]=people.map(person=>person.id);
const denied=error=>error.code==='42501';
const id=()=>crypto.randomUUID();
let db;
test.before(async()=>{db=await communityDatabase({wiki:true,bots:true});});
test.after(async()=>{await db?.close();});

test('formats preserve old clubs and enforce invitation capacity, author badge and publication rules',async()=>{
  const flood=id(),community=id(),fandom=id(),secret='a'.repeat(64),nextCode='c'.repeat(64);
  assert.equal((await db.get(reader,legacyClub)).format,'community');
  await assert.rejects(db.save(reader,id(),{...clubSettings('false-author'),author_space:true}),denied);
  await db.admin(sql=>sql.query('update public.lit_profiles set author_verified=true where id=$1',[reader]));
  await assert.rejects(db.save(reader,id(),{...clubSettings('false-author'),author_space:true}),denied);
  await db.admin(sql=>sql.query('update public.lit_profiles set author_verified=false where id=$1',[reader]));
  await db.admin(sql=>sql.query('update public.lit_profiles set author_verified=true where id=$1',[owner]));
  await db.save(owner,flood,{...clubSettings('quiet-flood'),format:'flood',author_space:true});
  await db.save(owner,community,{...clubSettings('author-page'),format:'community'});
  await db.save(reader,fandom,{...clubSettings('reader-fandom'),format:'fandom'});
  assert.equal((await db.get(owner,flood)).access,'private');
  assert.equal((await db.get(owner,flood)).author_space,true);
  assert.deepEqual(await db.rpc(reader,'spaces',['all','','','new',0,'flood','all']),[]);
  assert.equal((await db.rpc(owner,'spaces',['all','','','new',0,'flood','author']))[0].id,flood);
  assert.deepEqual(await db.rpc(owner,'spaces',['all','','','new',0,'flood','user']),[]);
  await assert.rejects(db.save(owner,flood,{...clubSettings('quiet-flood'),create:false,format:'fandom'}),{code:'22023'});
  await assert.rejects(db.get(reader,flood),denied);
  await assert.rejects(db.member(reader,flood,'join'),denied);
  await db.rpc(owner,'flood_pass',['create',flood,{secret,uses:1,hours:1}]);
  await db.rpc(reader,'flood_pass',['redeem',null,{secret}]);
  await db.rpc(reader,'flood_pass',['redeem',null,{secret}]);
  await assert.rejects(db.rpc(outsider,'flood_pass',['redeem',null,{secret}]),denied);
  const revokedCode='d'.repeat(64);
  const revoked=await db.rpc(owner,'flood_pass',['create',flood,{secret:revokedCode,uses:1,hours:1}]);
  await db.rpc(owner,'flood_pass',['revoke',flood,{id:revoked.id}]);
  await assert.rejects(db.rpc(outsider,'flood_pass',['redeem',null,{secret:revokedCode}]),denied);
  await db.admin(async sql=>{
    for(let i=0;i<98;i++){
      const uid=id();
      await sql.query('insert into public.lit_profiles(id) values($1)',[uid]);
      await sql.query("insert into public.lit_community_members(community_id,user_id,role,status) values($1,$2,'member','active')",[flood,uid]);
    }
  });
  assert.equal((await db.get(owner,flood)).members,100);
  await db.member(owner,flood,'invite',outsider);
  await assert.rejects(db.member(outsider,flood,'accept'),{code:'PT409'});
  await db.rpc(owner,'flood_pass',['create',flood,{secret:nextCode,uses:2,hours:2}]);
  await assert.rejects(db.rpc(outsider,'flood_pass',['redeem',null,{secret:nextCode}]),{code:'PT409'});
  assert.equal((await db.rpc(owner,'flood_pass',['list',flood,{}]))[0].uses,0);

  await db.member(reader,community,'join');
  const post={id:id(),section:'feed',type:'post',body:'Новый пост'};
  await assert.rejects(db.act(reader,community,'feed','create',post),denied);
  await db.act(owner,community,'feed','create',post);
  await db.act(reader,community,'feed','reply',{id:id(),entry:post.id,body:'Обсудим'});
  await db.member(outsider,fandom,'join');
  await db.act(outsider,fandom,'feed','create',{...post,id:id()});
  assert.equal((await db.read(outsider,fandom,'feed')).items.length,1);
});

test('voice seats limit admission and track permissions independently of text chat',async()=>{
  const flood=id(),channel=id(),group=id();
  await db.acting(owner,async sql=>{
    await sql.query("insert into public.lit_conversations(id,conversation_type,title,created_by) values($1,'group','Клуб',$2)",[group,owner]);
    await sql.query("insert into public.lit_conversation_members(conversation_id,user_id) values($1,$2)",[group,owner]);
  });
  await assert.rejects(db.acting(reader,sql=>sql.query("insert into public.lit_conversation_members(conversation_id,user_id) values($1,$2)",[group,reader])),denied);
  await assert.rejects(db.acting(owner,sql=>sql.query("update public.lit_conversation_members set role='owner' where conversation_id=$1",[group])),denied);
  await db.acting(owner,sql=>sql.query("update public.lit_conversation_members set sounds_enabled=false where conversation_id=$1 and user_id=$2",[group,owner]));
  await db.save(owner,flood,{...clubSettings('quiet-voice'),format:'flood'});
  await db.rpc(owner,'voice',[flood,'save',{id:channel,title:'Читаем вслух',create:true,read_roles:['owner','member']}]);
  const reserve=(actor)=>db.admin(sql=>sql.query("select lit_private.voice_reserve('voice',$1,$2,now()+interval '1 hour') ticket",[channel,actor]));
  const seat=(await reserve(owner)).rows[0].ticket;
  assert.equal((await reserve(owner)).rows[0].ticket.seat,seat.seat);
  await assert.rejects(reserve(reader),denied);
  const contenders=[];
  await db.admin(async sql=>{
    for(let i=0;i<10;i++){
      const uid=id();
      await sql.query('insert into public.lit_profiles(id) values($1)',[uid]);
      await sql.query("insert into public.lit_community_members(community_id,user_id,role,status) values($1,$2,'member','active')",[flood,uid]);
      contenders.push(uid);
    }
  });
  for(const uid of contenders.slice(0,9))await reserve(uid);
  await assert.rejects(reserve(contenders.at(-1)),{code:'PT409'});
  await assert.rejects(db.acting(reader,sql=>sql.query("select lit_private.voice_roster()")),denied);
  await db.member(owner,flood,'block',contenders[0]);
  const rows=(await db.admin(sql=>sql.query('select * from lit_private.voice_roster()'))).rows;
  assert.equal(rows.find(row=>row.actor===contenders[0]).eligible,false);
});

test('wiki keeps proposals private, checks expected revisions and restores with history',async()=>{
  const fandom=id(),make=(actor,action,data={})=>db.rpc(actor,'wiki',[fandom,action,data]);
  await db.save(owner,fandom,{...clubSettings('star-fandom'),format:'fandom'});
  await db.member(reader,fandom,'join');
  const categories=(await make(reader,'list')).categories;
  assert.equal(categories.length,9);
  const draft={id:id(),slug:'stars',title:'Звёзды',markdown:'## Первая глава\nОписание мира',category:categories[0].id,version:0};
  await make(reader,'propose',draft);
  assert.deepEqual((await make(outsider,'list')).articles,[]);
  await assert.rejects(make(outsider,'proposal',{id:draft.id}),denied);
  await assert.rejects(make(reader,'review',{id:draft.id,status:'approved'}),denied);
  const result=await make(owner,'review',{id:draft.id,status:'approved'});
  const article=(await make(outsider,'read',{slug:draft.slug}));
  assert.equal(article.markdown,draft.markdown);
  const second={...draft,id:id(),version:1,markdown:'Новая редакция'};
  const conflict={...second,id:id(),markdown:'Другая редакция'};
  await make(reader,'propose',second);
  await make(reader,'propose',conflict);
  await make(owner,'review',{id:second.id,status:'approved'});
  await assert.rejects(make(owner,'review',{id:conflict.id,status:'approved'}),{code:'PT409'});
  await make(owner,'review',{id:conflict.id,status:'changes'});
  await make(owner,'restore',{id:result.article,expected:2,version:1});
  assert.equal((await make(outsider,'read',{slug:draft.slug})).markdown,draft.markdown);
  assert.deepEqual((await make(outsider,'history',{slug:draft.slug})).map(row=>row.version),[3,2,1]);
  assert.equal((await db.admin(sql=>sql.query("select count(*)::int from public.lit_notifications where kind='wiki_review'"))).rows[0].count,3);
});

test('bots keep separate identities, obey channel access, receive persisted events and lose revoked tokens',async()=>{
  const club=id(),app=id(),hash='a'.repeat(64),closed=id(),msg=id();
  const portal=(actor,action,data={})=>db.rpc(actor,'bot_portal',[action,data]);
  const request=(action,data={})=>db.admin(async sql=>(await sql.query('select lit_private.bot_request($1,$2,$3) result',[hash,action,data])).rows[0].result);
  await db.save(owner,club,{...clubSettings('bot-flood'),format:'flood'});
  const open=(await db.read(owner,club,'chat')).channel;
  await db.act(owner,club,'chat','channel',{channel:closed,create:true,title:'Только владельцы',read_roles:['owner'],write_roles:['owner']});
  await portal(reader,'save',{app,name:'Редакционный бот',description:'Из теста'});
  await portal(reader,'create_bot',{app});
  await portal(reader,'token',{app,hash});
  await portal(reader,'command',{app,name:'reading',description:'Книга дня'});
  await portal(reader,'save',{app,name:'Редакционный бот',listed:true});
  const bot=(await portal(owner,'catalog'))[0].id;
  await assert.rejects(portal(reader,'install',{bot,club,channels:[open],scopes:['read']}),denied);
  await assert.rejects(portal(owner,'install',{bot,club,channels:[closed],scopes:['read']}),{code:'22023'});
  await portal(owner,'install',{bot,club,channels:[open],scopes:['read','write','interaction']});
  assert.equal((await db.get(owner,club)).members,1);
  assert.deepEqual((await request('channels',{club})).map(row=>row.id),[open]);
  await assert.rejects(request('messages',{club,channel:closed}),denied);
  const publicMessage=id();
  await db.act(owner,club,'chat','send',{id:publicMessage,body:'Сообщение для канала',channel:open});
  await db.act(owner,club,'chat','send',{id:id(),body:'Секрет',channel:closed});
  await db.rpc(owner,'bot_interaction',[open,'reading','фэнтези',id()]);
  await request('send',{club,channel:open,id:msg,text:'Ответ бота'});
  await request('send',{club,channel:open,id:msg,text:'Ответ бота'});
  await assert.rejects(request('moderate',{club,channel:open,id:msg}),denied);
  const rows=(await db.read(owner,club,'chat')).messages;
  const botMessage=rows.find(row=>row.id===msg);
  assert.equal(botMessage.literary_bot_id,bot);
  assert.equal(botMessage.nickname,'Редакционный бот');
  assert.equal(botMessage.author_id,null);
  const events=await request('events',{after:'0',kinds:['MESSAGE_CREATE','INTERACTION_CREATE']});
  assert.deepEqual(events.map(event=>event.kind),['MESSAGE_CREATE','INTERACTION_CREATE','MESSAGE_CREATE']);
  assert.ok(events.every(event=>event.body.text!=='Секрет'&&event.channel_id===open));
  assert.deepEqual(await request('events',{after:events.at(-1).id,kinds:['MESSAGE_CREATE']}),[]);
  await db.act(owner,club,'chat','hide',{id:publicMessage,channel:open,reason:'Скрыть из выдачи'});
  const replay=await request('events',{after:'0',kinds:['MESSAGE_CREATE','MESSAGE_DELETE']});
  assert.equal(replay.filter(event=>event.body.id===publicMessage).length,1);
  assert.equal(replay.find(event=>event.body.id===publicMessage).kind,'MESSAGE_DELETE');
  assert.equal(replay.find(event=>event.body.id===publicMessage).body.text,null);
  await portal(owner,'uninstall',{bot,club});
  await assert.rejects(request('channels',{club}),denied);
  await portal(reader,'revoke',{app});
  await assert.rejects(request('identify'),denied);
});

test('bot REST and Gateway authenticate, resume by ack, enforce channel permissions and close on revoke',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {WebSocket}=await import('ws');
  const {botApi,botHash}=await import('../../server/communication/BotGateway.js');
  const flood=id(),app=id(),token='frk_bot_'+'1'.repeat(64),message=id();
  await db.save(owner,flood,{...clubSettings('gateway-flood'),format:'flood'});
  const channel=(await db.read(owner,flood,'chat')).channel;
  const portal=(action,body)=>db.rpc(owner,'bot_portal',[action,body]);
  await portal('save',{app,name:'Шлюз событий'});await portal('create_bot',{app});await portal('token',{app,hash:botHash(token)});
  const bot=(await portal('mine')).find(item=>item.id===app).bot;
  await portal('install',{bot,club:flood,channels:[channel],scopes:['read','write']});
  const gateway=botApi((hash,operation,body)=>db.admin(async sql=>(await sql.query(
    'select lit_private.bot_request($1,$2,$3) result',[hash,operation,body])).rows[0].result));
  const server=createServer((req,res)=>gateway.handle(req,res,req.url.split('/').at(-1)));
  const sockets=gateway.attach(server);
  t.after(async()=>{for(const socket of sockets.clients)socket.terminate();sockets.close();await new Promise(resolve=>server.close(resolve));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address='127.0.0.1:'+server.address().port;
  const request=(operation,body,credential=token)=>fetch('http://'+address+'/v1/bots/'+operation,{method:'POST',
    headers:{authorization:'Bot '+credential,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await request('channels',{club:flood},'invalid')).status,401);
  assert.equal((await request('messages',{club:flood,channel:id()})).status,403);
  const connect=async after=>{
    const ws=new WebSocket('ws://'+address+'/v1/bots/gateway');
    await once(ws,'open');
    const ready=once(ws,'message');
    ws.send(JSON.stringify({op:'IDENTIFY',token,events:['MESSAGE_CREATE'],after}));
    assert.equal(JSON.parse((await ready)[0]).op,'READY');
    return ws;
  };
  const ws=await connect('0');
  const incoming=once(ws,'message');
  assert.equal((await request('send',{club:flood,channel,id:message,text:'Голос сервера'})).status,200);
  const event=JSON.parse((await incoming)[0]);
  assert.equal(event.events[0].body.id,message);
  ws.send(JSON.stringify({op:'ACK',cursor:event.cursor}));
  ws.close();await once(ws,'close');
  const resumed=await connect(event.cursor);
  const next=once(resumed,'message');
  const nextId=id();
  assert.equal((await request('send',{club:flood,channel,id:nextId,text:'Продолжение'})).status,200);
  assert.equal(JSON.parse((await next)[0]).events[0].body.id,nextId);
  const closed=once(resumed,'close');
  await portal('revoke',{app});
  assert.equal((await closed)[0],4003);
  assert.equal((await request('channels',{club:flood})).status,401);
});

test('messenger actions are scoped to current membership and preserve replies and projects',async()=>{
  const conversation=id(),otherConversation=id(),original=id(),reply=id(),foreign=id();
  const cmd=(actor,action,data={})=>db.acting(actor,async sql=>(await sql.query(
    'select public.lit_messenger_command($1,$2,$3) result',[conversation,action,data])).rows[0].result);
  await db.admin(async sql=>{
    for(const thread of [conversation,otherConversation])await sql.query(
      "insert into public.lit_conversations(id,conversation_type,title,created_by) values($1,'group','Клуб',$2)",[thread,owner]);
    for(const actor of [owner,reader])await sql.query('insert into public.lit_conversation_members(conversation_id,user_id) values($1,$2)',[conversation,actor]);
    await sql.query('insert into public.lit_messages(id,conversation_id,sender_id,body) values($1,$2,$3,$4),($5,$6,$3,$4)',
      [original,conversation,owner,'Первоначальный текст',foreign,otherConversation]);
  });
  await assert.rejects(db.acting(reader,sql=>sql.query(
    "insert into public.lit_messages(id,conversation_id,sender_id,body,reply_to) values($1,$2,$3,'Ответ',$4)",[reply,conversation,reader,foreign])),denied);
  await db.acting(reader,sql=>sql.query(
    "insert into public.lit_messages(id,conversation_id,sender_id,body,reply_to) values($1,$2,$3,'Ответ',$4)",[reply,conversation,reader,original]));
  await assert.rejects(cmd(outsider,'search',{text:'текст'}),denied);
  await assert.rejects(cmd(reader,'edit',{id:original,text:'Чужое'}),denied);
  await assert.rejects(cmd(reader,'pin',{id:original,value:true}),denied);
  await cmd(owner,'pin',{id:original,value:true});
  await cmd(owner,'edit',{id:original,text:'Обновление текста'});
  assert.equal((await cmd(reader,'search',{text:'обновление'}))[0].id,original);
  const items=await cmd(reader,'history');
  assert.equal(items.find(row=>row.id===reply).reply_to,original);
  assert.equal(items.find(row=>row.id===original).is_important,true);
  const duplicate=id();
  await cmd(reader,'forward',{id:original,operation:duplicate});
  await cmd(reader,'forward',{id:original,operation:duplicate});
  assert.equal((await cmd(reader,'history')).filter(row=>row.id===duplicate).length,1);
  await cmd(owner,'delete',{id:original});
  assert.equal((await cmd(reader,'history')).find(row=>row.id===original).removed,true);
});

test('the welcome, poll, spam and recommendation examples use the actual bot endpoints',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {spawn}=await import('node:child_process');
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {setTimeout:delay}=await import('node:timers/promises');
  const {botApi,botHash}=await import('../../server/communication/BotGateway.js');
  const dir=await mkdtemp(join(tmpdir(),'fraktum-bot-examples-'));
  const club=id(),app=id(),token='frk_bot_'+'2'.repeat(64),open=async()=>(await db.read(owner,club,'chat')).channel;
  const portal=(action,body)=>db.rpc(owner,'bot_portal',[action,body]);
  const bots=botApi((hash,op,body)=>db.admin(async sql=>(await sql.query(
    'select lit_private.bot_request($1,$2,$3) result',[hash,op,body])).rows[0].result));
  const service=createServer((req,res)=>bots.handle(req,res,req.url.split('/').at(-1)));
  const sockets=bots.attach(service);
  const runners=new Set();
  t.after(async()=>{
    for(const child of runners)child.kill();
    for(const socket of sockets.clients)socket.terminate();
    sockets.close();
    await new Promise(resolve=>service.close(resolve));
    await rm(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>service.listen(0,'127.0.0.1',resolve));
  await db.save(owner,club,{...clubSettings('working-bots'),format:'flood'});
  const channel=await open();
  await portal('save',{app,name:'Литературные примеры'});
  await portal('create_bot',{app});
  await portal('token',{app,hash:botHash(token)});
  for(const name of ['poll','vote','recommend'])await portal('command',{app,name,description:name});
  await portal('install',{bot:(await portal('mine')).find(item=>item.id===app).bot,club,channels:[channel],scopes:['read','write','interaction','moderate']});
  const catalogue=join(dir,'catalogue.json');
  await writeFile(catalogue,JSON.stringify([{title:'Книга о море',author:'Тестовый автор',genre:'приключения'}]));
  function run(mode){
    const runner=spawn(process.execPath,['examples/bots/run.mjs',mode],{env:{...process.env,
      FRAKTUM_BOT_URL:'http://127.0.0.1:'+service.address().port,FRAKTUM_BOT_TOKEN:token,
      FRAKTUM_CLUB_ID:club,FRAKTUM_CHANNEL_ID:channel,FRAKTUM_BOT_STATE:join(dir,mode+'.json'),FRAKTUM_BOOK_CATALOGUE:catalogue},
    stdio:['ignore','ignore','pipe']});
    runners.add(runner);
    runner.on('close',()=>runners.delete(runner));
    let diagnostics='';
    runner.stderr.on('data',data=>{diagnostics+=data;});
    return {runner,diagnostics:()=>diagnostics};
  }
  async function check(client,predicate){
    for(let i=0;i<60;i++){
      const rows=(await db.read(owner,club,'chat')).messages;
      if(rows.some(predicate))return;
      if(client.runner.exitCode!==null)break;
      await delay(150);
    }
    assert.fail(client.diagnostics()||'Expected bot effect did not arrive');
  }
  async function stop(client){
    const exit=once(client.runner,'close');
    client.runner.kill();
    await exit;
  }
  const welcome=run('welcome');
  await db.member(owner,club,'invite',reader);
  await db.member(reader,club,'accept');
  await check(welcome,row=>row.body.startsWith('Добро пожаловать!'));
  await stop(welcome);
  const action=(command,args)=>db.rpc(reader,'bot_interaction',[channel,command,args,id()]);
  const poll=run('poll');
  await action('poll','Роман | Сборник');
  await check(poll,row=>row.body.includes('Голосуйте командой'));
  await action('vote','1');
  await check(poll,row=>row.body.includes('Роман · 1'));
  await stop(poll);
  const spam=run('spam'),spamId=id();
  await db.act(reader,club,'chat','send',{id:spamId,channel,body:'https://test.invalid '.repeat(5)});
  await check(spam,row=>row.id===spamId&&row.hidden);
  await stop(spam);
  const recommend=run('recommend');
  await action('recommend','море');
  await check(recommend,row=>row.body.includes('Книга о море — Тестовый автор'));
  await stop(recommend);
});
