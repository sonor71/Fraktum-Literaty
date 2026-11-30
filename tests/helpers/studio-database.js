import fs from 'node:fs/promises';

export const author='10000000-0000-4000-8000-000000000001';
export const reader='10000000-0000-4000-8000-000000000002';
export const other='10000000-0000-4000-8000-000000000003';
export const project='20000000-0000-4000-8000-000000000001';
export const legacyVersion='30000000-0000-4000-8000-000000000001';
export const asset=`${author}/project/published.png`;
export const legacyAsset=`${author}/project/old.png`;
export const inlineAsset=`${author}/project/inline.png`;
export const unused=`${author}/project/private.png`;
export const migration=name=>fs.readFile(new URL(`../../supabase/migrations/${name}.sql`,import.meta.url),'utf8');

// The missing pre-v0.19 schema is represented by a deliberately permissive test
// fixture. Its RLS proves the restrictive migration adds a real privacy boundary.
export async function setup(db){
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

export async function as(db,subject,role='authenticated'){
  await db.exec(`reset role;set request.jwt.claim.sub='${subject}';set role ${role};`);
}
export async function read(db,sql,args=[]){return (await db.query(sql,args)).rows;}
export async function commit(db,id,revision,action,snapshot,published={},mutation=crypto.randomUUID()){
  const rows=await read(db,'select public.lit_save_studio_draft($1,$2,$3,$4,$5,$6) as result',[id,revision,mutation,snapshot,action,published]);
  return rows[0].result;
}
