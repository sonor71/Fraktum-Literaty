import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

const author='10000000-0000-4000-8000-000000000001';
const reader='10000000-0000-4000-8000-000000000002';
const other='10000000-0000-4000-8000-000000000003';
const project='20000000-0000-4000-8000-000000000001';
const legacyVersion='30000000-0000-4000-8000-000000000001';
const asset=`${author}/project/published.png`;
const legacyAsset=`${author}/project/old.png`;
const inlineAsset=`${author}/project/inline.png`;
const unused=`${author}/project/private.png`;
const migration=name=>fs.readFile(new URL(`../../supabase/migrations/${name}.sql`,import.meta.url),'utf8');

// The missing pre-v0.19 schema is represented by a deliberately permissive test
// fixture. Its RLS proves the restrictive migration adds a real privacy boundary.
async function setup(db){
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth; create schema storage;
    grant usage on schema auth,storage to anon,authenticated;
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table public.lit_profiles(id uuid primary key,account_role text,author_verified boolean);
    insert into public.lit_profiles values('${author}','author',true),('${reader}','reader',false),('${other}','author',true);
    create type work_kind as enum ('story','novel','novella','poem','other');
    create table public.lit_works(id uuid primary key default gen_random_uuid(),author_id uuid references public.lit_profiles,
      title text,summary text,kind work_kind,status text not null,genres text[],topics text[],content_rating text,cover_path text,
      format_id bigint,published_at timestamptz);
    create table public.lit_work_versions(id uuid primary key default gen_random_uuid(),work_id uuid references public.lit_works,
      created_by uuid,version_no integer,title text,content jsonb,plain_text text,evaluation_open boolean not null default false,
      evaluation_excerpt text,evaluation_meta jsonb,published_at timestamptz,created_at timestamptz default now(),unique(work_id,version_no));
    create type review_scope as enum ('evaluation','full');
    create table public.lit_reviews(id uuid primary key default gen_random_uuid(),reviewer_id uuid,work_id uuid,version_id uuid,
      scope review_scope,anonymous boolean,rating smallint,category_ratings jsonb,body text,annotations jsonb,
      created_at timestamptz default now(),updated_at timestamptz default now());
    create function public.lit_replace_work_taxonomy(p_work uuid,p_format bigint,p_genres bigint[],p_audiences bigint[],p_tags bigint[])
    returns void language plpgsql as $$ begin
      if p_format < 0 then raise exception 'Invalid taxonomy'; end if;
      update public.lit_works set format_id=p_format where id=p_work;
    end $$;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text,primary key(bucket_id,name));
    alter table storage.objects enable row level security;
    create policy permissive_storage on storage.objects for all using(true) with check(true);
    grant select,insert,update,delete on storage.objects to anon,authenticated;
    grant select,insert,update,delete on public.lit_works,public.lit_work_versions,public.lit_reviews to anon,authenticated;
    create policy permissive_work on public.lit_works for all using(true) with check(true);
    create policy permissive_version on public.lit_work_versions for all using(true) with check(true);
    create policy permissive_review on public.lit_reviews for all using(true) with check(true);
    insert into public.lit_works(id,author_id,title,kind,status,genres) values
      ('${project}','${author}','Private older title','story','draft','{}');
    insert into public.lit_work_versions(id,work_id,version_no,title,content,plain_text,evaluation_open,evaluation_excerpt)
      values ('${legacyVersion}','${project}',1,'Old excerpt','{"private":"secret"}','Older draft text',true,'Explicit legacy excerpt');
    insert into storage.buckets values('lit-work-assets','lit-work-assets',true,12000000,null),('lit-avatars','lit-avatars',true,12000000,null);
    insert into storage.objects values('lit-work-assets','${asset}'),('lit-work-assets','${legacyAsset}'),('lit-work-assets','${inlineAsset}'),('lit-work-assets','${unused}'),
      ('lit-avatars','${author}/avatar.png');
  `);
  for(const file of ['202610040002_evaluation_fragments','202610040003_annotations_feedback','20261129174211_foundation_studio_privacy']){
    await db.exec(await migration(file));
  }
}

async function as(db,subject,role='authenticated'){
  await db.exec(`reset role;set request.jwt.claim.sub='${subject}';set role ${role};`);
}
async function read(db,sql,args=[]){return (await db.query(sql,args)).rows;}
async function commit(db,id,revision,action,snapshot,published={},mutation=crypto.randomUUID()){
  const rows=await read(db,'select public.lit_save_studio_draft($1,$2,$3,$4,$5,$6) as result',[id,revision,mutation,snapshot,action,published]);
  return rows[0].result;
}

test('Studio migration protects legacy rows, private assets, and atomic immutable publication',async()=>{
  const db=new PGlite();
  try{
    await setup(db);
    await as(db,reader);
    assert.deepEqual(await read(db,'select id from public.lit_works'),[]);
    assert.deepEqual(await read(db,'select id from public.lit_work_versions'),[]);
    assert.deepEqual((await read(db,'select plain_text from public.lit_list_evaluation_excerpts()')).map(row=>row.plain_text),['Explicit legacy excerpt']);
    assert.deepEqual((await read(db,'select plain_text from public.lit_create_evaluation_session(1)')).map(row=>row.plain_text),['Explicit legacy excerpt']);
    const inline={type:'text',textDocument:{version:1,doc:{type:'doc',content:[{type:'paragraph',content:[
      {type:'inlineIllustration',attrs:{media:{type:'image',layoutMode:'inline',assetPath:inlineAsset}}}
    ]}]}}};
    const draft={creationType:'work',title:'Private text',editorMode:'document',mediaLibrary:[{assetPath:unused}],
      documentPages:[{canvas:{objects:[inline]}}]};
    await assert.rejects(commit(db,project,0,'draft',draft),/Verified author required/);
    await as(db,author);
    const first=await commit(db,project,0,'draft',draft);
    assert.equal(first.revision,1);
    await assert.rejects(commit(db,project,0,'draft',{...draft,title:'Stale'}),error=>error.code==='PT409');
    await as(db,other);
    assert.deepEqual(await read(db,'select snapshot from public.lit_studio_drafts'),[]);
    assert.deepEqual(await read(db,"select name from storage.objects where bucket_id='lit-work-assets'"),[]);
    await as(db,author);
    const published={title:'Published',kind:'story',plainText:'Public text',genres:[],topics:[],content:{editorMode:'document',
      documentPages:[{canvas:{objects:[inline,{assetPath:asset},{type:'image',src:`https://old.supabase.co/storage/v1/object/public/lit-work-assets/${legacyAsset}`}]}}],bookPages:[{canvas:{objects:[{assetPath:unused}]}}]}};
    await assert.rejects(commit(db,project,1,'published',draft,{...published,formatId:-1}),/Invalid taxonomy/);
    assert.deepEqual(await read(db,'select version_no from public.lit_work_versions'),[{version_no:1}]);
    assert.equal((await read(db,'select revision from public.lit_studio_drafts'))[0].revision,1);
    const token=crypto.randomUUID();
    const second=await commit(db,project,1,'published',draft,published,token);
    assert.deepEqual(await commit(db,project,1,'published',draft,published,token),second);
    assert.equal(second.published_version,2);
    const edited={...draft,title:'Unpublished edit'};
    await commit(db,project,2,'draft',edited);
    await as(db,other);
    assert.deepEqual(await read(db,'select snapshot from public.lit_studio_drafts'),[]);
    await assert.rejects(commit(db,project,3,'draft',edited),/Draft unavailable/);
    assert.deepEqual(await read(db,'select version_no, plain_text from public.lit_work_versions'),[{version_no:2,plain_text:'Public text'}]);
    assert.deepEqual(await read(db,"select name from storage.objects where bucket_id='lit-work-assets' order by name"),[{name:inlineAsset},{name:legacyAsset},{name:asset}]);
    await assert.rejects(read(db,"select reviewer_id from public.lit_reviews"),/permission denied/);
    await as(db,'','anon');
    assert.deepEqual(await read(db,"select name from storage.objects where bucket_id='lit-work-assets'"),[]);
    await as(db,author);
    assert.equal((await read(db,"select name from storage.objects where bucket_id='lit-work-assets'")).length,4);
    await assert.rejects(read(db,'update public.lit_work_versions set plain_text=\'Edited directly\''),/permission denied/);
    await commit(db,project,3,'evaluation',edited,{title:'Excerpt',kind:'story',excerpt:'Only this excerpt',evaluationMeta:{kind:'story',genres:['Фэнтези']}});
    const [open]=await read(db,'select id from public.lit_work_versions where evaluation_open');
    await as(db,reader);
    assert.deepEqual((await read(db,'select plain_text from public.lit_list_evaluation_excerpts()')).map(row=>row.plain_text),['Only this excerpt']);
    assert.deepEqual(await read(db,"select plain_text from public.lit_list_evaluation_excerpts(24,0,'{\"genres\":[\"Поэзия\"]}')"),[]);
    assert.equal((await read(db,"select plain_text from public.lit_list_evaluation_excerpts(24,0,'{\"kinds\":[\"story\"]}')")).length,1);
    const payload={work_id:project,version_id:open.id,scope:'evaluation',anonymous:true,rating:5,
      body:'Подробная рецензия на отдельно опубликованный отрывок.',category_ratings:{},annotations:[]};
    const [saved]=await read(db,'select public.lit_save_work_review($1) as result',[payload]);
    assert.ok(saved.result.id);
    await as(db,author);
    assert.deepEqual(await read(db,'select reviewer_id from public.lit_list_work_reviews($1,100,0)',[[project]]),[{reviewer_id:null}]);
    await commit(db,project,4,'close',edited);
    await as(db,reader);
    assert.deepEqual(await read(db,'select plain_text from public.lit_list_evaluation_excerpts()'),[]);
    await assert.rejects(read(db,'select public.lit_save_work_review($1)',[payload]),/closed for reviews/);
    assert.deepEqual(await read(db,'select id, reviewer_id from public.lit_list_work_reviews($1,100,0)',[[project]]),
      [{id:saved.result.id,reviewer_id:reader}]);
    await as(db,author);
    const fragment=crypto.randomUUID();
    const fragmentDraft={creationType:'fragment',title:'Fragment',privateNote:'not public'};
    const opening=await commit(db,fragment,0,'evaluation',fragmentDraft,{title:'Fragment',excerpt:'Public fragment'});
    await commit(db,fragment,1,'draft',{...fragmentDraft,title:'A draft amendment'});
    const again=await commit(db,fragment,2,'evaluation',fragmentDraft,{title:'Fragment 2',excerpt:'New fragment'});
    assert.notEqual(again.fragment_id,opening.fragment_id);
    await commit(db,fragment,3,'close',fragmentDraft);
    await as(db,reader);
    assert.deepEqual(await read(db,'select * from public.lit_list_evaluation_excerpts()'),[]);
    await db.exec('reset role');
    assert.equal((await read(db,"select public from storage.buckets where id='lit-work-assets'"))[0].public,false);
    assert.equal((await read(db,"select public from storage.buckets where id='lit-avatars'"))[0].public,true);
  }finally{await db.close();}
});

test('Publishing checkpoints verify revision and author and protect prior editions and reviews',async()=>{
  const db=new PGlite();
  try{
    await setup(db);
    await db.exec(await migration('20261129220016_publishing_checkpoints'));
    await as(db,author);
    const first={creationType:'work',title:'Versioned work',documentPages:[],bookPages:[],content:'First private draft',
      planning:{cards:[{name:'PRIVATE CHARACTER'}]}};
    const saved=await commit(db,project,0,'draft',first);
    assert.equal(saved.revision,1);
    const id=crypto.randomUUID();
    const checkpoint=(draft,revision,key,name='First snapshot')=>read(db,'select public.lit_create_studio_checkpoint($1,$2,$3,$4,$5) as result',
      [draft,revision,key,name,'Private comment']);
    await assert.rejects(checkpoint(project,2,id),error=>error.code==='PT409');
    await checkpoint(project,1,id);
    await assert.rejects(checkpoint(project,1,id,'Different name'),/Checkpoint unavailable/);
    await as(db,other);
    assert.deepEqual(await read(db,'select snapshot from public.lit_studio_checkpoints'),[]);
    await assert.rejects(checkpoint(project,1,crypto.randomUUID()),/Draft unavailable/);
    await as(db,'','anon');
    await assert.rejects(read(db,'select * from public.lit_studio_checkpoints'),/permission denied/);
    await as(db,author);
    const exposed={title:'Versioned work',kind:'story',plainText:'Published text',genres:[],topics:[],
      content:{editorMode:'document',documentPages:[],publication:{reviews:'open'}}};
    await commit(db,project,1,'published',first,exposed);
    const [old]=await read(db,'select id from public.lit_work_versions where version_no=2');
    await as(db,reader);
    const oldReview={work_id:project,version_id:old.id,scope:'full',anonymous:false,rating:5,body:'Original full review of the published manuscript',category_ratings:{},annotations:[]};
    const [review]=await read(db,'select public.lit_save_work_review($1) as result',[oldReview]);
    assert.ok(review.result.id);
    await as(db,author);
    await commit(db,project,2,'published',{...first,content:'New private draft'},
      {...exposed,plainText:'Second public text',content:{...exposed.content,publication:{reviews:'closed'}}});
    await checkpoint(project,1,id);
    const [kept]=await read(db,'select snapshot from public.lit_studio_checkpoints where id=$1',[id]);
    assert.equal(kept.snapshot.content,first.content);
    assert.equal(kept.snapshot.planning.cards[0].name,'PRIVATE CHARACTER');
    const [latest]=await read(db,'select id from public.lit_work_versions where version_no=3');
    await as(db,reader);
    await assert.rejects(read(db,'select public.lit_save_work_review($1)',[{...oldReview,version_id:latest.id}]),/closed for reviews/);
    const reviews=await read(db,'select version_id from public.lit_list_work_reviews($1,10,0)',[[project]]);
    assert.deepEqual(reviews,[{version_id:old.id}]);
    const publicRows=await read(db,'select content,plain_text from public.lit_work_versions order by version_no');
    assert.equal(publicRows[0].plain_text,'Published text');
    assert.doesNotMatch(JSON.stringify(publicRows),/PRIVATE CHARACTER|Private comment/);
  }finally{await db.close();}
});
