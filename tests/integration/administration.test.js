import test from 'node:test';
import assert from 'node:assert/strict';
import {administrationDatabase,owner,moderator,colleague,author,reader,outsider,project,legacyVersion,legacyClub,sessions} from '../helpers/administration-database.js';
import {clubSettings} from '../helpers/community-database.js';

let db;
const denied={code:'42501'};
const conflict={code:'PT409'};
const uid=()=>crypto.randomUUID();
const reason='Проверка полномочий';
test.before(async()=>{db=await administrationDatabase();});
test.after(async()=>{await db?.close();});

test('legacy staff migration, one-time bootstrap, hierarchy and fresh sessions are enforced',async()=>{
  assert.equal((await db.access(colleague)).role,'admin');
  assert.deepEqual(await db.access(reader),{});
  await assert.rejects(db.read(reader,'users'),denied);
  await assert.rejects(db.acting(reader,sql=>sql.query('select lit_private.admin_bootstrap_owner($1)',[reader])),denied);
  await db.boot(owner);
  assert.equal((await db.access(owner)).role,'owner');
  await assert.rejects(db.boot(reader),conflict);
  await assert.rejects(db.write(owner,'staff.remove',{id:owner,reason}),conflict);
  await db.write(owner,'staff.assign',{id:moderator,role:'moderator',reason});
  await assert.rejects(db.write(moderator,'staff.assign',{id:moderator,role:'owner',reason}),denied);
  await assert.rejects(db.acting(reader,sql=>sql.query('update public.lit_profiles set author_verified=true where id=$1',[reader])),denied);
  await assert.rejects(db.acting(colleague,sql=>sql.query("delete from lit_private.admin_audit")),denied);
  await db.admin(sql=>sql.query("update auth.sessions set created_at=now()-interval '30 minutes' where id=$1",[sessions.get(owner)]));
  await assert.rejects(db.write(owner,'staff.assign',{id:reader,role:'analyst',reason}),{code:'PT401'});
  await db.admin(sql=>sql.query('update auth.sessions set created_at=now() where id=$1',[sessions.get(owner)]));
  await db.write(owner,'role.create',{role:'review_assistant',label:'Помощник редактора',permissions:['reports.read'],reason});
  assert.equal((await db.read(owner,'staff',{meta:true})).roles.some(row=>row.key==='review_assistant'),true);
  await db.admin(sql=>sql.query("update lit_private.admin_rate_windows set operations=90 where actor_id=$1 and area='staff_write'",[owner]));
  await assert.rejects(db.write(owner,'flag.set',{key:'registration',enabled:true,reason}),{code:'PT429'});
  await db.admin(sql=>sql.query("update lit_private.admin_rate_windows set opened_at=now()-interval '2 minutes' where actor_id=$1 and area='staff_write'",[owner]));
  await db.write(owner,'flag.set',{key:'registration',enabled:true,reason});
});

test('server sanctions expire, support is private and a separate reviewer cancels a penalty',async()=>{
  const op=uid();
  await db.write(colleague,'sanction.apply',{id:reader,kind:'publish',reason},op);
  assert.equal((await db.write(colleague,'sanction.apply',{id:reader,kind:'publish',reason},op)).replayed,true);
  await assert.rejects(db.write(colleague,'sanction.apply',{id:reader,kind:'publish',reason:'Другая причина'},op),conflict);
  const post=()=>db.acting(reader,sql=>sql.query("insert into public.lit_posts(id,author_id,body) values($1,$2,'Новый текст')",[uid(),reader]));
  await assert.rejects(post(),denied);
  const appeal=await db.portal(reader,'appeal.open',{id:op,body:'Прошу проверить обстоятельства'});
  await assert.rejects(db.write(colleague,'appeal.state',{id:appeal.id,status:'cancelled',reason}),denied);
  await db.write(owner,'appeal.state',{id:appeal.id,status:'cancelled',reason});
  await post();
  const expired=uid();
  await db.write(colleague,'sanction.apply',{id:reader,kind:'publish',reason,expires:new Date(Date.now()+3600_000).toISOString()},expired);
  await db.admin(sql=>sql.query("update lit_private.admin_sanctions set created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' where id=$1",[expired]));
  await post();
  const ticket=await db.portal(reader,'support.open',{category:'account',title:'Проверка аккаунта',body:'Закрытый вопрос в поддержку'});
  await assert.rejects(db.portal(outsider,'support.thread',{id:ticket.id}),denied);
  assert.deepEqual((await db.read(colleague,'support',{id:ticket.id})).messages,[]);
  await db.write(colleague,'support.claim',{id:ticket.id});
  await db.write(colleague,'support.reply',{id:ticket.id,body:'Приватный ответ'});
  assert.equal((await db.portal(reader,'support.thread',{id:ticket.id}))[1].body,'Приватный ответ');
  assert.equal((await db.read(owner,'support',{id:ticket.id})).messages.length,0);
});

test('direct API, signed asset reads and evaluation exclude hidden or adult publications',async()=>{
  const work=uid(),edition=uid(),post=uid(),media=uid(),cover=author+'/fixture/cover.png',path=author+'/'+post+'/image.png';
  await db.admin(async sql=>{
    await sql.query("insert into public.lit_works(id,author_id,title,kind,status,content_rating,cover_path) values($1,$2,'Читаем книгу','story','published','general',$3)",[work,author,'/__lit_work_asset__/'+cover]);
    await sql.query("insert into public.lit_work_versions(id,work_id,version_no,title,published_at,evaluation_open,evaluation_excerpt) values($1,$2,1,'Редакция',now(),true,'Публичная цитата')",[edition,work]);
    await sql.query("insert into public.lit_posts(id,author_id,body) values($1,$2,'Подпись к изображению')",[post,author]);
    await sql.query("insert into public.lit_post_media(id,post_id,storage_path) values($1,$2,$3)",[media,post,path]);
    await sql.query("insert into storage.objects values('lit-post-media',$1),('lit-work-assets',$2)",[path,cover]);
    await sql.query("insert into public.lit_studio_drafts(id,author_id,work_id,revision,mutation_id,snapshot) values($1,$2,$3,1,$4,'{\"private\":true}')",[uid(),author,work,uid()]);
  });
  const read=(who,relation,value)=>db.acting(who,sql=>sql.query(`select id from public.${relation} where id=$1`,[value]));
  const file=(who,value)=>db.acting(who,sql=>sql.query('select name from storage.objects where name=$1',[value]));
  assert.equal((await read(reader,'lit_works',work)).rows.length,1);
  assert.equal((await db.read(moderator,'works')).rows.some(row=>row.id===work),true);
  assert.equal((await db.read(moderator,'works')).rows.some(row=>row.id===project),false);
  assert.equal((await file(reader,cover)).rows.length,1);
  await db.write(moderator,'content.state',{id:work,kind:'work',mode:'hidden',reason});
  assert.equal((await read(reader,'lit_works',work)).rows.length,0);
  assert.equal((await read(reader,'lit_work_versions',edition)).rows.length,0);
  assert.equal((await file(reader,cover)).rows.length,0);
  assert.equal((await db.acting(reader,sql=>sql.query('select * from public.lit_list_evaluation_excerpts() where version_id=$1',[edition]))).rows.length,0);
  assert.equal((await db.acting(author,sql=>sql.query('select id from public.lit_studio_drafts where work_id=$1',[work]))).rows.length,1);
  assert.equal((await read(author,'lit_work_versions',legacyVersion)).rows.length,1);
  await db.write(moderator,'content.state',{id:work,kind:'work',mode:'restore',reason});
  await db.admin(sql=>sql.query("update public.lit_works set content_rating='adult_18' where id=$1",[work]));
  await db.acting(reader,sql=>sql.query('update public.lit_profiles set adult_content_enabled=true where id=$1',[reader]));
  assert.equal((await read(reader,'lit_works',work)).rows.length,0);
  assert.equal((await file(reader,cover)).rows.length,0);
  assert.equal((await file(reader,path)).rows.length,1);
  await db.write(moderator,'content.state',{id:media,kind:'post_media',mode:'hidden',reason});
  assert.equal((await file(reader,path)).rows.length,0);
  assert.equal((await db.admin(sql=>sql.query("select public from storage.buckets where id='lit-post-media'"))).rows[0].public,false);
  const historicPost=uid();
  await db.admin(sql=>sql.query(
    "insert into public.lit_posts(id,author_id,body,visibility,community_id) values($1,$2,'Старая запись клуба','community',$3)",
    [historicPost,author,legacyClub]));
  assert.equal((await read(reader,'lit_posts',historicPost)).rows.length,1);
  assert.equal((await read(outsider,'lit_posts',historicPost)).rows.length,0);
  await db.write(colleague,'community.state',{id:legacyClub,mode:'blocked',reason});
  assert.equal((await read(reader,'lit_posts',historicPost)).rows.length,0);
  await db.write(colleague,'community.state',{id:legacyClub,mode:'restore',reason});
  assert.equal((await read(reader,'lit_posts',historicPost)).rows.length,1);
  await db.admin(sql=>sql.query("insert into lit_private.admin_rate_windows values($1,'community_create',now(),10)",[reader]));
  const createClub=()=>db.acting(reader,sql=>sql.query('select public.lit_community_save($1,$2)',[uid(),clubSettings('rate-window-fixture')]));
  await assert.rejects(createClub(),{code:'PT429'});
  await db.admin(sql=>sql.query("update lit_private.admin_rate_windows set opened_at=now()-interval '2 hours' where actor_id=$1 and area='community_create'",[reader]));
  await createClub();
});

test('report lifecycle is audited and confidential evidence and review identities require a specific assigned case',async()=>{
  const conversation=uid(),message=uid(),otherMessage=uid(),ver=uid(),w=uid(),review=uid();
  await db.admin(async sql=>{
    await sql.query("insert into public.lit_conversations(id,conversation_type,title,created_by) values($1,'direct','Приватная беседа',$2)",[conversation,reader]);
    await sql.query("insert into public.lit_conversation_members(conversation_id,user_id) values($1,$2),($1,$3)",[conversation,reader,author]);
    await sql.query("insert into public.lit_messages(id,conversation_id,sender_id,body) values($1,$2,$3,'Только выбранное сообщение'),($4,$2,$3,'Соседнее сообщение')",[message,conversation,author,otherMessage]);
    await sql.query("insert into public.lit_works(id,author_id,title,kind,status,content_rating) values($1,$2,'Отзывы','story','published','general')",[w,author]);
    await sql.query("insert into public.lit_work_versions(id,work_id,version_no,title,published_at) values($1,$2,1,'Версия',now())",[ver,w]);
    await sql.query("insert into public.lit_reviews(id,reviewer_id,work_id,version_id,scope,anonymous,body) values($1,$2,$3,$4,'full',true,'Анонимная рецензия')",[review,reader,w,ver]);
  });
  assert.equal((await db.acting(colleague,sql=>sql.query('select body from public.lit_messages where conversation_id=$1',[conversation]))).rows.length,0);
  await assert.rejects(db.portal(colleague,'report.create',{id:message,kind:'message',category:'privacy'}),denied);
  await assert.rejects(db.acting(reader,sql=>sql.query("insert into public.lit_reports(id,reporter_id,target_type,target_id,reason,status) values($1,$2,'user',$3,'spam','resolved')",[uid(),reader,author])),denied);
  const report=await db.portal(reader,'report.create',{id:message,kind:'message',category:'privacy',details:'Контекст жалобы'});
  await assert.rejects(db.write(colleague,'report.evidence',{id:report.id,reason}),denied);
  await db.write(colleague,'report.assign',{id:report.id,reason,priority:'high'});
  const data=await db.read(colleague,'reports',{id:report.id});
  assert.equal(data.priority,'high');
  assert.equal(Object.hasOwn(data,'reporter_id'),false);
  assert.equal((await db.write(colleague,'report.evidence',{id:report.id,reason})).snapshot,'Только выбранное сообщение');
  await db.write(colleague,'report.note',{id:report.id,reason:'Внутреннее пояснение'});
  await db.write(colleague,'report.state',{id:report.id,status:'reviewing',reason});
  await db.write(colleague,'report.state',{id:report.id,status:'resolved',reason});
  assert.equal((await db.portal(reader,'summary')).reports.find(row=>row.id===report.id).status,'resolved');
  await assert.rejects(db.write(colleague,'report.evidence',{id:report.id,reason}),denied);
  const publicReview=await db.acting(outsider,sql=>sql.query('select reviewer_id from public.lit_list_work_reviews($1::uuid[],25,0)',[[w]]));
  assert.equal(publicReview.rows[0].reviewer_id,null);
  assert.equal((await db.read(moderator,'reviews')).rows.find(row=>row.id===review).owner_id,null);
  const reviewCase=await db.portal(outsider,'report.create',{id:review,kind:'review',category:'abuse'});
  await db.write(owner,'report.assign',{id:reviewCase.id,reason});
  await assert.rejects(db.write(colleague,'report.identify',{id:reviewCase.id,reason}),denied);
  assert.equal((await db.write(owner,'report.identify',{id:reviewCase.id,reason})).reviewer_id,reader);
  assert.ok((await db.read(owner,'audit',{query:'report.identify'})).rows.some(row=>row.target_id===reviewCase.id));
});

test('verification, bot revocation, flags and scheduled announcements are implemented by server operations',async()=>{
  const request=await db.portal(reader,'author.submit',{body:'Пишу рассказы и участвую в сборниках',links:['https://example.test/library']});
  await db.write(colleague,'author.assign',{id:request.id,reason});
  await db.write(colleague,'author.state',{id:request.id,status:'more_information',reason});
  assert.equal((await db.portal(reader,'author.submit',{body:'Связанные публикации и информация о работах'})).id,request.id);
  await db.write(colleague,'author.state',{id:request.id,status:'approved',reason});
  assert.equal((await db.acting(reader,sql=>sql.query('select author_verified from public.lit_profiles where id=$1',[reader]))).rows[0].author_verified,true);
  const app=uid(),hash='a'.repeat(64);
  await db.call(reader,'community_bot_portal',['save',{app,name:'Редакционный бот'}]);
  await db.call(reader,'community_bot_portal',['create_bot',{app}]);
  await db.call(reader,'community_bot_portal',['token',{app,hash}]);
  const identify=()=>db.admin(sql=>sql.query("select lit_private.bot_request($1,'identify','{}')",[hash]));
  assert.equal((await identify()).rows.length,1);
  await db.write(colleague,'bot.state',{id:app,mode:'blocked',reason});
  await assert.rejects(identify(),denied);
  await assert.rejects(db.call(reader,'community_bot_portal',['token',{app,hash}]),denied);
  await db.write(owner,'flag.set',{key:'communities',enabled:false,reason});
  await assert.rejects(db.save(reader,uid(),{create:true,slug:'test-flag',name:'Отключено',access:'public',category:'club',language:'ru',age_rating:'general'}),{code:'PT503'});
  await db.write(owner,'flag.set',{key:'communities',enabled:true,reason});
  await db.write(owner,'announcement.save',{kind:'update',audience:'all',title:'Новости платформы',body:'Открыт новый раздел',reason});
  const notice=await db.call(reader,'platform_notice',[]);
  assert.equal(notice.announcements[0].title,'Новости платформы');
  const overview=await db.read(owner,'overview',{days:30,grain:'week'});
  assert.equal(overview.active_users,null);
  assert.ok(overview.users>=6);
  assert.ok(overview.registrations.length>0);
  for(const section of ['users','authors','works','posts','reviews','communities','floods','fandoms','wiki','bots','reports','appeals','support','staff','audit','security','settings','announcements']){
    assert.ok(Array.isArray((await db.read(owner,section)).rows),section);
  }
  await db.write(owner,'author.revoke',{id:request.id,reason});
  assert.equal((await db.acting(reader,sql=>sql.query('select author_verified from public.lit_profiles where id=$1',[reader]))).rows[0].author_verified,false);
});

test('Book Studio saves age ratings on each edition and standalone fragment',async()=>{
  const save=(id,revision,action,creationType,contentRating)=>db.acting(author,sql=>sql.query(
    'select public.lit_save_studio_draft($1,$2,$3,$4,$5,$6) as result',[
      id,revision,uid(),{creationType,contentRating},action,
      {kind:'story',title:'Возрастная маркировка',plainText:'Опубликованный текст',excerpt:'Оцениваемый отрывок',content:{}}
    ]));
  const book=uid(),fragment=uid(),work=uid();
  await save(book,0,'evaluation','work','adult_18');
  await save(fragment,0,'evaluation','fragment','adult_18');
  await save(work,0,'published','work','adult_18');
  await save(work,1,'published','work','general');
  const publicEditions=await db.acting(reader,sql=>sql.query('select version_no from public.lit_work_versions where work_id=$1',[work]));
  assert.deepEqual(publicEditions.rows.map(row=>row.version_no),[2]);
  const excerpts=await db.acting(reader,sql=>sql.query(
    'select * from public.lit_list_evaluation_excerpts() where work_id=$1 or fragment_id=$2',[book,fragment]));
  assert.equal(excerpts.rows.length,0);
  assert.equal((await db.acting(reader,sql=>sql.query('select id from public.lit_fragments where id=$1',[fragment]))).rows.length,0);
  await db.write(owner,'flag.set',{key:'maintenance',enabled:true,reason});
  try {
    await save(fragment,1,'close','fragment','adult_18');
    await save(book,1,'draft','work','adult_18');
  } finally {
    await db.write(owner,'flag.set',{key:'maintenance',enabled:false,reason});
  }
});

test('Studio staff can write and publish their own books without an author badge; readers and revoked staff cannot',async()=>{
  const snapshot={creationType:'work',title:'Staff manuscript',documentPages:[],bookPages:[]};
  const publication={kind:'story',title:'Staff manuscript',plainText:'Published text',content:{}};
  const save=(actor,id,revision=0,action='draft')=>db.acting(actor,sql=>sql.query(
    'select public.lit_save_studio_draft($1,$2,$3,$4,$5,$6) as result',
    [id,revision,uid(),snapshot,action,publication]));
  const ownerDraft=uid(),moderatorDraft=uid();
  await assert.rejects(save(reader,uid()),denied);
  await save(author,uid());
  await save(owner,ownerDraft);
  await save(colleague,uid());
  await save(moderator,moderatorDraft);
  await assert.rejects(save(moderator,ownerDraft,1),denied);
  assert.equal((await db.acting(moderator,sql=>sql.query(
    'select id from public.lit_studio_drafts where id=$1',[ownerDraft]))).rows.length,0);
  await db.acting(owner,sql=>sql.query('select public.lit_create_studio_checkpoint($1,$2,$3,$4,$5)',
    [ownerDraft,1,uid(),'Staff checkpoint','']));
  await save(owner,ownerDraft,1,'published');
  assert.equal((await db.acting(owner,sql=>sql.query('select author_verified,account_role from public.lit_profiles where id=$1',[owner]))).rows[0].author_verified,false);
  await db.write(owner,'staff.assign',{id:reader,role:'analyst',reason});
  await save(reader,uid());
  await db.write(owner,'staff.remove',{id:reader,reason});
  await assert.rejects(save(reader,uid()),denied);
  await db.admin(sql=>sql.query('update auth.sessions set not_after=now()-interval \'1 minute\' where id=$1',[sessions.get(moderator)]));
  try{await assert.rejects(save(moderator,moderatorDraft,1),denied);}
  finally{await db.admin(sql=>sql.query('update auth.sessions set not_after=null where id=$1',[sessions.get(moderator)]));}
});
