-- Additive release migration. Requires the reconciled Literature baseline.
begin;

create schema if not exists lit_private;
revoke all on schema lit_private from public;
grant usage on schema lit_private to anon, authenticated;

create table public.lit_studio_drafts (
  id uuid primary key,
  author_id uuid not null references public.lit_profiles(id) on delete cascade,
  work_id uuid unique references public.lit_works(id) on delete set null,
  fragment_id uuid unique references public.lit_fragments(id) on delete set null,
  revision bigint not null check (revision > 0),
  mutation_id uuid not null,
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  updated_at timestamptz not null default now()
);
create index lit_studio_drafts_author_id on public.lit_studio_drafts(author_id, id);
alter table public.lit_studio_drafts enable row level security;
revoke all on public.lit_studio_drafts from public, anon, authenticated;
grant select on public.lit_studio_drafts to authenticated;
create policy studio_draft_owner on public.lit_studio_drafts for select to authenticated
  using (author_id = (select auth.uid()));

-- Legacy permissive policies may still exist. These guards apply in addition.
alter table public.lit_works enable row level security;
alter table public.lit_work_versions enable row level security;
alter table public.lit_reviews enable row level security;
create policy foundation_work_read on public.lit_works for select to anon, authenticated
  using (status = 'published' or author_id = (select auth.uid()));
create policy foundation_work_visibility on public.lit_works as restrictive for select to anon, authenticated
  using (status = 'published' or author_id = (select auth.uid()));
create index if not exists lit_foundation_version_public on public.lit_work_versions(work_id, version_no desc) where published_at is not null;
create index if not exists lit_foundation_version_evaluation on public.lit_work_versions(work_id, created_at desc) where evaluation_open;
create policy foundation_version_read on public.lit_work_versions for select to anon, authenticated
  using (exists (select 1 from public.lit_works w where w.id = work_id
    and (w.author_id = (select auth.uid()) or (w.status = 'published' and lit_work_versions.published_at is not null))));
create policy foundation_version_visibility on public.lit_work_versions as restrictive for select to anon, authenticated
  using (exists (select 1 from public.lit_works w where w.id = work_id
    and (w.author_id = (select auth.uid()) or (w.status = 'published' and lit_work_versions.published_at is not null))));
alter table public.lit_fragments add column studio_draft_id uuid;
create policy foundation_fragment_visibility on public.lit_fragments as restrictive for select to anon, authenticated
  using (author_id = (select auth.uid()) or (visibility = 'public' and published_at is not null));

revoke insert, update, delete on public.lit_works, public.lit_work_versions, public.lit_fragments
  from public, anon, authenticated;
-- Protect against surviving column-level privileges in the legacy schema.
do $$
declare target text;
begin
  foreach target in array array['lit_works','lit_work_versions','lit_fragments','lit_reviews'] loop
    execute format('create policy foundation_rpc_insert on public.%I as restrictive for insert to anon, authenticated with check (false)', target);
    execute format('create policy foundation_rpc_update on public.%I as restrictive for update to anon, authenticated using (false)', target);
  end loop;
  foreach target in array array['lit_works','lit_work_versions','lit_fragments'] loop
    execute format('create policy foundation_rpc_delete on public.%I as restrictive for delete to anon, authenticated using (false)', target);
  end loop;
end;
$$;
revoke execute on function public.lit_replace_work_taxonomy(uuid,bigint,bigint[],bigint[],bigint[])
  from public, anon, authenticated;

create function lit_private.is_verified_author()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.lit_profiles
    where id = (select auth.uid()) and account_role = 'author' and author_verified);
$$;
revoke all on function lit_private.is_verified_author() from public;

-- The draft revision, publication, taxonomy and evaluation transitions commit together.
create function public.lit_save_studio_draft(
  p_id uuid, p_revision bigint, p_mutation uuid, p_snapshot jsonb,
  p_action text, p_public jsonb
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  draft public.lit_studio_drafts;
  work public.lit_works;
  work_values public.lit_works;
  next_version integer;
  published_version integer;
  excerpt text;
  is_fragment boolean := p_snapshot->>'creationType' = 'fragment';
  is_open boolean;
begin
  if actor_id is null or not lit_private.is_verified_author() then
    raise exception 'Verified author required' using errcode = '42501';
  end if;
  if p_id is null or p_revision is null or p_revision < 0 or p_mutation is null
     or p_action is null or p_action not in ('draft','published','evaluation','close')
     or jsonb_typeof(p_snapshot) is distinct from 'object'
     or jsonb_typeof(p_public) is distinct from 'object' then
    raise exception 'Invalid Studio request' using errcode = '22023';
  end if;

  -- Lock absent identities too. Two first saves cannot create duplicate rows.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_id::text, 0));
  select * into draft from public.lit_studio_drafts where id = p_id for update;
  if found then
    if draft.author_id <> actor_id then
      raise exception 'Draft unavailable' using errcode = '42501';
    end if;
  else
    draft.id := p_id;
    draft.author_id := actor_id;
    draft.revision := 0;
    if is_fragment then
      select id into draft.fragment_id from public.lit_fragments where id = p_id and author_id = actor_id;
    else
      select id into draft.work_id from public.lit_works where id = p_id and author_id = actor_id;
    end if;
  end if;

  if draft.mutation_id is distinct from p_mutation then
    if draft.revision <> p_revision then
      raise sqlstate 'PT409' using message = 'Studio draft revision conflict';
    end if;
    if (draft.work_id is not null and is_fragment) or (draft.fragment_id is not null and not is_fragment) then
      raise exception 'Draft type cannot change' using errcode = '22023';
    end if;

    if p_action in ('published','evaluation') and not is_fragment then
      if draft.work_id is null then
        work_values := pg_catalog.jsonb_populate_record(null::public.lit_works,
          jsonb_build_object('kind', p_public->>'kind'));
        insert into public.lit_works (id, author_id, title, kind, status)
        values (p_id, actor_id, p_public->>'title', work_values.kind, 'draft')
        returning id into draft.work_id;
      end if;
      select * into strict work from public.lit_works
        where id = draft.work_id and author_id = actor_id for update;
      if work.status not in ('draft','published') then
        raise exception 'Work is unavailable for publication' using errcode = '42501';
      end if;
      select coalesce(max(version_no), 0) + 1 into next_version
        from public.lit_work_versions where work_id = work.id;
    end if;

    if p_action = 'published' then
      if is_fragment or nullif(btrim(p_public->>'plainText'), '') is null then
        raise exception 'A complete work needs text' using errcode = '22023';
      end if;
      work_values := pg_catalog.jsonb_populate_record(null::public.lit_works, jsonb_build_object(
        'kind', p_public->>'kind', 'genres', coalesce(p_public->'genres','[]'),
        'topics', coalesce(p_public->'topics','[]'),
        'content_rating', coalesce(p_public->>'contentRating','general'),
        'cover_path', nullif(p_public->>'cover','')));
      update public.lit_works
        set title = p_public->>'title', summary = coalesce(p_public->>'summary',''), kind = work_values.kind,
            genres = work_values.genres, topics = work_values.topics, cover_path = work_values.cover_path,
            content_rating = work_values.content_rating, status = 'published',
            published_at = coalesce(work.published_at, now())
        where id = work.id;
      insert into public.lit_work_versions
        (work_id, created_by, version_no, title, content, plain_text, evaluation_open, evaluation_excerpt, evaluation_meta, published_at)
      values (work.id, actor_id, next_version, p_public->>'title', p_public->'content',
        p_public->>'plainText', false, '', '{}', now());
      perform public.lit_replace_work_taxonomy(work.id, (p_public->>'formatId')::bigint,
        array(select value::bigint from jsonb_array_elements_text(coalesce(p_public->'genreIds','[]'))),
        array(select value::bigint from jsonb_array_elements_text(coalesce(p_public->'audienceIds','[]'))),
        array(select value::bigint from jsonb_array_elements_text(coalesce(p_public->'tagIds','[]'))));
    elsif p_action = 'evaluation' then
      excerpt := nullif(btrim(p_public->>'excerpt'), '');
      if excerpt is null then
        raise exception 'An evaluation excerpt is required' using errcode = '22023';
      end if;
      if is_fragment then
        if draft.fragment_id is not null then
          update public.lit_fragments set evaluation_open = false, studio_draft_id = p_id
            where id = draft.fragment_id and author_id = actor_id;
        end if;
        insert into public.lit_fragments (id, author_id, title, plain_text, visibility, evaluation_open, published_at, studio_draft_id)
        values (case when draft.fragment_id is null then p_id else gen_random_uuid() end,
          actor_id, p_public->>'title', excerpt, 'public', true, now(), p_id)
        returning id into draft.fragment_id;
      else
        update public.lit_work_versions set evaluation_open = false where work_id = work.id and evaluation_open;
        insert into public.lit_work_versions
          (work_id, created_by, version_no, title, content, plain_text, evaluation_open, evaluation_excerpt, evaluation_meta)
        values (work.id, actor_id, next_version, p_public->>'title', '{}', excerpt, true, excerpt,
          coalesce(p_public->'evaluationMeta','{}'));
      end if;
    elsif p_action = 'close' then
      update public.lit_work_versions set evaluation_open = false where work_id = draft.work_id and evaluation_open;
      update public.lit_fragments set evaluation_open = false, updated_at = now()
        where id = draft.fragment_id and author_id = actor_id;
    end if;

    insert into public.lit_studio_drafts (id, author_id, work_id, fragment_id, revision, mutation_id, snapshot)
    values (p_id, actor_id, draft.work_id, draft.fragment_id, draft.revision + 1, p_mutation, p_snapshot)
    on conflict (id) do update set work_id = excluded.work_id, fragment_id = excluded.fragment_id,
      revision = excluded.revision, mutation_id = excluded.mutation_id, snapshot = excluded.snapshot, updated_at = now()
    returning * into draft;
  end if;

  select max(v.version_no) into published_version from public.lit_work_versions v
    join public.lit_works w on w.id = v.work_id
    where v.work_id = draft.work_id and v.published_at is not null and w.status = 'published';
  select exists (select 1 from public.lit_work_versions where work_id = draft.work_id and evaluation_open)
    or exists (select 1 from public.lit_fragments where id = draft.fragment_id and evaluation_open and visibility = 'public')
    into is_open;
  return jsonb_build_object('id',draft.id,'work_id',draft.work_id,'fragment_id',draft.fragment_id,
    'revision',draft.revision,'mutation_id',draft.mutation_id,'published_version',published_version,'evaluation_open',is_open);
end;
$$;
revoke all on function public.lit_save_studio_draft(uuid,bigint,uuid,jsonb,text,jsonb) from public, anon;
grant execute on function public.lit_save_studio_draft(uuid,bigint,uuid,jsonb,text,jsonb) to authenticated;

create function public.lit_list_evaluation_excerpts(
  p_limit integer default 24, p_offset integer default 0, p_filters jsonb default '{}'
)
returns table(version_id uuid, work_id uuid, fragment_id uuid, version_no integer,
  title text, plain_text text, created_at timestamptz, kind text, genres text[])
language sql stable security definer set search_path = ''
as $$
  select * from (
    select v.id, v.work_id, null::uuid, v.version_no::integer, v.title, v.evaluation_excerpt, v.created_at,
      coalesce(v.evaluation_meta->>'kind',case when w.status = 'published' then w.kind::text end),
      case when jsonb_typeof(v.evaluation_meta->'genres') = 'array'
        then array(select value from jsonb_array_elements_text(v.evaluation_meta->'genres') where value is not null)
        when w.status = 'published' then coalesce(w.genres,'{}'::text[]) else '{}'::text[] end
      from public.lit_work_versions v join public.lit_works w on w.id = v.work_id
      where auth.uid() is not null and w.author_id <> auth.uid() and w.status in ('draft','published')
        and v.evaluation_open and nullif(btrim(v.evaluation_excerpt),'') is not null
    union all
    select f.version_id, f.work_id, f.id, null::integer, f.title, f.plain_text, f.published_at,
      'fragment'::text, '{}'::text[]
      from public.lit_fragments f where auth.uid() is not null and f.author_id <> auth.uid()
        and f.visibility = 'public' and f.published_at is not null and f.evaluation_open
  ) as excerpts(version_id,work_id,fragment_id,version_no,title,plain_text,created_at,kind,genres)
  where (coalesce(p_filters->'kinds','[]') = '[]' or (p_filters->'kinds') ? excerpts.kind)
    and (coalesce(p_filters->'genres','[]') = '[]' or (p_filters->'genres') ?| excerpts.genres)
    and case p_filters->>'length'
          when 'tiny' then char_length(excerpts.plain_text) <= 1800
          when 'short' then char_length(excerpts.plain_text) between 1801 and 4500
          else true end
  order by excerpts.created_at desc, excerpts.version_id, excerpts.fragment_id
  limit greatest(1,least(p_limit,50)) offset greatest(0,p_offset);
$$;
revoke all on function public.lit_list_evaluation_excerpts(integer,integer,jsonb) from public, anon;
grant execute on function public.lit_list_evaluation_excerpts(integer,integer,jsonb) to authenticated;

create or replace function public.lit_create_evaluation_session(p_target_count integer)
returns table(session_id uuid,item_id integer,work_id uuid,version_id uuid,title text,plain_text text)
language plpgsql security definer set search_path=pg_catalog,public as $$
declare me uuid:=auth.uid(); sid uuid; available integer;
begin
 if me is null then raise exception 'authentication required'; end if;
 if p_target_count not between 1 and 50 then raise exception 'target count must be 1..50'; end if;
 select count(*) into available from lit_work_versions v join lit_works w on w.id=v.work_id where v.evaluation_open and w.status in ('draft','published') and nullif(btrim(v.evaluation_excerpt),'') is not null and w.author_id<>me;
 if available<p_target_count then raise exception 'not enough evaluation items'; end if;
 insert into lit_evaluation_sessions(user_id,target_count) values(me,p_target_count) returning id into sid;
 insert into lit_evaluation_session_items(session_id,position,work_id,version_id,status)
 select sid,row_number() over(order by coalesce(review_stats.total,0),v.created_at desc)::integer,w.id,v.id,'pending'
 from lit_work_versions v join lit_works w on w.id=v.work_id
 left join lateral(select count(*) total from lit_reviews r where r.version_id=v.id) review_stats on true
 where v.evaluation_open and w.status in ('draft','published') and nullif(btrim(v.evaluation_excerpt),'') is not null and w.author_id<>me order by coalesce(review_stats.total,0),v.created_at desc limit p_target_count;
 insert into lit_evaluation_preferences(user_id,default_mode,default_batch_size) values(me,'session',p_target_count)
 on conflict(user_id) do update set default_batch_size=excluded.default_batch_size,default_mode='session',updated_at=now();
 return query select sid,i.position,i.work_id,i.version_id,v.title,v.evaluation_excerpt from lit_evaluation_session_items i join lit_works w on w.id=i.work_id join lit_work_versions v on v.id=i.version_id where i.session_id=sid order by i.position;
end $$;
revoke all on function public.lit_create_evaluation_session(integer) from public, anon;grant execute on function public.lit_create_evaluation_session(integer) to authenticated;

-- Full reviews remain available for published versions; evaluation writes serialize
-- against closing or replacing the session. Updates cannot change review identity.
create function lit_private.check_review_target()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare author uuid; work_status text; open boolean; published timestamptz;
begin
  if tg_op = 'UPDATE' then
    if (old.reviewer_id,old.work_id,old.version_id,old.scope) is distinct from
       (new.reviewer_id,new.work_id,new.version_id,new.scope) then
      raise exception 'Review target is immutable' using errcode = '42501';
    end if;
  end if;
  select v.evaluation_open, v.published_at, w.author_id, w.status
    into open, published, author, work_status
    from public.lit_work_versions v join public.lit_works w on w.id = v.work_id
    where v.id = new.version_id and w.id = new.work_id for share of v;
  if not found or new.reviewer_id = author or
     (new.scope = 'evaluation' and (open is not true or work_status is null or work_status not in ('draft','published'))) or
     (new.scope = 'full' and (published is null or work_status <> 'published')) or
     new.scope is null or new.scope not in ('full','evaluation') then
    raise exception 'This version is closed for reviews' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function lit_private.check_review_target() from public;
create trigger foundation_review_target before insert or update on public.lit_reviews
  for each row execute function lit_private.check_review_target();
-- Anonymous reviewer identities are never sent to other readers by this API.
revoke select, insert, update on public.lit_reviews from public, anon, authenticated;
revoke select(reviewer_id) on public.lit_reviews from public, anon, authenticated;
grant select (id, work_id, version_id, scope) on public.lit_reviews to authenticated;

create function public.lit_list_work_reviews(p_works uuid[], p_limit integer, p_offset integer)
returns table(id uuid, reviewer_id uuid, work_id uuid, version_id uuid, version_no integer,
  scope text, anonymous boolean, rating integer, category_ratings jsonb, body text, annotations jsonb, created_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select r.id, case when not r.anonymous or r.reviewer_id = auth.uid() then r.reviewer_id end,
    r.work_id, r.version_id, v.version_no::integer, r.scope::text, r.anonymous, r.rating::integer,
    to_jsonb(r.category_ratings), r.body, to_jsonb(r.annotations), r.created_at
  from public.lit_reviews r
    join public.lit_work_versions v on v.id = r.version_id and v.work_id = r.work_id
    join public.lit_works w on w.id = r.work_id
  where auth.uid() is not null and r.work_id = any(p_works)
    and (r.reviewer_id = auth.uid() or w.author_id = auth.uid()
      or (r.scope = 'full' and w.status = 'published' and v.published_at is not null))
  order by r.id limit greatest(1,least(p_limit,100)) offset greatest(0,p_offset);
$$;
revoke all on function public.lit_list_work_reviews(uuid[],integer,integer) from public, anon;
grant execute on function public.lit_list_work_reviews(uuid[],integer,integer) to authenticated;

create function public.lit_save_work_review(p_review jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare input public.lit_reviews; result public.lit_reviews; actor uuid := auth.uid();
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  input := jsonb_populate_record(null::public.lit_reviews, p_review);
  if input.version_id is null or input.work_id is null or input.scope is null
    or input.rating is null or input.rating not between 1 and 5 or
    char_length(btrim(coalesce(input.body,''))) < 30 then
    raise exception 'A review requires a valid target, rating and text' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text||':'||input.version_id::text||':'||input.scope::text, 17));
  select * into result from public.lit_reviews
    where reviewer_id = actor and work_id = input.work_id and version_id = input.version_id and scope = input.scope
    order by created_at,id limit 1;
  if found then
    update public.lit_reviews set anonymous = coalesce(input.anonymous,false), rating = input.rating,
      category_ratings = input.category_ratings, body = input.body, annotations = input.annotations,
      updated_at = now() where id = result.id returning * into result;
  else
    insert into public.lit_reviews(reviewer_id,work_id,version_id,scope,anonymous,rating,category_ratings,body,annotations)
      values(actor,input.work_id,input.version_id,input.scope,coalesce(input.anonymous,false),input.rating,
        input.category_ratings,input.body,input.annotations) returning * into result;
  end if;
  return jsonb_build_object('id',result.id,'created_at',result.created_at);
end;
$$;
revoke all on function public.lit_save_work_review(jsonb) from public, anon;
grant execute on function public.lit_save_work_review(jsonb) to authenticated;

create function lit_private.check_annotation_target()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.fragment_id is not null then
    perform 1 from public.lit_fragments f where f.id = new.fragment_id
      and f.author_id <> new.reviewer_id and f.visibility = 'public' and f.evaluation_open
      and f.work_id is not distinct from new.work_id and f.version_id is not distinct from new.version_id
      for share;
  else
    perform 1 from public.lit_work_versions v join public.lit_works w on w.id = v.work_id
      where v.id = new.version_id and w.id = new.work_id and w.author_id <> new.reviewer_id
      and ((w.status = 'published' and v.published_at is not null)
        or (w.status in ('draft','published') and v.evaluation_open)) for share of v;
  end if;
  if not found then raise exception 'This version is closed for annotations' using errcode = '42501'; end if;
  return new;
end;
$$;
revoke all on function lit_private.check_annotation_target() from public;
create trigger foundation_annotation_target before insert on public.lit_review_annotations
  for each row execute function lit_private.check_annotation_target();

-- Only objects used on the active pages of an explicitly published snapshot are
-- available to signed-in readers. An unused media-library entry grants no access.
create function lit_private.published_work_asset(p_path text)
returns boolean language sql stable security definer set search_path = ''
as $$
  with path as (select '/storage/v1/object/public/lit-work-assets/' || p_path as legacy_suffix)
  select exists (
    select 1 from public.lit_works w cross join path
    where w.status = 'published' and w.author_id::text = split_part(p_path,'/',1)
      and (w.cover_path = '/__lit_work_asset__/' || p_path
        or right(w.cover_path,length(path.legacy_suffix)) = path.legacy_suffix or exists (
        select 1 from public.lit_work_versions v
        where v.work_id = w.id and v.published_at is not null
          and (jsonb_path_exists(
            case when v.content->>'editorMode' = 'book' then v.content->'bookPages' else v.content->'documentPages' end,
            'lax $[*].canvas.**.assetPath ? (@ == $path)', jsonb_build_object('path',p_path))
          or jsonb_path_exists(
            case when v.content->>'editorMode' = 'book' then v.content->'bookPages' else v.content->'documentPages' end,
            'lax $[*].canvas.**.storagePath ? (@ == $path)', jsonb_build_object('path',p_path))
          or exists (
            select 1 from jsonb_path_query(
              case when v.content->>'editorMode' = 'book' then v.content->'bookPages' else v.content->'documentPages' end,
              'lax $[*].canvas.** ? (@.type == "image" || exists(@.background.image))') as media(value)
            where right(coalesce(media.value->>'url',media.value->>'src',media.value#>>'{background,image}'),
              length(path.legacy_suffix)) = path.legacy_suffix
          ))
      ))
  );
$$;
revoke all on function lit_private.published_work_asset(text) from public;
grant execute on function lit_private.published_work_asset(text) to authenticated;
create policy foundation_work_assets_read on storage.objects for select to authenticated using (
  bucket_id = 'lit-work-assets' and ((select auth.uid())::text = split_part(name,'/',1) or lit_private.published_work_asset(name)));
create policy foundation_work_assets_private on storage.objects as restrictive for select to authenticated using (
  bucket_id <> 'lit-work-assets' or ((select auth.uid())::text = split_part(name,'/',1) or lit_private.published_work_asset(name)));
create policy foundation_work_assets_no_anon on storage.objects as restrictive for select to anon
  using (bucket_id <> 'lit-work-assets');
create policy foundation_work_assets_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'lit-work-assets' and (select auth.uid())::text = split_part(name,'/',1));
create policy foundation_work_assets_insert_owner on storage.objects as restrictive for insert to anon, authenticated
  with check (bucket_id <> 'lit-work-assets' or (select auth.uid())::text = split_part(name,'/',1));
create policy foundation_work_assets_immutable on storage.objects as restrictive for update to anon, authenticated
  using (bucket_id <> 'lit-work-assets') with check (bucket_id <> 'lit-work-assets');
create policy foundation_work_assets_preserve on storage.objects as restrictive for delete to anon, authenticated
  using (bucket_id <> 'lit-work-assets');
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('lit-work-assets','lit-work-assets',false,12000000,array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do update set public = false;

commit;
