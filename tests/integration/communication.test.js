import test from 'node:test';
import assert from 'node:assert/strict';
import {communityDatabase,clubSettings,people,legacyClub} from '../helpers/community-database.js';

const [owner,reader,outsider]=people.map(person=>person.id);
const denied=error=>error.code==='42501';
const id=()=>crypto.randomUUID();

test('formats preserve old clubs and enforce invitation capacity, author badge and publication rules',async t=>{
  const db=await communityDatabase();
  t.after(()=>db.close());
  const flood=id(),community=id(),fandom=id(),secret='a'.repeat(64),nextCode='c'.repeat(64);
  assert.equal((await db.get(reader,legacyClub)).format,'community');
  await assert.rejects(db.save(reader,id(),{...clubSettings('false-author'),author_space:true}),denied);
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

test('voice seats limit admission and track permissions independently of text chat',async t=>{
  const db=await communityDatabase();
  t.after(()=>db.close());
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

test('wiki keeps proposals private, checks expected revisions and restores with history',async t=>{
  const db=await communityDatabase({wiki:true});
  t.after(()=>db.close());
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

test('bots keep separate identities, obey channel access, receive persisted events and lose revoked tokens',async t=>{
  const db=await communityDatabase({bots:true});
  t.after(()=>db.close());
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
  await db.act(owner,club,'chat','send',{id:id(),body:'Сообщение для канала',channel:open});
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
  await portal(owner,'uninstall',{bot,club});
  await assert.rejects(request('channels',{club}),denied);
  await portal(reader,'revoke',{app});
  await assert.rejects(request('identify'),denied);
});
