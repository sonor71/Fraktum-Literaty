import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {administrationDatabase,author,reader,outsider,legacyClub} from '../helpers/administration-database.js';
import {migration} from '../helpers/studio-database.js';

const denied={code:'42501'};
const attached='20261215132648_literary_tatnet_contract';
const fieldNames=[
  ['xp','integer default 0'],['reviewer_reputation','integer default 0'],
  ['wanted_genres','text[] default array[]::text[]'],['unwanted_genres','text[] default array[]::text[]']
];
const firstId='e7100000-0000-4000-8000-000000000001';
const evaluation='e7100000-0000-4000-8000-000000000002';
const restURL=process.env.LIT_TATNET_TEST_REST_URL;
const jwtSecret='literal-test-jwt-secret-for-tatnet-contract-fixture';
let db,before,rollback;
const diagnostic=name=>readFile(new URL(`../../supabase/diagnostics/${name}.sql`,import.meta.url),'utf8');
const writePost=(actor,id,body='Публикация')=>db.acting(actor,sql=>sql.query(
  "insert into public.lit_posts(id,author_id,post_type,body) values($1,$2,'text',$3) returning id",[id,actor,body]));
const commit=(actor,id,body,media=[])=>db.acting(actor,async sql=>
  (await sql.query('select (public.lit_commit_feed_post($1,$2,$3::jsonb)).id',[id,body,JSON.stringify(media)])).rows[0].id);
const rows=(actor,sql,params=[])=>db.acting(actor,async connection=>(await connection.query(sql,params)).rows);

test.before(async()=>{
  db=await administrationDatabase();
  before=await db.admin(async sql=>{
    if(restURL)await sql.exec(`
      grant anon,authenticated to tatnet_authenticator;
      create or replace function auth.uid() returns uuid language sql as
        $$select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),auth.jwt()->>'sub')::uuid$$;
    `);
    for(const [name,type] of fieldNames)await sql.exec('alter table public.lit_profiles add column '+name+' '+type);
    await sql.exec("alter table storage.objects add column owner_id text; create function storage.foldername(text) returns text[] language sql immutable as $$select string_to_array($1,'/')$$");
    await sql.exec(await migration('202610040001_identity_discovery'));
    await sql.exec("insert into storage.buckets(id,name,public) values('lit-message-media','lit-message-media',false) on conflict do nothing");
    await sql.exec(`
      alter table public.lit_profiles add unique(username), add foreign key(id) references auth.users(id);
      revoke insert,update on public.lit_profiles from authenticated;
      grant select,insert,update,delete on public.lit_profile_favorite_books,public.lit_profile_social_links,
        public.lit_profile_genre_preferences,public.lit_profile_topic_preferences to authenticated;
      drop policy lit_community_server_only on public.lit_communities;
      create policy lit_communities_public_read on public.lit_communities for select to authenticated using
        (exists(select from public.lit_community_members m where m.community_id=id and m.user_id=auth.uid()));
      create policy lit_members_manage on public.lit_community_members for all to authenticated using
        (exists(select from public.lit_communities c where c.id=community_id));
      alter table public.lit_posts add column post_type text not null default 'text', alter column id set default gen_random_uuid();
      alter table public.lit_post_media add column media_type text not null default 'image', add column sort_order integer not null default 0,
        alter column id set default gen_random_uuid();
      alter table storage.objects add column metadata jsonb;
      create table public.lit_post_reactions(post_id uuid references public.lit_posts,user_id uuid not null,reaction text);
      create table public.lit_comment_reactions(comment_id uuid references public.lit_comments,user_id uuid not null,reaction text);
      alter table public.lit_post_reactions enable row level security;
      alter table public.lit_comment_reactions enable row level security;
      grant select,insert,update,delete on public.lit_post_reactions,public.lit_comment_reactions to authenticated;
      create policy fixture_legacy_post_reactions on public.lit_post_reactions using(true) with check(true);
      create policy fixture_legacy_comment_reactions on public.lit_comment_reactions using(true) with check(true);
      create function lit_private.post_active_membership(p_club uuid) returns boolean language sql stable security definer set search_path=''
        as $$select exists(select from public.lit_community_members where community_id=p_club and user_id=auth.uid() and status='active')$$;
      revoke all on function lit_private.post_active_membership(uuid) from public;
      grant execute on function lit_private.post_active_membership(uuid) to anon,authenticated;
      revoke all on public.lit_community_members from public,anon,authenticated;
      revoke select on public.lit_evaluation_sessions from public,anon,authenticated;
      grant select on public.lit_evaluation_session_items to authenticated;
      drop policy legacy_fixture on public.lit_posts;
      create policy lit_posts_read on public.lit_posts for select using(author_id=auth.uid() or visibility='public'
        or (visibility='community' and lit_private.post_active_membership(community_id)));
      create policy fixture_post_insert on public.lit_posts for insert to authenticated with check(author_id=auth.uid());
      create schema private;
      create function private.lit_is_conversation_member(p_conversation uuid,p_actor uuid) returns boolean language sql stable security definer set search_path=''
        as $$select p_actor=auth.uid() and exists(select from public.lit_conversation_members where conversation_id=p_conversation and user_id=p_actor)$$;
      revoke all on function private.lit_is_conversation_member(uuid,uuid) from public,anon,authenticated;
      create policy fixture_imported_conversations on public.lit_conversations for select to authenticated
        using(private.lit_is_conversation_member(id,auth.uid()));
      create table public.fhub_tatnet_fixture(id integer primary key);
      alter table public.fhub_tatnet_fixture enable row level security;
      create policy fhub_only on public.fhub_tatnet_fixture for select using(false);
      insert into public.fhub_tatnet_fixture values(1);
    `);
    await sql.query('insert into public.lit_evaluation_sessions(id,user_id,target_count) values($1,$2,1)',[evaluation,reader]);
    await sql.query(`insert into public.lit_evaluation_session_items(session_id,position,work_id)
      select $1,1,id from public.lit_works limit 1`,[evaluation]);
    return (await sql.query("select policyname,qual from pg_policies where policyname in ('lit_posts_read','fhub_only') order by policyname")).rows;
  });
  await assert.rejects(writePost(author,firstId),error=>error.code==='42501'&&error.message.includes('administration_posts_read'));
  await assert.rejects(rows(reader,'select position from public.lit_evaluation_session_items where session_id=$1',[evaluation]),denied);
  const capture=await diagnostic('tatnet_rollback_snapshot');
  await db.admin(async sql=>{
    const snapshot=await sql.query(capture.replace(/^begin read only;|^rollback;/gm,''));
    rollback=snapshot.rows[0].rollback_sql;
    assert.match(rollback,/using \(lit_private\.admin_post_access\(id\)\)/);
  });
  await db.admin(async sql=>{
    const gate=await diagnostic('tatnet_release_gate');
    await sql.exec(gate.replace(":'installed'","'false'"));
    await sql.exec(await migration(attached));
    await sql.exec(gate.replace(":'installed'","'true'"));
  });
});
test.after(async()=>{await db?.close();});

test('direct INSERT RETURNING works while TatNet memberships and FHub remain untouched',async()=>{
  assert.equal((await writePost(author,firstId)).rows[0].id,firstId);
  assert.deepEqual(await rows(reader,'select id from public.lit_posts where id=$1',[firstId]),[{id:firstId}]);
  await assert.rejects(rows(reader,'select user_id from public.lit_community_members'),denied);
  await assert.rejects(rows(reader,'select id from public.fhub_tatnet_fixture'),denied);
  const after=await db.admin(async sql=>(await sql.query(
    "select policyname,qual from pg_policies where policyname in ('lit_posts_read','fhub_only') order by policyname")).rows);
  assert.deepEqual(after,before);
  await assert.rejects(db.acting(reader,sql=>sql.query(
    "insert into public.lit_posts(id,author_id,body) values($1,$2,'Подмена') returning id",[crypto.randomUUID(),author])),denied);
  await assert.rejects(rows(null,'insert into public.lit_comments(id,author_id,post_id,body) values($1,$2,$3,$4)',
    [crypto.randomUUID(),author,firstId,'Анонимная запись']),denied);
});

test('closed post and its comments and reactions stay invisible outside the membership',async()=>{
  const post=crypto.randomUUID(),comment=crypto.randomUUID();
  await db.admin(async sql=>{
    await sql.query("insert into public.lit_posts(id,author_id,body,visibility,community_id) values($1,$2,'Закрытая запись','community',$3)",[post,author,legacyClub]);
    await sql.query("insert into public.lit_comments(id,author_id,post_id,body) values($1,$2,$3,'Закрытый комментарий')",[comment,author,post]);
  });
  assert.equal((await rows(reader,'select id from public.lit_posts where id=$1',[post])).length,1);
  assert.deepEqual(await rows(outsider,'select id from public.lit_posts where id=$1',[post]),[]);
  await assert.rejects(rows(outsider,'insert into public.lit_comments(id,author_id,post_id,body) values($1,$2,$3,$4)',
    [crypto.randomUUID(),outsider,post,'Недоступный родитель']),denied);
  await assert.rejects(rows(outsider,"insert into public.lit_post_reactions values($1,$2,'like')",[post,outsider]),denied);
  await assert.rejects(rows(outsider,"insert into public.lit_comment_reactions values($1,$2,'helpful')",[comment,outsider]),denied);
  await rows(reader,"insert into public.lit_post_reactions values($1,$2,'like')",[post,reader]);
  await rows(reader,"insert into public.lit_comment_reactions values($1,$2,'helpful')",[comment,reader]);
  assert.deepEqual(await rows(outsider,'select user_id from public.lit_post_reactions'),[]);
  assert.deepEqual(await rows(outsider,'select user_id from public.lit_comment_reactions'),[]);
  await db.admin(sql=>sql.query("insert into lit_private.admin_content_rules(kind,object_id,mode,reason,decided_by) values('post',$1,'hidden','Тест',$2)",[post,author]));
  assert.deepEqual(await rows(reader,'select id from public.lit_posts where id=$1',[post]),[]);
  assert.deepEqual(await rows(reader,'select comment_id from public.lit_comment_reactions'),[]);
});

test('attachment commit is atomic, private, retry-safe and rejects another account or MIME',async()=>{
  const post=crypto.randomUUID();
  const path=author+'/'+post+'/cover.png';
  const media=[{storage_path:path,media_type:'image',alt_text:'Обложка'}];
  await assert.rejects(commit(author,post,'С вложением',media),{code:'22023'});
  await assert.rejects(commit(reader,post,'С вложением',media),{code:'22023'});
  await assert.rejects(commit(null,post,'С вложением',media),denied);
  const state=()=>rows(reader,'select id from public.lit_posts where id=$1',[post]);
  assert.deepEqual(await state(),[]);
  await db.admin(sql=>sql.query("insert into storage.objects(bucket_id,name,metadata) values('lit-post-media',$1,'{\"mimetype\":\"text/html\"}')",[path]));
  await assert.rejects(commit(author,post,'С вложением',media),{code:'22023'});
  await db.admin(sql=>sql.query("update storage.objects set metadata='{\"mimetype\":\"image/png\"}' where name=$1",[path]));
  await db.admin(sql=>sql.query("alter table public.lit_post_media add constraint fixture_attachment_refusal check(alt_text<>'Обложка')"));
  await assert.rejects(commit(author,post,'С вложением',media),{code:'23514'});
  assert.deepEqual(await state(),[]);
  await db.admin(sql=>sql.query('alter table public.lit_post_media drop constraint fixture_attachment_refusal'));
  assert.equal(await commit(author,post,'С вложением',media),post);
  assert.equal(await commit(author,post,'С вложением',media),post);
  await assert.rejects(commit(author,post,'Повтор с другим текстом',media),{code:'PT409'});
  assert.deepEqual(await state(),[{id:post}]);
  assert.deepEqual(await rows(reader,'select storage_path from public.lit_post_media where post_id=$1',[post]),[{storage_path:path}]);
});

test('shared Auth does not create profiles and a signed-in user can explicitly register only their own',async()=>{
  const account=crypto.randomUUID(),other=crypto.randomUUID();
  await db.admin(sql=>sql.query('insert into auth.users(id) values($1),($2)',[account,other]));
  assert.deepEqual(await rows(account,'select id from public.lit_profiles where id=$1',[account]),[]);
  await assert.rejects(rows(null,"insert into public.lit_profiles(id,username,account_role) values($1,'anon-profile','reader')",[other]),denied);
  const start=(id)=>rows(account,"insert into public.lit_profiles(id,username,nickname,account_role,wanted_genres) values($1,'tatnet-reader','Имя','reader',array['Фэнтези']) on conflict(id) do nothing returning id",[id]);
  await assert.rejects(start(other),denied);
  assert.deepEqual(await start(account),[{id:account}]);
  assert.deepEqual(await start(account),[]);
  assert.deepEqual(await rows(account,'select id from public.lit_profiles where id=$1',[other]),[]);
  await assert.rejects(rows(other,"insert into public.lit_profiles(id,username,account_role,is_admin) values($1,'escalated','reader',true)",[other]),denied);
});

test('historical conversation helper has only the required client grant and cannot disclose membership',async()=>{
  const id=crypto.randomUUID();
  await db.admin(async sql=>{
    await sql.query("insert into public.lit_conversations(id,created_by,conversation_type,title) values($1,$2,'direct','Частный диалог')",[id,author]);
    await sql.query("insert into public.lit_conversation_members(conversation_id,user_id) values($1,$2),($1,$3)",[id,author,reader]);
    await sql.exec('drop policy fixture_permissive on public.lit_conversations');
  });
  assert.deepEqual(await rows(reader,'select id from public.lit_conversations where id=$1',[id]),[{id}]);
  assert.deepEqual(await rows(outsider,'select id from public.lit_conversations where id=$1',[id]),[]);
  assert.equal((await db.admin(sql=>sql.query(
    "select has_function_privilege('anon','private.lit_is_conversation_member(uuid,uuid)','execute') as allowed"))).rows[0].allowed,false);
});

test('reading owned evaluation items does not require opening the sessions table',async()=>{
  const items=actor=>rows(actor,'select position from public.lit_evaluation_session_items where session_id=$1',[evaluation]);
  assert.deepEqual(await items(reader),[{position:1}]);
  assert.deepEqual(await items(outsider),[]);
  await assert.rejects(rows(reader,'select id from public.lit_evaluation_sessions'),denied);
});

test('TatNet restores atomic profile updates and removes dormant community policies without opening their tables',async()=>{
  const save=(actor,profile,details)=>rows(actor,'select (public.lit_save_my_profile($1::jsonb,$2::jsonb)).nickname',
    [JSON.stringify(profile),JSON.stringify(details)]);
  assert.deepEqual(await save(reader,{nickname:'Новый ник'},{favoriteBooks:[{title:'Проверка'}]}),[{nickname:'Новый ник'}]);
  await assert.rejects(save(reader,{nickname:'Откат'},{preferences:{wantedGenres:[123456]}}),{code:'23503'});
  assert.deepEqual(await rows(reader,'select nickname from public.lit_profiles where id=$1',[reader]),[{nickname:'Новый ник'}]);
  assert.deepEqual(await rows(reader,'select title from public.lit_profile_favorite_books where user_id=$1',[reader]),[{title:'Проверка'}]);
  await assert.rejects(save(reader,{is_admin:true},{}),denied);
  await assert.rejects(save(null,{nickname:'Аноним'},{}),denied);
  assert.deepEqual(await rows(reader,'update public.lit_profiles set nickname=$1 where id=$2 returning id',['Чужой профиль',author]),[]);
  await assert.rejects(rows(reader,'select id from public.lit_communities'),denied);
  const oldPolicies=()=>db.admin(sql=>sql.query("select policyname from pg_policies where policyname in ('lit_communities_public_read','lit_members_manage')"));
  assert.deepEqual((await oldPolicies()).rows,[]);
});

test('real PostgREST returns committed posts and isolates membership from Data API clients',{skip:!restURL},async()=>{
  const url=new URL(restURL);
  assert.equal(url.hostname,'127.0.0.1','use the isolated PostgREST fixture');
  const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const payload=[{alg:'HS256',typ:'JWT'},{role:'authenticated',sub:author,exp:Math.floor(Date.now()/1000)+180}].map(encode).join('.');
  const token=payload+'.'+createHmac('sha256',jwtSecret).update(payload).digest('base64url');
  const headers={authorization:'Bearer '+token,'content-type':'application/json',prefer:'return=representation'};
  const id=crypto.randomUUID();
  const readiness=await fetch(url);
  assert.equal(readiness.status,200);
  const post=await fetch(new URL('/lit_posts',url),{method:'POST',headers,body:JSON.stringify({id,author_id:author,body:'PostgREST'})});
  assert.equal(post.status,201);
  assert.equal((await post.json())[0].id,id);
  // NOTIFY is processed asynchronously by the separate PostgREST process.
  const callWhenCached=async (name,body)=>{
    let response,result;
    for(let attempt=0;attempt<30;attempt++){
      response=await fetch(new URL('/rpc/'+name,url),{method:'POST',headers,body:JSON.stringify(body)});
      result=await response.json();
      if(response.status!==404||result.code!=='PGRST202')break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal(response.status,200,JSON.stringify(result));
    return result;
  };
  const sealed=crypto.randomUUID();
  const result=await callWhenCached('lit_commit_feed_post',{p_id:sealed,p_body:'Атомарная публикация',p_media:[]});
  assert.equal((Array.isArray(result)?result[0]:result).id,sealed);
  const profile=await callWhenCached('lit_save_my_profile',{p_profile:{nickname:'Профиль через PostgREST'},p_details:{}});
  assert.match(JSON.stringify(profile),/Профиль через PostgREST/);
  const attempts=await fetch(new URL('/lit_community_members?select=user_id',url),{headers});
  assert.equal(attempts.status,403);
  assert.equal((await attempts.json()).code,'42501');
});

test('opt-in service ACLs are idempotent and do not reach browser accounts',async()=>{
  const script=await readFile(new URL('../../supabase/operations/tatnet_service_acl.sql',import.meta.url),'utf8');
  await db.admin(async sql=>{
    await sql.exec('drop owned by lit_bot_api,lit_voice_api,lit_collab_sync; drop role lit_bot_api,lit_voice_api,lit_collab_sync');
    for(const service of ['bot','voice','collab']){
      const operation=script.replace(":'service'","'"+service+"'");
      await sql.exec(operation);
      await sql.exec(operation);
    }
    const result=await sql.query(`select
      has_function_privilege('lit_bot_api','lit_private.bot_request(text,text,jsonb)','execute') bot,
      has_function_privilege('lit_voice_api','lit_private.voice_roster()','execute') voice,
      has_table_privilege('lit_collab_sync','lit_private.collab_ops','select') collab,
      has_table_privilege('authenticated','lit_private.collab_ops','select') browser`);
    assert.deepEqual(result.rows,[{bot:true,voice:true,collab:true,browser:false}]);
  });
});

test('diagnostics execute read-only and the saved rollback preserves existing data and policy customizations',async()=>{
  await db.admin(async sql=>sql.exec(await diagnostic('tatnet_contract')));
  await db.admin(sql=>sql.exec(rollback));
  const restored=await db.admin(sql=>sql.query("select policyname from pg_policies where policyname in ('lit_communities_public_read','lit_members_manage') order by policyname"));
  assert.deepEqual(restored.rows,[{policyname:'lit_communities_public_read'},{policyname:'lit_members_manage'}]);
  assert.equal((await db.admin(sql=>sql.query("select to_regprocedure('public.lit_save_my_profile(jsonb,jsonb)') as restored"))).rows[0].restored,null);
  assert.deepEqual(await rows(reader,'select id from public.lit_posts where id=$1',[firstId]),[{id:firstId}]);
  await assert.rejects(rows(reader,'select position from public.lit_evaluation_session_items'),denied);
  await assert.rejects(writePost(author,crypto.randomUUID()),error=>error.code==='42501'&&error.message.includes('administration_posts_read'));
  await assert.rejects(rows(reader,'select user_id from public.lit_community_members'),{code:'42P17'});
  const after=await db.admin(async sql=>(await sql.query(
    "select policyname,qual from pg_policies where policyname in ('lit_posts_read','fhub_only') order by policyname")).rows);
  assert.deepEqual(after,before);
  await db.admin(async sql=>sql.exec(await migration(attached)));
});
