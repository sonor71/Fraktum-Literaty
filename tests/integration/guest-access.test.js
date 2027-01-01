import test from 'node:test';
import assert from 'node:assert/strict';
import {administrationDatabase,author,reader,owner,project} from '../helpers/administration-database.js';
import {asset,unused,migration} from '../helpers/studio-database.js';

const work='a5000000-0000-4000-8000-000000000001';
const version='a5000000-0000-4000-8000-000000000002';
const openPost='a5000000-0000-4000-8000-000000000003';
const privatePost='a5000000-0000-4000-8000-000000000004';
const hiddenPost='a5000000-0000-4000-8000-000000000005';
const adultWork='a5000000-0000-4000-8000-000000000006';
const openClub='a5000000-0000-4000-8000-000000000007';
const closedClub='a5000000-0000-4000-8000-000000000008';
const article='a5000000-0000-4000-8000-000000000009';
const banned='a5000000-0000-4000-8000-000000000010';
const media='public/safe.jpg',hiddenMedia='private/hidden.jpg';
const blocked={code:'42501'};

test('guest RPC reads only public projections and grants no private rows or writes',async t=>{
  const db=await administrationDatabase();
  t.after(()=>db.close());
  await db.boot(owner);
  await db.admin(async sql=>{
    // The historical schemas missing from the repository are represented by fixtures.
    // These columns and ACLs mirror the TatNet tables used by the guest API.
    await sql.exec(`
      create table if not exists public.lit_genres(id bigint primary key,name text,active boolean,sort_order integer);
      insert into public.lit_genres(id,name,active,sort_order) values(1,'Public genre',true,1),(2,'Hidden genre',false,2);
      alter table public.lit_posts add column post_type text default 'text';
      alter table public.lit_post_media add column sort_order int default 0,add column media_type text default 'image';
      create table public.lit_post_reactions(post_id uuid references public.lit_posts,user_id uuid,reaction text);
      alter table public.lit_post_reactions enable row level security;
      revoke all on public.lit_profiles,public.lit_works,public.lit_work_versions,public.lit_reviews,
        public.lit_posts,public.lit_post_media,public.lit_comments,public.lit_studio_drafts,public.lit_messages,
        public.lit_communities,public.lit_community_members from anon;
    `);
    for(const file of ['20261226153000_monetization','20261226153200_yookassa','20261226153300_billing_legal_publication',
      '20261230130000_public_guest_read'])await sql.exec(await migration(file));
    await sql.query(`insert into public.lit_works(id,author_id,title,kind,status,content_rating,cover_path)
      values ($1,$2,'A published work','story','published','general',$3),($4,$2,'Adult work','story','published','adult_18',null)`,[work,author,'/__lit_work_asset__/'+asset,adultWork]);
    await sql.query(`insert into public.lit_work_versions(id,work_id,title,version_no,published_at,content,plain_text)
      values($1,$2,'A published work',1,now(),$3,'Public text'),(gen_random_uuid(),$2,'Never published',2,null,'{}','PRIVATE DRAFT'),
        (gen_random_uuid(),$4,'Adult work',1,now(),'{}','ADULT')`,[version,work,{editorMode:'document',
      documentPages:[{id:'p',html:'<p>Public text</p>'}],planning:{secret:'PRIVATE PLAN'}},adultWork]);
    await sql.query(`insert into public.lit_posts(id,author_id,body,visibility,content_rating) values
      ($1,$4,'Public post','public','general'),($2,$4,'Private post','private','general'),($3,$4,'Hidden post','public','general')`,
      [openPost,privatePost,hiddenPost,author]);
    await sql.query(`insert into lit_private.admin_content_rules(kind,object_id,mode,reason,decided_by) values ('post',$1,'hidden','Fixture decision',$2)`,[hiddenPost,owner]);
    await sql.query(`insert into public.lit_comments(id,post_id,author_id,body) values
      (gen_random_uuid(),$1,$3,'Public comment'),(gen_random_uuid(),$2,$3,'Private comment')`,[openPost,privatePost,reader]);
    await sql.query(`insert into public.lit_post_media(id,post_id,storage_path) values
      (gen_random_uuid(),$1,$3),(gen_random_uuid(),$2,$4)`,[openPost,privatePost,media,hiddenMedia]);
    await sql.query("insert into storage.objects values ('lit-post-media',$1),('lit-post-media',$2)",[media,hiddenMedia]);
    await sql.query(`insert into public.lit_communities(id,owner_id,slug,name,access,space_format,sections) values
      ($1,$4,'public-fandom','Public fandom','public','fandom',array['feed']),
      ($2,$4,'closed-club','Closed club','request','community',array['feed']),
      ($3,$4,'other-fandom','Other fandom','private','fandom',array['feed'])`,[openClub,closedClub,banned,owner]);
    await sql.query(`insert into lit_private.community_entries(id,club_id,kind,type,body,hidden)
      values(gen_random_uuid(),$1,'feed','post','Open entry',false),
        (gen_random_uuid(),$1,'feed','post','Hidden entry',true),
        (gen_random_uuid(),$2,'feed','post','Club members only',false)`,[openClub,closedClub]);
    const poll=crypto.randomUUID();
    await sql.query(`insert into lit_private.community_entries(id,club_id,kind,type,body,poll_options,poll_anonymous)
      values($1,$2,'feed','poll','Open poll',array['Yes','No'],false)`,[poll,openClub]);
    await sql.query(`insert into lit_private.community_votes(entry_id,actor_id,choices) values($1,$2,array[1])`,[poll,reader]);
    await sql.query(`insert into lit_private.wiki_articles(id,club_id,slug,version) values($1,$2,'public-article',1)`,[article,openClub]);
    await sql.query(`insert into lit_private.wiki_versions(club_id,article_id,version,title,markdown,author_id,reviewer_id)
      values($1,$2,1,'Public article','Body text',$3,$3),($1,$2,2,'Private future revision','PRIVATE WIKI',$3,$3)`,[openClub,article,owner]);
    await sql.query(`insert into public.lit_reviews(id,reviewer_id,work_id,version_id,scope,anonymous,rating,body,annotations)
      values (gen_random_uuid(),$1,$2,$3,'full',true,4,'Public review','[{"note":"PRIVATE ANNOTATION"}]')`,[reader,work,version]);
  });

  const guest=(kind,data={})=>db.acting(null,async sql=>
    (await sql.query('select public.lit_guest_read($1,$2) result',[kind,data])).rows[0].result);
  assert.deepEqual((await guest('genres')).map(row=>row.name),['Public genre']);
  assert.deepEqual((await guest('feed')).map(row=>row.id),[openPost]);
  assert.equal(await guest('post',{id:privatePost}),null);
  assert.equal(await guest('post',{id:hiddenPost}),null);
  assert.deepEqual(await guest('comments',{id:privatePost}),[]);
  assert.equal((await guest('comments',{id:openPost}))[0].body,'Public comment');
  assert.deepEqual((await guest('works')).map(row=>row.id),[work]);
  assert.equal(await guest('work',{id:project}),null);
  assert.equal(await guest('work',{id:adultWork}),null);
  const published=await guest('work',{id:work});
  assert.equal(published.version_id,version);
  assert.equal(published.plain_text,'Public text');
  assert.equal(published.content.planning,undefined);
  const [review]=await guest('reviews',{id:work,version});
  assert.equal(review.nickname,null);
  assert.equal(review.reviewer_id,undefined);
  assert.equal(review.annotations,undefined);
  assert.equal((await guest('profile',{slug:'maria'})).nickname,'Мария Волкова');
  assert.equal((await guest('profile',{slug:'maria'})).first_name,undefined);
  assert.equal(await guest('club',{slug:'closed-club'}),null);
  assert.equal(await guest('club',{slug:'other-fandom'}),null);
  assert.deepEqual((await guest('clubs',{format:'fandom'})).map(row=>row.slug),['public-fandom']);
  const publicEntries=(await guest('club-section',{id:openClub,section:'feed'})).items;
  assert.deepEqual(publicEntries.map(item=>item.body).sort(),['Open entry','Open poll']);
  assert.equal(publicEntries[0].reference_id,undefined);
  const poll=publicEntries.find(item=>item.type==='poll').poll;
  assert.deepEqual(poll.counts,[1,0]);
  assert.equal(poll.voters,undefined);
  await assert.rejects(guest('club-section',{id:closedClub,section:'feed'}),blocked);
  assert.equal((await guest('wiki-read',{id:openClub,slug:'public-article',version:2})).markdown,'Body text');
  await assert.rejects(guest('wiki-list',{id:banned}),blocked);

  for(const sql of ['select * from public.lit_studio_drafts','select * from public.lit_messages','select * from public.lit_profiles',
    "update public.lit_posts set body='changed'",'delete from public.lit_comments',
    "select public.lit_community_activity(null,'feed','react','{}')",
    "select public.lit_subscription('status')"]){
    await assert.rejects(db.acting(null,connection=>connection.query(sql)),blocked);
  }
  for(const [bucket,visible,privatePath] of [['lit-work-assets',asset,unused],['lit-post-media',media,hiddenMedia]]){
    const paths=await db.acting(null,async sql=>(await sql.query(
      'select name from storage.objects where bucket_id=$1 and name in ($2,$3)',[bucket,visible,privatePath])).rows);
    assert.deepEqual(paths.map(row=>row.name),[visible]);
  }
  assert.equal(await db.acting(reader,async sql=>(await sql.query(
    'select public.lit_community_get($1) data',['public-fandom'])).rows[0].data.slug),'public-fandom');
});
