begin;

create table lit_private.admin_sanctions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.lit_profiles(id),
  kind text not null check(kind in ('warning','publish','comment','communities','messenger','calls','bots','account','verification','bot_review')),
  reason text not null check(length(reason) between 2 and 1600),
  decided_by uuid not null,
  report_id uuid references public.lit_reports(id),
  subject_id uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  check(expires_at is null or expires_at>created_at)
);
create index admin_active_sanctions_idx on lit_private.admin_sanctions(user_id,kind,expires_at) where revoked_at is null;
create table lit_private.admin_content_rules (
  kind text not null check(kind in ('work','version','fragment','post','comment','review','entry','reply','wiki','community','post_media')),
  object_id uuid not null,
  mode text not null check(mode in ('hidden','restricted','changes')),
  reason text not null,
  decided_by uuid not null,
  updated_at timestamptz not null default now(),
  primary key(kind,object_id)
);
create table lit_private.admin_community_controls (
  community_id uuid primary key references public.lit_communities(id),
  limit_posts boolean not null default false,
  limit_join boolean not null default false,
  suspended boolean not null default false,
  blocked boolean not null default false
);
create table lit_private.admin_rate_windows (
  actor_id uuid not null references public.lit_profiles(id) on delete cascade,
  area text not null,
  opened_at timestamptz not null,
  operations integer not null check(operations>0),
  primary key(actor_id,area)
);
create table lit_private.admin_flags (key text primary key, enabled boolean not null);
insert into lit_private.admin_flags values
  ('registration',true),('publication',true),('communities',true),('voice',true),('bots',true),
  ('bot_catalog',true),('wiki',true),('invites',true),('maintenance',false),('public_beta',false);
-- Managed externally after jurisdiction and provider review. The browser has no write grant.
create table lit_private.admin_age_rules (
  region text primary key check(region='default' or region ~ '^[A-Z]{2}$'),
  adult_allowed boolean not null default false
);
insert into lit_private.admin_age_rules(region) values('default');
create table lit_private.admin_age_attestations (
  user_id uuid primary key references public.lit_profiles(id) on delete cascade,
  region text not null references lit_private.admin_age_rules(region),
  expires_at timestamptz not null
);
alter table public.lit_fragments add column content_rating text not null default 'general'
  check(content_rating in ('general','teen','mature','adult_18'));
alter table public.lit_work_versions add column content_rating text not null default 'general'
  check(content_rating in ('general','teen','mature','adult_18'));
update public.lit_work_versions v
  set content_rating=case w.content_rating when '18+' then 'adult_18' else w.content_rating end
  from public.lit_works w where w.id=v.work_id and w.content_rating in ('teen','mature','adult_18','18+');
alter table public.lit_posts add column content_rating text not null default 'general'
  check(content_rating in ('general','teen','mature','adult_18'));
alter table lit_private.bot_apps add column moderation_state text not null default 'private'
  check(moderation_state in ('private','pending','approved','rejected','suspended','blocked'));
update lit_private.bot_apps set moderation_state='pending' where listed;

do $$
declare rel text;
begin
  foreach rel in array array['admin_sanctions','admin_content_rules','admin_community_controls','admin_rate_windows','admin_flags','admin_age_rules','admin_age_attestations'] loop
    execute format('alter table lit_private.%I enable row level security',rel);
    execute format('revoke all on lit_private.%I from public,anon,authenticated',rel);
  end loop;
end
$$;

create function lit_private.admin_blocked(p_actor uuid,p_area text)
returns boolean language sql stable set search_path=''
as $$
  select exists(select from lit_private.admin_sanctions where user_id=p_actor and kind in ('account',p_area) and kind<>'warning'
    and revoked_at is null and (expires_at is null or expires_at>now()))
$$;

create function lit_private.admin_flag(p_key text)
returns boolean language sql stable set search_path=''
as $$select coalesce((select enabled from lit_private.admin_flags where key=p_key),false)$$;

create function lit_private.admin_rate(p_actor uuid,p_area text,p_limit integer,p_window interval)
returns void language plpgsql set search_path=''
as $$
declare at_time timestamptz:=clock_timestamp();
begin
  insert into lit_private.admin_rate_windows as w(actor_id,area,opened_at,operations)
    values(p_actor,p_area,at_time,1)
  on conflict(actor_id,area) do update set
    operations=case when w.opened_at<=at_time-p_window then 1 else w.operations+1 end,
    opened_at=case when w.opened_at<=at_time-p_window then at_time else w.opened_at end
    where w.opened_at<=at_time-p_window or w.operations<p_limit;
  if not found then raise sqlstate 'PT429' using message='Слишком много действий. Повторите позже.'; end if;
end
$$;
revoke all on function lit_private.admin_rate(uuid,text,integer,interval) from public,anon,authenticated;

create function lit_private.admin_guard(p_actor uuid,p_area text,p_flag text default null)
returns void language plpgsql stable set search_path=''
as $$
begin
  if lit_private.admin_blocked(p_actor,p_area) then raise insufficient_privilege using message='Это действие ограничено решением модерации'; end if;
  if lit_private.admin_flag('maintenance') or (p_flag is not null and not lit_private.admin_flag(p_flag)) then
    raise sqlstate 'PT503' using message='Эта операция временно недоступна';
  end if;
end
$$;

create or replace function lit_private.admin_require(p_permission text,p_fresh boolean default false)
returns uuid language plpgsql stable set search_path=''
as $$
declare actor uuid:=auth.uid();
begin
  if actor is null or not lit_private.admin_has(actor,p_permission) or lit_private.admin_blocked(actor,'account') then
    raise insufficient_privilege using message='Недостаточно административных полномочий';
  end if;
  if not lit_private.admin_session(actor,p_fresh) then raise sqlstate 'PT401' using message='Откройте свежую сессию FRAKTUM и повторите действие'; end if;
  return actor;
end
$$;

-- Grants only a visibility predicate to RLS, never a lookup of the moderator or case.
create function lit_private.admin_visible(p_kind text,p_id uuid,p_rating text default null)
returns boolean language sql stable security definer set search_path=''
as $$
  select (coalesce(p_rating,'general') not in ('adult_18','18+') or exists(
    select from lit_private.admin_age_attestations a join lit_private.admin_age_rules r on r.region=a.region
    where a.user_id=auth.uid() and a.expires_at>now() and r.adult_allowed))
    and not exists(select from lit_private.admin_content_rules x where x.kind=p_kind and x.object_id=p_id
      and (x.mode in ('hidden','changes') or x.mode='restricted' and auth.uid() is null))
$$;

create function lit_private.admin_public_work(p_id uuid,p_version uuid default null)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select from public.lit_works w where w.id=p_id and w.status='published'
    and lit_private.admin_visible('work',w.id,w.content_rating)
    and case when p_version is null then coalesce((
      select lit_private.admin_visible('version',v.id,v.content_rating) from public.lit_work_versions v
      where v.work_id=w.id and v.published_at is not null order by v.version_no desc,v.id limit 1),true)
    else exists(select from public.lit_work_versions v where v.id=p_version and v.work_id=w.id
      and v.published_at is not null and lit_private.admin_visible('version',v.id,v.content_rating)) end)
$$;

create function lit_private.admin_open_excerpt(p_work uuid,p_version uuid)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select from public.lit_work_versions v join public.lit_works w on w.id=v.work_id
    where v.work_id=p_work and v.id=p_version and v.evaluation_open
      and lit_private.admin_visible('work',w.id,w.content_rating) and lit_private.admin_visible('version',v.id,v.content_rating))
$$;
revoke all on function lit_private.admin_open_excerpt(uuid,uuid) from public,anon,authenticated;
grant execute on function lit_private.admin_open_excerpt(uuid,uuid) to authenticated;

create function lit_private.admin_thread_access(p_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$select auth.uid() is not null and not lit_private.admin_blocked(auth.uid(),'messenger')
  and lit_private.messenger_member(p_id,auth.uid())$$;

create function lit_private.admin_post_access(p_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select from public.lit_posts p where p.id=p_id and (
    p.author_id=auth.uid() or (
      (p.visibility='public' or (p.visibility='community'
        and lit_private.community_role(p.community_id) is not null
        and not exists(select from lit_private.admin_community_controls c where c.community_id=p.community_id and c.blocked)))
      and lit_private.admin_visible('post',p.id,p.content_rating)
      and (p.work_id is null or lit_private.admin_public_work(p.work_id,p.version_id))
    )))
$$;

create function lit_private.admin_post_asset(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$
  select (auth.uid() is not null and split_part(p_path,'/',1)=auth.uid()::text)
    or exists(select from public.lit_post_media m join public.lit_posts p on p.id=m.post_id
      where m.storage_path=p_path and p.visibility='public' and lit_private.admin_visible('post',p.id,p.content_rating)
        and lit_private.admin_visible('post_media',m.id) and (p.work_id is null or lit_private.admin_public_work(p.work_id,p.version_id)))
$$;

revoke all on function lit_private.admin_blocked(uuid,text),lit_private.admin_flag(text),lit_private.admin_guard(uuid,text,text),
  lit_private.admin_visible(text,uuid,text),lit_private.admin_public_work(uuid,uuid),lit_private.admin_thread_access(uuid),
  lit_private.admin_post_access(uuid),lit_private.admin_post_asset(text) from public,anon,authenticated;
grant execute on function lit_private.admin_visible(text,uuid,text),lit_private.admin_public_work(uuid,uuid),
  lit_private.admin_thread_access(uuid),lit_private.admin_post_access(uuid),lit_private.admin_post_asset(text) to anon,authenticated;

create policy administration_works_read on public.lit_works as restrictive for select to anon,authenticated
  using(author_id=(select auth.uid()) or lit_private.admin_public_work(id));
create policy administration_versions_read on public.lit_work_versions as restrictive for select to anon,authenticated
  using(exists(select from public.lit_works w where w.id=work_id and w.author_id=(select auth.uid()))
    or lit_private.admin_public_work(work_id,id));
create policy administration_fragments_read on public.lit_fragments as restrictive for select to anon,authenticated
  using(author_id=(select auth.uid()) or (lit_private.admin_visible('fragment',id,content_rating)
    and (work_id is null or lit_private.admin_public_work(work_id,version_id))));
create policy administration_posts_read on public.lit_posts as restrictive for select to anon,authenticated
  using(lit_private.admin_post_access(id));
create policy administration_post_media_read on public.lit_post_media as restrictive for select to anon,authenticated
  using(lit_private.admin_post_access(post_id) and lit_private.admin_visible('post_media',id));
create policy administration_comments_read on public.lit_comments as restrictive for select to anon,authenticated
  using(lit_private.admin_visible('comment',id) and (post_id is null or lit_private.admin_post_access(post_id))
    and (work_id is null or lit_private.admin_public_work(work_id)));
create policy administration_reviews_read on public.lit_reviews as restrictive for select to anon,authenticated
  using(lit_private.admin_visible('review',id) and lit_private.admin_public_work(work_id,version_id));
create policy administration_annotations_read on public.lit_review_annotations as restrictive for select to authenticated
  using(exists(select from public.lit_works w where w.id=work_id and w.author_id=(select auth.uid()))
    or (work_id is not null and lit_private.admin_public_work(work_id,version_id))
    or exists(select from public.lit_fragments f where f.id=fragment_id)
    or (reviewer_id=(select auth.uid()) and work_id is not null
      and lit_private.admin_open_excerpt(work_id,version_id)));
create policy administration_messages_read on public.lit_messages as restrictive for select to anon,authenticated
  using(lit_private.admin_thread_access(conversation_id));

update storage.buckets set public=false where id='lit-post-media';
create index if not exists lit_admin_post_media_path_idx on public.lit_post_media(storage_path);
create policy administration_post_asset_read on storage.objects for select to anon,authenticated
  using(bucket_id='lit-post-media' and lit_private.admin_post_asset(name));
create policy administration_post_asset_scope on storage.objects as restrictive for select to anon,authenticated
  using(bucket_id<>'lit-post-media' or lit_private.admin_post_asset(name));
create policy administration_post_asset_upload on storage.objects for insert to authenticated
  with check(bucket_id='lit-post-media' and split_part(name,'/',1)=(select auth.uid())::text);
create policy administration_post_asset_owner on storage.objects as restrictive for insert to anon,authenticated
  with check(bucket_id<>'lit-post-media' or split_part(name,'/',1)=(select auth.uid())::text);

create function lit_private.admin_profile_guard()
returns trigger language plpgsql set search_path=''
as $$
begin
  if current_user in ('anon','authenticated') then
    if tg_op='INSERT' then
      if new.is_admin or new.author_verified then raise insufficient_privilege; end if;
    elsif new.is_admin is distinct from old.is_admin or new.author_verified is distinct from old.author_verified
    then raise insufficient_privilege; end if;
  end if;
  return new;
end
$$;
revoke all on function lit_private.admin_profile_guard() from public,anon,authenticated;
create trigger administration_profile_role_guard before insert or update on public.lit_profiles
  for each row execute function lit_private.admin_profile_guard();

create function lit_private.admin_write_guard()
returns trigger language plpgsql security definer set search_path=''
as $$
declare actor uuid:=auth.uid(); area text:=tg_argv[0]; flag text:=nullif(tg_argv[1],'');
begin
  if actor is null then return new; end if;
  if tg_table_name='lit_works' then
    if new.status<>'published' then return new; end if;
  elsif tg_table_name in ('lit_work_versions','lit_fragments') then
    if new.published_at is null and not new.evaluation_open then return new; end if;
    if tg_op='UPDATE' and new.published_at is not distinct from old.published_at
      and old.evaluation_open and not new.evaluation_open then return new; end if;
  end if;
  perform lit_private.admin_guard(actor,area,flag);
  if tg_table_name='lit_communities' then perform lit_private.admin_rate(actor,'community_create',10,interval '1 hour'); end if;
  return new;
end
$$;
revoke all on function lit_private.admin_write_guard() from public,anon,authenticated;

create trigger administration_profile_registration before insert on public.lit_profiles
  for each row execute function lit_private.admin_write_guard('account','registration');
create trigger administration_publication before insert or update of status,published_at on public.lit_works
  for each row execute function lit_private.admin_write_guard('publish','publication');
create trigger administration_edition before insert or update of published_at,evaluation_open on public.lit_work_versions
  for each row execute function lit_private.admin_write_guard('publish','publication');
create trigger administration_fragment before insert or update of published_at,evaluation_open on public.lit_fragments
  for each row execute function lit_private.admin_write_guard('publish','publication');
create trigger administration_post before insert or update on public.lit_posts
  for each row execute function lit_private.admin_write_guard('publish','');
create trigger administration_comment before insert or update on public.lit_comments
  for each row execute function lit_private.admin_write_guard('comment','');
create trigger administration_review before insert or update on public.lit_reviews
  for each row execute function lit_private.admin_write_guard('comment','');
create trigger administration_community_create before insert on public.lit_communities
  for each row execute function lit_private.admin_write_guard('communities','communities');
create trigger administration_message before insert or update on public.lit_messages
  for each row execute function lit_private.admin_write_guard('messenger','');
create trigger administration_call before insert on public.lit_calls
  for each row execute function lit_private.admin_write_guard('calls','voice');
create trigger administration_bot_app before insert on lit_private.bot_apps
  for each row execute function lit_private.admin_write_guard('bots','bots');
create trigger administration_bot_identity before insert on lit_private.bots
  for each row execute function lit_private.admin_write_guard('bots','bots');
create trigger administration_wiki_proposal before insert on lit_private.wiki_proposals
  for each row execute function lit_private.admin_write_guard('publish','wiki');

create function lit_private.admin_community_membership_guard()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is not null and new.status in ('active','pending')
    and (tg_op='INSERT' or new.status is distinct from old.status)
    and not exists(select from public.lit_communities where id=new.community_id and owner_id=new.user_id)
  then
    perform lit_private.admin_guard(new.user_id,'communities');
    if exists(select from lit_private.admin_community_controls where community_id=new.community_id and (limit_join or blocked or suspended))
    then raise insufficient_privilege using message='Вступление в объединение приостановлено'; end if;
  end if;
  return new;
end
$$;
revoke all on function lit_private.admin_community_membership_guard() from public,anon,authenticated;
create trigger administration_join before insert or update of status on public.lit_community_members
  for each row execute function lit_private.admin_community_membership_guard();

create trigger administration_invitation before insert or update on lit_private.community_invitations
  for each row execute function lit_private.admin_write_guard('communities','invites');
create trigger administration_flood_pass before insert on lit_private.flood_passes
  for each row execute function lit_private.admin_write_guard('communities','invites');

create function lit_private.admin_community_visible(p_id uuid)
returns boolean language sql stable set search_path=''
as $$
  select exists(select from public.lit_communities c where c.id=p_id and lit_private.admin_visible('community',c.id,c.age_rating))
    and not exists(select from lit_private.admin_community_controls where community_id=p_id and blocked)
$$;
revoke all on function lit_private.admin_community_visible(uuid) from public,anon,authenticated;

create function lit_private.admin_bot_allowed(p_app uuid)
returns boolean language sql stable set search_path=''
as $$
  select lit_private.admin_flag('bots') and not lit_private.admin_flag('maintenance')
    and exists(select from lit_private.bot_apps a
      where a.id=p_app and a.moderation_state not in ('suspended','blocked') and not lit_private.admin_blocked(a.owner_id,'bots'))
$$;
revoke all on function lit_private.admin_bot_allowed(uuid) from public,anon,authenticated;

create function lit_private.admin_bot_metadata()
returns trigger language plpgsql set search_path=''
as $$
begin
  if old.moderation_state not in ('blocked','suspended') and
     (new.name is distinct from old.name or new.description is distinct from old.description or new.listed is distinct from old.listed)
  then new.moderation_state:=case when new.listed then 'pending' else 'private' end; end if;
  return new;
end
$$;
revoke all on function lit_private.admin_bot_metadata() from public,anon,authenticated;
create trigger administration_bot_metadata before update of name,description,listed on lit_private.bot_apps
  for each row execute function lit_private.admin_bot_metadata();


create or replace function lit_private.published_work_asset(p_path text)
returns boolean language sql stable security definer set search_path = ''
as $$
  with path as (select '/storage/v1/object/public/lit-work-assets/' || p_path as legacy_suffix)
  select exists (
    select 1 from public.lit_works w cross join path
    where lit_private.admin_public_work(w.id) and w.author_id::text = split_part(p_path,'/',1)
      and (w.cover_path = '/__lit_work_asset__/' || p_path
        or right(w.cover_path,length(path.legacy_suffix)) = path.legacy_suffix or exists (
        select 1 from public.lit_work_versions v
        where v.work_id = w.id and lit_private.admin_public_work(w.id,v.id)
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

create or replace function public.lit_list_work_reviews(p_works uuid[], p_limit integer, p_offset integer)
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
    and lit_private.admin_visible('review',r.id) and lit_private.admin_visible('work',w.id,w.content_rating)
    and lit_private.admin_visible('version',v.id,v.content_rating)
    and (r.reviewer_id = auth.uid() or w.author_id = auth.uid()
      or (r.scope = 'full' and w.status = 'published' and v.published_at is not null))
  order by r.id limit greatest(1,least(p_limit,100)) offset greatest(0,p_offset);
$$;

create or replace function public.lit_save_studio_draft(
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
  rating text;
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

  rating := coalesce(p_public->>'contentRating',p_snapshot->>'contentRating','general');
  if p_action in ('published','evaluation') and rating not in ('general','teen','mature','adult_18') then
    raise invalid_parameter_value using message='Invalid content rating';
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
        'content_rating', rating,
        'cover_path', nullif(p_public->>'cover','')));
      update public.lit_works
        set title = p_public->>'title', summary = coalesce(p_public->>'summary',''), kind = work_values.kind,
            genres = work_values.genres, topics = work_values.topics, cover_path = work_values.cover_path,
            content_rating = work_values.content_rating, status = 'published',
            published_at = coalesce(work.published_at, now())
        where id = work.id;
      insert into public.lit_work_versions
        (work_id, created_by, version_no, title, content, plain_text, evaluation_open, evaluation_excerpt, evaluation_meta, published_at, content_rating)
      values (work.id, actor_id, next_version, p_public->>'title', p_public->'content',
        p_public->>'plainText', false, '', '{}', now(), rating);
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
        insert into public.lit_fragments (id, author_id, title, plain_text, visibility, evaluation_open, published_at, studio_draft_id, content_rating)
        values (case when draft.fragment_id is null then p_id else gen_random_uuid() end,
          actor_id, p_public->>'title', excerpt, 'public', true, now(), p_id, rating)
        returning id into draft.fragment_id;
      else
        update public.lit_work_versions set evaluation_open = false where work_id = work.id and evaluation_open;
        insert into public.lit_work_versions
          (work_id, created_by, version_no, title, content, plain_text, evaluation_open, evaluation_excerpt, evaluation_meta, content_rating)
        values (work.id, actor_id, next_version, p_public->>'title', '{}', excerpt, true, excerpt,
          coalesce(p_public->'evaluationMeta','{}'), rating);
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

create or replace function public.lit_list_evaluation_excerpts(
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
        and lit_private.admin_visible('work',w.id,w.content_rating) and lit_private.admin_visible('version',v.id,v.content_rating)
        and v.evaluation_open and nullif(btrim(v.evaluation_excerpt),'') is not null
    union all
    select f.version_id, f.work_id, f.id, null::integer, f.title, f.plain_text, f.published_at,
      'fragment'::text, '{}'::text[]
      from public.lit_fragments f where auth.uid() is not null and f.author_id <> auth.uid()
        and lit_private.admin_visible('fragment',f.id,f.content_rating)
        and (f.work_id is null or lit_private.admin_public_work(f.work_id,f.version_id)) and f.visibility = 'public' and f.published_at is not null and f.evaluation_open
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

create or replace function public.lit_create_evaluation_session(p_target_count integer)
returns table(session_id uuid,item_id integer,work_id uuid,version_id uuid,title text,plain_text text)
language plpgsql security definer set search_path=pg_catalog,public as $$
declare me uuid:=auth.uid(); sid uuid; available integer;
begin
 if me is null then raise exception 'authentication required'; end if;
 if p_target_count not between 1 and 50 then raise exception 'target count must be 1..50'; end if;
 select count(*) into available from lit_work_versions v join lit_works w on w.id=v.work_id where v.evaluation_open and lit_private.admin_visible('work',w.id,w.content_rating) and lit_private.admin_visible('version',v.id,v.content_rating) and w.status in ('draft','published') and nullif(btrim(v.evaluation_excerpt),'') is not null and w.author_id<>me;
 if available<p_target_count then raise exception 'not enough evaluation items'; end if;
 insert into lit_evaluation_sessions(user_id,target_count) values(me,p_target_count) returning id into sid;
 insert into lit_evaluation_session_items(session_id,position,work_id,version_id,status)
 select sid,row_number() over(order by coalesce(review_stats.total,0),v.created_at desc)::integer,w.id,v.id,'pending'
 from lit_work_versions v join lit_works w on w.id=v.work_id
 left join lateral(select count(*) total from lit_reviews r where r.version_id=v.id) review_stats on true
 where v.evaluation_open and lit_private.admin_visible('work',w.id,w.content_rating) and lit_private.admin_visible('version',v.id,v.content_rating) and w.status in ('draft','published') and nullif(btrim(v.evaluation_excerpt),'') is not null and w.author_id<>me order by coalesce(review_stats.total,0),v.created_at desc limit p_target_count;
 insert into lit_evaluation_preferences(user_id,default_mode,default_batch_size) values(me,'session',p_target_count)
 on conflict(user_id) do update set default_batch_size=excluded.default_batch_size,default_mode='session',updated_at=now();
 return query select sid,i.position,i.work_id,i.version_id,v.title,v.evaluation_excerpt from lit_evaluation_session_items i join lit_works w on w.id=i.work_id join lit_work_versions v on v.id=i.version_id where i.session_id=sid order by i.position;
end $$;

create or replace function lit_private.community_scope(p_club uuid,p_section text,p_write boolean)
returns text language plpgsql stable security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); club public.lit_communities; role text:=lit_private.community_role(p_club);
begin
  if p_section='chat' and lit_private.admin_blocked(actor,'messenger') then raise insufficient_privilege; end if;
  if p_write then
    perform lit_private.admin_guard(actor,case p_section when 'chat' then 'messenger' else 'account' end);
    if exists(select from lit_private.admin_community_controls where community_id=p_club and suspended)
    then raise insufficient_privilege using message='Действия в объединении приостановлены'; end if;
  end if;
  if not lit_private.admin_community_visible(p_club) then raise insufficient_privilege; end if;
  select * into club from public.lit_communities where id=p_club;
  if not found or (club.archived_at is not null and role is distinct from 'owner')
    or (p_section is not null and not (p_section=any(club.sections)))
    or (p_write and not coalesce(lit_private.community_can_write(p_club),false))
    or (role is null and (club.access<>'public' or p_section not in ('feed','discussions','books','events')))
  then raise insufficient_privilege using message='Community section unavailable'; end if;
  return coalesce(role,'guest');
end
$$;

create or replace function lit_private.community_entry_change(p_club uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor(); role text; entry lit_private.community_entries;
  item_id uuid:=nullif(p_data->>'id','')::uuid; entry_id uuid:=coalesce(nullif(p_data->>'entry','')::uuid,item_id);
  category uuid:=nullif(p_data->>'category','')::uuid; parent uuid:=nullif(p_data->>'parent','')::uuid;
  section text:=p_data->>'section'; form_type text:=p_data->>'type';
  body_value text:=trim(coalesce(p_data->>'body','')); title_value text:=trim(coalesce(p_data->>'title',''));
  link_value text:=nullif(trim(coalesce(p_data->>'link','')),''); work uuid:=nullif(p_data->>'work','')::uuid;
  edition uuid:=nullif(p_data->>'version','')::uuid; quote text:=nullif(p_data->>'excerpt','');
  selected smallint[]; options text[]; paths text[]; ending timestamptz; response lit_private.community_replies;
  moderate boolean; reaction_kind text;
begin
  perform 1 from public.lit_communities where lit_communities.id=p_club for update;
  if p_action='create' then
    perform lit_private.admin_guard(actor,'publish');
    if exists(select from lit_private.admin_community_controls where community_id=p_club and limit_posts)
    then raise insufficient_privilege using message='Новые публикации приостановлены'; end if;
  elsif p_action in ('reply','edit_reply') then perform lit_private.admin_guard(actor,'comment');
  elsif p_action='edit' then perform lit_private.admin_guard(actor,'publish');
  end if;
  if p_action in ('create','topic') then
    role:=lit_private.community_scope(p_club,section,true);
    if section='feed' and role not in ('owner','admin') and exists(
      select 1 from public.lit_communities where id=p_club and space_format='community') then
      raise insufficient_privilege using message='Only administrators publish to the community feed';
    end if;
    if p_action='topic' then
      if role not in ('owner','admin') or section<>'discussions' or length(title_value) not between 2 and 100 then raise insufficient_privilege; end if;
      insert into lit_private.community_topics(id,club_id,name) values(item_id,p_club,title_value)
        on conflict(club_id,id) do update set name=excluded.name;
      return jsonb_build_object('id',item_id);
    end if;
    if section not in ('feed','discussions') or form_type is null or
      (section='discussions' and (form_type<>'thread' or length(title_value)<3)) or
      (section='feed' and form_type not in ('post','news','announcement','poll')) or
      (form_type in ('announcement','news') and role not in ('owner','admin','moderator')) then raise insufficient_privilege; end if;
    select * into entry from lit_private.community_entries e where e.id=item_id;
    if found then
      if entry.club_id<>p_club or entry.author_id is distinct from actor then raise insufficient_privilege; end if;
      return jsonb_build_object('id',item_id);
    end if;
    paths:=lit_private.community_assets(p_club,actor,p_data->'assets');
    if length(body_value)>16000 or length(title_value)>160 or (link_value is not null and
      (length(link_value)>2048 or link_value !~ '^https?://[^[:space:]<>]+$')) or
      (body_value='' and title_value='' and link_value is null and work is null and cardinality(paths)=0) then
      raise invalid_parameter_value using message='Check the publication text or link';
    end if;
    if not lit_private.community_reference(work,edition,quote) then raise insufficient_privilege using message='Published edition required'; end if;
    if form_type='poll' then
      options:=array(select trim(value) from jsonb_array_elements_text(coalesce(p_data->'options','[]')) with ordinality t(value,n) order by n);
      ending:=nullif(p_data->>'ends','')::timestamptz;
      if title_value='' or cardinality(options) not between 2 and 12 or
        exists(select 1 from unnest(options) value where length(value) not between 1 and 160) or
        cardinality(options)<>(select count(distinct lower(value)) from unnest(options) value) or (ending is not null and ending<=now())
      then raise invalid_parameter_value using message='Check poll options and closing time'; end if;
    end if;
    insert into lit_private.community_entries(id,club_id,author_id,kind,type,title,body,category_id,assets,link,work_id,version_id,excerpt,
      poll_options,poll_multiple,poll_anonymous,poll_ends_at,fandom_kind)
      values(item_id,p_club,actor,section,form_type,title_value,body_value,category,paths,link_value,work,edition,quote,
        options,coalesce((p_data->>'multiple')::boolean,false),coalesce((p_data->>'anonymous')::boolean,true),ending,
        case when exists(select from public.lit_communities where id=p_club and space_format='fandom') then coalesce(p_data->>'fandom_kind','') else '' end);
    if section='feed' then perform lit_private.community_notice(p_club,null,actor,'community_post','Новая публикация',left(coalesce(nullif(title_value,''),body_value),120)); end if;
    update public.lit_communities c set activity_at=clock_timestamp() where c.id=p_club;
    return jsonb_build_object('id',item_id);
  end if;

  select * into entry from lit_private.community_entries e where e.id=entry_id and e.club_id=p_club;
  if not found then raise insufficient_privilege; end if;
  role:=lit_private.community_scope(p_club,entry.kind,true);
  moderate:=role in ('owner','admin','moderator');
  if entry.hidden and not moderate then raise insufficient_privilege; end if;
  if p_action in ('edit_reply','hide_reply','restore_reply','react_reply') then
    select * into response from lit_private.community_replies r where r.id=item_id and r.entry_id=entry.id;
    if not found or (response.hidden and not moderate) then raise insufficient_privilege; end if;
  end if;
  case p_action
    when 'vote' then
      if entry.type<>'poll' or entry.closed or entry.hidden or entry.poll_ends_at<=now() then raise insufficient_privilege using message='Poll is closed'; end if;
      selected:=array(select distinct value::smallint from jsonb_array_elements_text(p_data->'choices') order by value::smallint);
      if cardinality(selected)=0 or (not entry.poll_multiple and cardinality(selected)<>1)
         or exists(select 1 from unnest(selected) n where n<1 or n>cardinality(entry.poll_options)) then raise invalid_parameter_value; end if;
      insert into lit_private.community_votes(entry_id,actor_id,choices) values(entry.id,actor,selected)
        on conflict on constraint community_votes_pkey do update set choices=excluded.choices;
    when 'reply' then
      if entry.closed or entry.hidden or length(body_value) not between 1 and 6000 then raise insufficient_privilege; end if;
      insert into lit_private.community_replies(id,entry_id,author_id,parent_id,body) values(item_id,entry.id,actor,parent,body_value) on conflict do nothing;
      if found then
        update lit_private.community_entries e set activity_at=clock_timestamp() where e.id=entry.id;
        update public.lit_communities c set activity_at=clock_timestamp() where c.id=p_club;
      end if;
    when 'react','react_reply' then
      if entry.hidden or response.hidden then raise insufficient_privilege; end if;
      reaction_kind:=case when p_action='react' then 'entry' else 'reply' end;
      if coalesce((p_data->>'value')::boolean,false) then
        insert into lit_private.community_reactions(club_id,kind,target_id,actor_id) values(p_club,reaction_kind,item_id,actor) on conflict do nothing;
      else
        delete from lit_private.community_reactions r where r.kind=reaction_kind and r.target_id=item_id and r.actor_id=actor;
      end if;
    when 'edit' then
      if (entry.author_id is distinct from actor and not moderate) or length(body_value)>16000 then raise insufficient_privilege; end if;
      update lit_private.community_entries e set body=body_value,updated_at=clock_timestamp() where e.id=entry.id;
    when 'edit_reply' then
      if (response.author_id is distinct from actor and not moderate) or length(body_value) not between 1 and 6000 then raise insufficient_privilege; end if;
      update lit_private.community_replies r set body=body_value,updated_at=clock_timestamp() where r.id=item_id;
    when 'pin','unpin','close','reopen','hide','restore' then
      if not moderate and (p_action<>'hide' or entry.author_id is distinct from actor) then raise insufficient_privilege; end if;
      update lit_private.community_entries e set
        pinned=case p_action when 'pin' then true when 'unpin' then false else pinned end,
        closed=case p_action when 'close' then true when 'reopen' then false else closed end,
        hidden=case p_action when 'hide' then true when 'restore' then false else hidden end where e.id=entry.id;
    when 'hide_reply','restore_reply' then
      if not moderate and (p_action<>'hide_reply' or response.author_id is distinct from actor) then raise insufficient_privilege; end if;
      update lit_private.community_replies r set hidden=(p_action='hide_reply') where r.id=item_id;
    else raise invalid_parameter_value;
  end case;
  if p_action in ('pin','unpin','close','reopen','hide','restore','hide_reply','restore_reply') then
    insert into lit_private.community_audit(community_id,actor_id,action,target_id,reason)
      values(p_club,actor,p_action,item_id,left(coalesce(p_data->>'reason',''),1000));
  end if;
  return jsonb_build_object('id',item_id);
end
$$;

create or replace function lit_private.community_feed(p_club uuid,p_section text,p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  role text:=lit_private.community_scope(p_club,p_section,false);
  target uuid:=nullif(p_data->>'id','')::uuid;
  sort text:=coalesce(p_data->>'sort','new');
  skip int:=least(greatest(coalesce((p_data->>'offset')::int,0),0),100000);
  categories jsonb; rows jsonb;
begin
  if p_section not in ('feed','discussions') then raise invalid_parameter_value; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]') into categories
    from lit_private.community_topics where club_id=p_club and p_section='discussions';
  select coalesce(jsonb_agg(to_jsonb(page) order by ordinal),'[]') into rows from (
    select e.id,e.type,e.fandom_kind,e.title,e.body,e.assets,e.link,e.author_id,p.nickname,p.username,e.category_id,e.pinned,e.closed,e.hidden,e.created_at,e.updated_at,
      e.work_id as reference_id,w.id as work_id,w.title as work_title,
      case when w.id is not null then e.excerpt end as excerpt,
      lit_private.community_poll(e.id) as poll, statistics.replies,
      popularity.likes,
      exists(select 1 from lit_private.community_reactions r where r.kind='entry' and r.target_id=e.id and r.actor_id=auth.uid()) as liked,
      row_number() over(order by e.pinned desc,case when sort='active' then e.activity_at end desc,
        case when sort='replies' then statistics.replies end desc,case when sort='popular' then popularity.likes end desc,case when sort='old' then e.created_at end asc,e.created_at desc,e.id) ordinal
    from lit_private.community_entries e
    left join public.lit_profiles p on p.id=e.author_id
    left join public.lit_work_versions v on v.id=e.version_id and v.work_id=e.work_id and v.published_at is not null
    left join public.lit_works w on w.id=v.work_id and lit_private.admin_public_work(w.id,v.id)
    cross join lateral(select count(*) as replies from lit_private.community_replies r where r.entry_id=e.id and not r.hidden) statistics
    cross join lateral(select count(*) as likes from lit_private.community_reactions r where r.kind='entry' and r.target_id=e.id) popularity
    where e.club_id=p_club and e.kind=p_section and lit_private.admin_visible('entry',e.id) and (coalesce(p_data->>'fandom_kind','')='' or e.fandom_kind=p_data->>'fandom_kind') and (not e.hidden or role in ('owner','admin','moderator'))
      and (target is null or e.id=target) and (nullif(p_data->>'category','') is null or e.category_id=nullif(p_data->>'category','')::uuid)
    order by ordinal limit 20 offset skip
  ) page;
  return jsonb_build_object('items',rows,'categories',categories);
end
$$;

create or replace function lit_private.community_replies_list(p_club uuid,p_entry uuid,p_offset integer,p_reply uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare entry lit_private.community_entries; role text; result jsonb;
begin
  select * into entry from lit_private.community_entries where id=p_entry and club_id=p_club;
  if not found or not lit_private.admin_visible('entry',p_entry) then raise insufficient_privilege; end if;
  role:=lit_private.community_scope(p_club,entry.kind,false);
  if entry.hidden and role not in ('owner','admin','moderator') then raise insufficient_privilege; end if;
  select coalesce(jsonb_agg(to_jsonb(page) order by created_at,id),'[]') into result from (
    select r.id,r.author_id,r.parent_id,r.body,r.hidden,r.created_at,r.updated_at,p.nickname,p.username,
      (select count(*) from lit_private.community_reactions x where x.kind='reply' and x.target_id=r.id) as likes,
      exists(select 1 from lit_private.community_reactions x where x.kind='reply' and x.target_id=r.id and x.actor_id=auth.uid()) as liked
    from lit_private.community_replies r left join public.lit_profiles p on p.id=r.author_id
    where r.entry_id=p_entry and lit_private.admin_visible('reply',r.id) and (not r.hidden or role in ('owner','admin','moderator')) and (p_reply is null or r.id=p_reply)
    order by r.created_at,r.id limit 40 offset least(greatest(coalesce(p_offset,0),0),100000)
  ) page;
  return result;
end
$$;

create or replace function lit_private.community_get(p_address text)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); club public.lit_communities;
begin
  select * into club from public.lit_communities where slug=p_address
    or (p_address ~ '^[a-f0-9-]{36}$' and id::text=p_address)
    order by (id::text=p_address) desc limit 1;
  if not found or not lit_private.admin_community_visible(club.id) or (club.archived_at is not null and club.owner_id<>actor)
     or (club.access='private' and lit_private.community_role(club.id) is null and not exists(
       select 1 from lit_private.community_invitations i where i.community_id=club.id and i.user_id=actor and expires_at>now()))
  then raise insufficient_privilege using message='Community unavailable'; end if;
  return lit_private.community_summary(club.id);
end
$$;

create or replace function lit_private.community_spaces(p_tab text,p_query text,p_category text,p_sort text,p_offset integer,p_format text,p_ownership text)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); result jsonb; query text:=lower(left(trim(coalesce(p_query,'')),120));
begin
  if coalesce(p_format,'') not in ('flood','community','fandom') or coalesce(p_ownership,'') not in ('all','author','user','mine') or p_tab not in ('recommend','all','mine','managed','invites','requests') or p_sort not in ('popular','new','active') then
    raise invalid_parameter_value using message='Invalid club filter';
  end if;
  select coalesce(jsonb_agg(lit_private.community_summary(page.id) order by page.ordinal),'[]') into result from (
    select c.id,row_number() over(order by
      case when p_sort='popular' then (select count(*) from public.lit_community_members cm where cm.community_id=c.id and cm.status='active') end desc nulls last,
      case when p_sort='active' then coalesce(c.activity_at,c.created_at) end desc nulls last,
      c.created_at desc,c.id) as ordinal
    from public.lit_communities c
    left join public.lit_community_members m on m.community_id=c.id and m.user_id=actor
    left join lit_private.community_invitations i on i.community_id=c.id and i.user_id=actor and i.expires_at>now()
    where lit_private.admin_community_visible(c.id) and (c.archived_at is null or p_tab='managed') and
      case p_tab
        when 'mine' then lit_private.community_role(c.id) is not null
        when 'managed' then lit_private.community_role(c.id) in ('owner','admin','moderator')
        when 'invites' then i.user_id is not null
        when 'requests' then m.status='pending'
        when 'recommend' then c.access<>'private' and m.user_id is null and c.owner_id<>actor
        else c.access<>'private' or lit_private.community_role(c.id) is not null
      end
      and c.space_format=p_format
      and case p_ownership
        when 'mine' then c.owner_id=actor
        when 'author' then lit_private.verified_space(c.owner_id,c.author_space)
        when 'user' then not lit_private.verified_space(c.owner_id,c.author_space)
        else true end
      and (coalesce(p_category,'')='' or c.category=p_category)
      and (query='' or strpos(lower(concat_ws(' ',c.name,c.description,array_to_string(c.genres,' '),array_to_string(c.topics,' '),array_to_string(c.tags,' '))),query)>0)
    order by ordinal limit 24 offset least(greatest(coalesce(p_offset,0),0),1000000)
  ) page;
  return result;
end
$$;

create or replace function lit_private.community_list(p_tab text,p_query text,p_category text,p_sort text,p_offset integer)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); result jsonb; query text:=lower(left(trim(coalesce(p_query,'')),120));
begin
  if p_tab not in ('recommend','all','mine','managed','invites','requests') or p_sort not in ('popular','new','active') then
    raise invalid_parameter_value using message='Invalid club filter';
  end if;
  select coalesce(jsonb_agg(lit_private.community_summary(page.id) order by page.ordinal),'[]') into result from (
    select c.id,row_number() over(order by
      case when p_sort='popular' then (select count(*) from public.lit_community_members cm where cm.community_id=c.id and cm.status='active') end desc nulls last,
      case when p_sort='active' then coalesce(c.activity_at,c.created_at) end desc nulls last,
      c.created_at desc,c.id) as ordinal
    from public.lit_communities c
    left join public.lit_community_members m on m.community_id=c.id and m.user_id=actor
    left join lit_private.community_invitations i on i.community_id=c.id and i.user_id=actor and i.expires_at>now()
    where lit_private.admin_community_visible(c.id) and (c.archived_at is null or p_tab='managed') and
      case p_tab
        when 'mine' then lit_private.community_role(c.id) is not null
        when 'managed' then lit_private.community_role(c.id) in ('owner','admin','moderator')
        when 'invites' then i.user_id is not null
        when 'requests' then m.status='pending'
        when 'recommend' then c.access<>'private' and m.user_id is null and c.owner_id<>actor
        else c.access<>'private' or lit_private.community_role(c.id) is not null
      end
      and (coalesce(p_category,'')='' or c.category=p_category)
      and (query='' or strpos(lower(concat_ws(' ',c.name,c.description,array_to_string(c.genres,' '),array_to_string(c.topics,' '),array_to_string(c.tags,' '))),query)>0)
    order by ordinal limit 24 offset least(greatest(coalesce(p_offset,0),0),1000000)
  ) page;
  return result;
end
$$;

create or replace function lit_private.community_member_change(p_id uuid,p_action text,p_target uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor(); club public.lit_communities; target public.lit_community_members;
  actor_role text; target_id uuid:=coalesce(p_target,actor); desired text:=p_data->>'role';
  reason text:=left(trim(coalesce(p_data->>'reason','')),1000); changed boolean:=true;
  mutation_token uuid:=nullif(p_data->>'operation','')::uuid;
  signature jsonb:=jsonb_build_array(p_action,target_id,p_data-'operation');
  receipt lit_private.community_membership_receipts; result jsonb;
begin
  select * into club from public.lit_communities where id=p_id for update;
  if not found then raise insufficient_privilege; end if;
  if mutation_token is not null then
    select * into receipt from lit_private.community_membership_receipts r where r.community_id=p_id and r.actor_id=actor
      and r.operation_id=mutation_token;
    if found then
      if receipt.request is distinct from signature then raise invalid_parameter_value; end if;
      return receipt.result;
    end if;
  end if;
  if (club.archived_at is not null and p_action not in ('archive','unarchive')) then raise insufficient_privilege using message='Community unavailable'; end if;
  if not lit_private.admin_community_visible(p_id) and p_action not in ('leave','withdraw','decline')
    then raise insufficient_privilege; end if;
  if p_action='invite' then perform lit_private.admin_guard(actor,'communities','invites');
  elsif p_action in ('join','accept','approve') then perform lit_private.admin_guard(actor,'communities'); end if;
  actor_role:=lit_private.community_role(p_id);
  select * into target from public.lit_community_members where community_id=p_id and user_id=target_id;
  if p_action in ('join','leave','withdraw','accept','decline') then
    if target_id<>actor or (target.status='blocked' and p_action<>'decline') then raise insufficient_privilege; end if;
    if p_action='join' then
      if club.access='private' then raise insufficient_privilege using message='Invitation required'; end if;
      insert into public.lit_community_members(community_id,user_id,role,status)
        values(p_id,actor,'member',case when club.access='public' then 'active' else 'pending' end)
        on conflict do nothing;
      changed:=found;
    elsif p_action in ('leave','withdraw') then
      if club.owner_id=actor then raise insufficient_privilege using message='Transfer ownership or archive the community'; end if;
      delete from public.lit_community_members where community_id=p_id and user_id=actor
        and status=case when p_action='leave' then 'active' else 'pending' end;
      changed:=found;
    else
      delete from lit_private.community_invitations where community_id=p_id and user_id=actor and (p_action='decline' or expires_at>now());
      changed:=found;
      if p_action='accept' then
        if not changed and target.status is distinct from 'active' then raise insufficient_privilege using message='Invitation expired'; end if;
        if changed then
          insert into public.lit_community_members(community_id,user_id,role,status) values(p_id,actor,'member','active')
            on conflict(community_id,user_id) do update set status='active',role='member' where lit_community_members.status='pending';
        end if;
      end if;
    end if;
  else
    if actor_role is null or actor_role='member' then raise insufficient_privilege; end if;
    if p_action in ('archive','unarchive') then
      if actor_role<>'owner' then raise insufficient_privilege; end if;
      update public.lit_communities set archived_at=case when p_action='archive' then now() else null end where id=p_id
        and ((p_action='archive')=(archived_at is null));
      changed:=found;
    elsif p_action='transfer' then
      if actor_role<>'owner' or target.status is distinct from 'active' or target_id=actor then raise insufficient_privilege; end if;
      update public.lit_communities set owner_id=target_id where id=p_id;
      update public.lit_community_members set role=case when user_id=target_id then 'owner' else 'admin' end
        where community_id=p_id and user_id in (actor,target_id);
    else
      if target_id=actor or target_id=club.owner_id or (actor_role='admin' and target.role='admin')
        or (actor_role='moderator' and coalesce(target.role,'member')<>'member') then raise insufficient_privilege; end if;
      if p_action in ('invite','revoke_invite','approve','reject','role','remove') and actor_role='moderator' then raise insufficient_privilege; end if;
      case p_action
        when 'invite' then
          if target.status in ('active','blocked') then raise insufficient_privilege; end if;
          insert into lit_private.community_invitations(community_id,user_id,inviter_id,expires_at)
            values(p_id,target_id,actor,now()+interval '7 days')
            on conflict(community_id,user_id) do update set expires_at=excluded.expires_at, inviter_id=actor
              where community_invitations.expires_at<=now();
          changed:=found;
          if changed then
            insert into public.lit_notifications(user_id,actor_id,kind,title,body,entity_type,entity_id)
              values(target_id,actor,'community_invitation','Приглашение в сообщество',club.name,'community',p_id);
          end if;
        when 'revoke_invite' then
          delete from lit_private.community_invitations where community_id=p_id and user_id=target_id;
          changed:=found;
        when 'approve' then
          update public.lit_community_members set role='member',status='active' where community_id=p_id and user_id=target_id and status='pending';
          changed:=found;
        when 'reject' then
          delete from public.lit_community_members where community_id=p_id and user_id=target_id and status='pending';
          changed:=found;
        when 'role' then
          if desired is null or desired not in ('member','moderator','admin') or (desired='admin' and actor_role<>'owner') then
            raise insufficient_privilege; end if;
          update public.lit_community_members set role=desired where community_id=p_id and user_id=target_id and status='active';
          changed:=found;
        when 'remove' then
          delete from public.lit_community_members where community_id=p_id and user_id=target_id and status='active';
          changed:=found;
        when 'block' then
          insert into public.lit_community_members(community_id,user_id,role,status) values(p_id,target_id,'member','blocked')
            on conflict(community_id,user_id) do update set status='blocked',role='member',restricted_until=null;
          delete from lit_private.community_invitations where community_id=p_id and user_id=target_id;
        when 'unblock' then
          delete from public.lit_community_members where community_id=p_id and user_id=target_id and status='blocked';
          changed:=found;
        when 'restrict' then
          update public.lit_community_members set restricted_until=now()+make_interval(hours=>least(greatest(coalesce((p_data->>'hours')::integer,24),1),720))
            where community_id=p_id and user_id=target_id and status='active';
          changed:=found;
        when 'unrestrict' then
          update public.lit_community_members set restricted_until=null where community_id=p_id and user_id=target_id and status='active' and restricted_until is not null;
          changed:=found;
        else raise invalid_parameter_value using message='Unknown membership action';
      end case;
    end if;
  end if;
  if changed then
    insert into lit_private.community_audit(community_id,actor_id,action,target_id,reason) values(p_id,actor,p_action,target_id,reason);
  end if;
  result:=jsonb_build_object('changed',changed);
  if mutation_token is not null then
    insert into lit_private.community_membership_receipts(community_id,actor_id,operation_id,request,result)
      values(p_id,actor,mutation_token,signature,result);
  end if;
  return result;
end
$$;

create or replace function lit_private.flood_invitation(p_action text,p_club uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor();
  supplied text:=coalesce(p_data->>'secret','');
  pass lit_private.flood_passes;
  club public.lit_communities;
  target_status text;
  result jsonb;
  hours int:=coalesce((p_data->>'hours')::int,24);
begin
  if p_action in ('redeem','create') then perform lit_private.admin_guard(actor,'communities','invites'); end if;
  if p_action='redeem' then
    if supplied !~ '^[0-9a-f]{64}$' then raise invalid_parameter_value using message='Неверный код приглашения'; end if;
    select club_id into p_club from lit_private.flood_passes where secret_hash=sha256(convert_to(supplied,'UTF8'));
  end if;
  select * into club from public.lit_communities where id=p_club for update;
  if not found or club.space_format<>'flood' or club.archived_at is not null or not lit_private.admin_community_visible(club.id) then
    raise insufficient_privilege using message='Приглашение недоступно';
  end if;
  if p_action='redeem' then
    select status into target_status from public.lit_community_members where community_id=club.id and user_id=actor;
    if target_status='blocked' then raise insufficient_privilege; end if;
    if target_status='active' then return lit_private.community_summary(club.id); end if;
    update lit_private.flood_passes set uses=uses+1 where club_id=club.id
      and secret_hash=sha256(convert_to(supplied,'UTF8')) and revoked_at is null and expires_at>clock_timestamp() and uses<max_uses;
    if not found then raise insufficient_privilege using message='Приглашение истекло или исчерпано'; end if;
    insert into public.lit_community_members(community_id,user_id,role,status)
      values(club.id,actor,'member','active')
      on conflict(community_id,user_id) do update set status='active',role='member' where lit_community_members.status='pending';
    insert into lit_private.community_audit(community_id,actor_id,action) values(club.id,actor,'join');
    return lit_private.community_summary(club.id);
  end if;
  if coalesce(lit_private.community_role(club.id),'') not in ('owner','admin') or not lit_private.community_can_write(club.id) then
    raise insufficient_privilege;
  end if;
  if p_action='list' then
    select coalesce(jsonb_agg(to_jsonb(page) order by created_at desc,id),'[]') into result from (
      select id,max_uses,uses,expires_at,revoked_at,created_at from lit_private.flood_passes
      where club_id=club.id order by created_at desc,id limit 40
    ) page;
    return result;
  elsif p_action='create' then
    if supplied !~ '^[0-9a-f]{64}$' or hours not between 1 and 168 then raise invalid_parameter_value; end if;
    insert into lit_private.flood_passes(club_id,created_by,secret_hash,max_uses,expires_at)
      values(club.id,actor,sha256(convert_to(supplied,'UTF8')),coalesce((p_data->>'uses')::smallint,1),now()+make_interval(hours=>hours))
      on conflict(secret_hash) do nothing returning * into pass;
    if found then
      insert into lit_private.community_audit(community_id,actor_id,action,target_id) values(club.id,actor,'invite_code',pass.id);
    else
      select * into pass from lit_private.flood_passes where club_id=club.id and created_by=actor
        and secret_hash=sha256(convert_to(supplied,'UTF8'));
      if not found then raise insufficient_privilege; end if;
    end if;
  elsif p_action='revoke' then
    update lit_private.flood_passes set revoked_at=now() where id=(p_data->>'id')::uuid and club_id=club.id and revoked_at is null
      returning * into pass;
    if found then
      insert into lit_private.community_audit(community_id,actor_id,action,target_id) values(club.id,actor,'revoke_code',pass.id);
    end if;
  else raise invalid_parameter_value;
  end if;
  return jsonb_build_object('id',pass.id,'expires_at',pass.expires_at);
end
$$;

create or replace function lit_private.community_books_list(p_club uuid,p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare role text:=lit_private.community_scope(p_club,'books',false); result jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(page) order by monthly desc,pinned desc,created_at desc,id),'[]') into result from (
    select b.id,b.work_id,b.version_id,b.status,b.collection,b.pinned,b.monthly,b.created_at,w.title,w.summary,p.nickname as author
    from lit_private.community_books b
    join public.lit_works w on w.id=b.work_id and w.status='published'
    join public.lit_work_versions v on v.id=b.version_id and v.work_id=b.work_id and v.published_at is not null
    left join public.lit_profiles p on p.id=w.author_id
    where b.club_id=p_club and lit_private.admin_public_work(b.work_id,b.version_id) and (b.status='approved' or role in ('owner','admin') or b.proposer_id=auth.uid())
      and (coalesce(p_data->>'collection','')='' or b.collection=p_data->>'collection')
    order by b.monthly desc,b.pinned desc,b.created_at desc,b.id limit 24 offset least(greatest(coalesce((p_data->>'offset')::int,0),0),100000)
  ) page;
  return result;
end
$$;

create or replace function lit_private.can_read_community_media(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$
  select (split_part(p_path,'/',1)=auth.uid()::text and not exists(
    select 1 from public.lit_communities c where c.id::text=split_part(p_path,'/',2) and
      (lit_private.community_role(c.id) is null or (c.archived_at is not null and c.owner_id<>auth.uid()))
  )) or exists (
    select 1 from public.lit_communities c where c.id::text=split_part(p_path,'/',2) and
      (c.archived_at is null or c.owner_id=auth.uid()) and
      (
        ((c.access<>'private' or lit_private.community_role(c.id) is not null or exists(
             select 1 from lit_private.community_invitations i where i.community_id=c.id and i.user_id=auth.uid() and i.expires_at>now()))
           and p_path in (c.avatar_path,c.banner_path))
        or ((c.access='public' or lit_private.community_role(c.id) is not null) and exists(
          select 1 from lit_private.community_entries e where e.club_id=c.id and e.kind=any(c.sections) and
            (not e.hidden or lit_private.community_role(c.id) in ('owner','admin','moderator')) and lit_private.admin_visible('entry',e.id) and e.assets @> array[p_path]))
        or ('chat'=any(c.sections) and exists(
          select 1 from lit_private.community_channels ch join public.lit_messages m on m.conversation_id=ch.conversation_id
          where ch.community_id=c.id and ch.archived_at is null and lit_private.community_role(c.id)=any(ch.read_roles)
            and (coalesce(m.metadata->>'community_hidden','false')='false' or lit_private.community_role(c.id) in ('owner','admin','moderator'))
            and m.metadata->'community_assets' ? p_path))
      )
  )
$$;

create or replace function lit_private.community_media_visible(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$select case when split_part(p_path,'/',2) ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  then lit_private.admin_community_visible(split_part(p_path,'/',2)::uuid) and ( lit_private.can_read_community_media(p_path) or lit_private.community_event_media(p_path) or lit_private.wiki_asset_visible(p_path)) else false end$$;

create or replace function lit_private.wiki_can_read(p_club uuid)
returns boolean language sql stable set search_path=''
as $$
  select auth.uid() is not null and exists(select from public.lit_communities c where c.id=p_club and c.space_format='fandom'
    and lit_private.admin_flag('wiki') and lit_private.admin_community_visible(c.id) and c.archived_at is null and (c.access='public' or lit_private.community_role(c.id) is not null))
$$;

create or replace function lit_private.wiki_api(p_club uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor();
  community_role text;
  can_review boolean;
  article lit_private.wiki_articles;
  proposal lit_private.wiki_proposals;
  old_version lit_private.wiki_versions;
  target uuid:=nullif(p_data->>'id','')::uuid;
  category uuid:=nullif(p_data->>'category','')::uuid;
  address text:=p_data->>'slug';
  title_value text:=trim(coalesce(p_data->>'title',''));
  content text:=coalesce(p_data->>'markdown','');
  redirect text:=nullif(p_data->>'redirect_slug','');
  assets text[];
  related text[];
  note text:=left(trim(coalesce(p_data->>'note','')),1000);
  query text:=lower(left(trim(coalesce(p_data->>'query','')),120));
  status_value text:=coalesce(p_data->>'status','pending');
  expected integer:=coalesce((p_data->>'version')::integer,0);
  skip int:=least(greatest(coalesce((p_data->>'offset')::int,0),0),100000);
  result jsonb;
begin
  if p_action in ('category','propose','review','restore') then
    perform 1 from public.lit_communities where id=p_club for update;
  end if;
  if not lit_private.wiki_can_read(p_club) then raise insufficient_privilege; end if;
  community_role:=coalesce(lit_private.community_role(p_club),'guest');
  can_review:=community_role in ('owner','admin','moderator');

  if p_action='list' then
    return jsonb_build_object('categories',(select coalesce(jsonb_agg(to_jsonb(c) order by name),'[]')
        from lit_private.wiki_categories c where club_id=p_club),
      'articles',(select coalesce(jsonb_agg(to_jsonb(page) order by updated_at desc,id),'[]') from (
        select a.id,a.slug,a.version,a.updated_at,v.title,v.category_id,v.redirect_slug from lit_private.wiki_articles a
        join lit_private.wiki_versions v on v.article_id=a.id and v.version=a.version
        where lit_private.admin_visible('wiki',a.id) and a.club_id=p_club and (category is null or v.category_id=category)
          and (query='' or strpos(lower(v.title),query)>0 or strpos(lower(v.markdown),query)>0)
        order by a.updated_at desc,a.id limit 24 offset skip) page));
  elsif p_action in ('read','history') then
    select * into article from lit_private.wiki_articles where club_id=p_club and lit_private.admin_visible('wiki',id) and (slug=address or id=target);
    if not found then return null; end if;
    if p_action='history' then
      select coalesce(jsonb_agg(to_jsonb(page) order by version desc),'[]') into result from (
        select v.version,v.title,v.note,v.created_at,u.nickname as author from lit_private.wiki_versions v
        left join public.lit_profiles u on u.id=v.author_id where v.article_id=article.id order by v.version desc limit 40 offset skip
      ) page;
      return result;
    end if;
    return (select to_jsonb(v)||jsonb_build_object('slug',article.slug,'id',article.id,'current_version',article.version)
      from lit_private.wiki_versions v where v.article_id=article.id and v.version=coalesce(nullif(expected,0),article.version));
  elsif p_action in ('queue','proposal') then
    if community_role='guest' then raise insufficient_privilege; end if;
    select coalesce(jsonb_agg(to_jsonb(page) order by created_at desc,id),'[]') into result from (
      select p.id,p.slug,p.parent_version,p.category_id,p.title,p.markdown,p.redirect_slug,p.related,p.assets,p.status,p.created_at,
        p.author_comment,p.review_comment,p.reviewed_at,u.nickname as author,old.markdown as previous,
        a.version as current_version,a.id as article_id
      from lit_private.wiki_proposals p left join public.lit_profiles u on u.id=p.author_id
      left join lit_private.wiki_articles a on a.id=p.article_id
      left join lit_private.wiki_versions old on old.article_id=p.article_id and old.version=p.parent_version
      where p.club_id=p_club and (can_review or p.author_id=actor)
        and (p_action='queue' and p.status=status_value or p_action='proposal' and p.id=target)
      order by p.created_at desc,p.id limit 30 offset skip
    ) page;
    return case when p_action='proposal' then result->0 else result end;
  end if;

  if not lit_private.community_can_write(p_club) then raise insufficient_privilege; end if;
  if p_action='category' then
    if community_role not in ('owner','admin') then raise insufficient_privilege; end if;
    insert into lit_private.wiki_categories(club_id,name) values(p_club,title_value) on conflict do nothing;
  elsif p_action='propose' then
    if target is null or address is null or address !~ '^[a-z0-9][a-z0-9-]{1,63}$' or
      (redirect is not null and (address=redirect or not exists(select 1 from lit_private.wiki_articles a
        join lit_private.wiki_versions v on v.article_id=a.id and v.version=a.version
        where lit_private.admin_visible('wiki',a.id) and a.club_id=p_club and a.slug=redirect and v.redirect_slug is null))) or
      (redirect is null and trim(content)='') or length(content)>48000 then raise invalid_parameter_value; end if;
    if exists(select from lit_private.wiki_proposals where id=target and author_id=actor and club_id=p_club) then
      return jsonb_build_object('id',target);
    end if;
    select * into article from lit_private.wiki_articles where club_id=p_club and slug=address;
    if coalesce(article.version,0)<>expected then raise sqlstate 'PT409' using message='Статья изменилась. Откройте свежую редакцию.'; end if;
    assets:=lit_private.community_assets(p_club,actor,p_data->'assets');
    if exists(select from unnest(assets) path where path !~ '\.(jpg|png|gif|webp)$') then raise invalid_parameter_value; end if;
    if article.id is not null then
      select * into old_version from lit_private.wiki_versions v where v.article_id=article.id and v.version=article.version;
      select array(select distinct path from unnest(assets||coalesce(old_version.assets,'{}')) path) into assets;
    end if;
    if cardinality(assets)>12 then raise invalid_parameter_value using message='До 12 изображений на статью'; end if;
    select array(select distinct value from jsonb_array_elements_text(coalesce(p_data->'related','[]'))
      where value<>address and exists(select from lit_private.wiki_articles a where lit_private.admin_visible('wiki',a.id) and a.club_id=p_club and a.slug=value) limit 16) into related;
    insert into lit_private.wiki_proposals(id,club_id,article_id,slug,parent_version,category_id,title,markdown,redirect_slug,assets,related,author_id,author_comment)
      values(target,p_club,article.id,address,expected,category,title_value,content,redirect,assets,related,actor,note);
  elsif p_action in ('review','restore') then
    if not can_review then raise insufficient_privilege; end if;
    if p_action='review' then
      if status_value not in ('approved','rejected','changes') then raise invalid_parameter_value; end if;
      select * into proposal from lit_private.wiki_proposals where id=target and club_id=p_club;
      if not found then raise insufficient_privilege; end if;
      if proposal.status=status_value then return jsonb_build_object('id',target); end if;
      if proposal.status<>'pending' then raise sqlstate 'PT409' using message='Предложение уже рассмотрено'; end if;
      if status_value='approved' then
        select * into article from lit_private.wiki_articles where club_id=p_club and slug=proposal.slug;
        if coalesce(article.version,0)<>proposal.parent_version then
          raise sqlstate 'PT409' using message='Статья изменилась после предложения. Запросите доработку.';
        end if;
        if article.id is null then
          insert into lit_private.wiki_articles(club_id,slug,version) values(p_club,proposal.slug,1) returning * into article;
        else
          update lit_private.wiki_articles set version=version+1,updated_at=now() where id=article.id returning * into article;
        end if;
        insert into lit_private.wiki_versions(club_id,article_id,version,category_id,title,markdown,redirect_slug,assets,related,author_id,reviewer_id,note)
          values(p_club,article.id,article.version,proposal.category_id,proposal.title,proposal.markdown,proposal.redirect_slug,proposal.assets,
            proposal.related,proposal.author_id,actor,proposal.author_comment);
      end if;
      update lit_private.wiki_proposals set status=status_value,reviewer_id=actor,review_comment=note,reviewed_at=now(),article_id=coalesce(article.id,proposal.article_id)
        where id=target;
      if actor<>proposal.author_id then
        insert into public.lit_notifications(user_id,actor_id,kind,title,body,entity_type,entity_id) values(proposal.author_id,actor,
          'wiki_review',case status_value when 'approved' then 'Правка энциклопедии одобрена' when 'rejected' then 'Правка энциклопедии отклонена'
            else 'Правку энциклопедии нужно доработать' end,proposal.title,'community',p_club);
      end if;
    else
      select * into article from lit_private.wiki_articles where club_id=p_club and id=target;
      if not found then raise insufficient_privilege; end if;
      if article.version<>coalesce((p_data->>'expected')::int,0) then raise sqlstate 'PT409' using message='Статья уже изменилась'; end if;
      select * into old_version from lit_private.wiki_versions where article_id=target and version=expected;
      if not found or expected>=article.version then raise invalid_parameter_value; end if;
      update lit_private.wiki_articles set version=version+1,updated_at=now() where id=article.id returning * into article;
      insert into lit_private.wiki_versions(club_id,article_id,version,category_id,title,markdown,redirect_slug,assets,related,author_id,reviewer_id,note)
        values(p_club,article.id,article.version,old_version.category_id,old_version.title,old_version.markdown,old_version.redirect_slug,
          old_version.assets,old_version.related,actor,actor,'Восстановление версии '||expected);
    end if;
    insert into lit_private.community_audit(community_id,actor_id,action,target_id,reason)
      values(p_club,actor,case when p_action='review' then 'wiki_'||status_value else 'wiki_restore' end,target,note);
  else raise invalid_parameter_value;
  end if;
  return jsonb_build_object('id',target,'article',article.id);
end
$$;

create or replace function lit_private.wiki_asset_visible(p_path text)
returns boolean language sql stable set search_path=''
as $$
  select exists(select from lit_private.wiki_versions w where w.assets @> array[p_path] and lit_private.admin_visible('wiki',w.article_id) and lit_private.wiki_can_read(w.club_id))
    or exists(select from lit_private.wiki_proposals p where p.assets @> array[p_path] and lit_private.wiki_can_read(p.club_id)
      and (p.author_id=auth.uid() or lit_private.community_role(p.club_id) in ('owner','admin','moderator')))
$$;

create or replace function lit_private.voice_authorized(p_scope text,p_target uuid,p_actor uuid)
returns boolean language sql stable set search_path=''
as $$
  select not lit_private.admin_blocked(p_actor,'calls') and lit_private.admin_flag('voice') and not lit_private.admin_flag('maintenance') and case p_scope
    when 'group' then exists(
      select 1 from public.lit_conversation_members m join public.lit_conversations c on c.id=m.conversation_id
      where m.user_id=p_actor and c.id=p_target and c.conversation_type in ('group','project') and c.archived_at is null
        and (c.expires_at is null or c.expires_at>now())
        and not exists(select 1 from lit_private.community_channels x where x.conversation_id=c.id))
    when 'voice' then exists(
      select 1 from lit_private.voice_channels v join public.lit_communities c on c.id=v.club_id
      left join public.lit_community_members m on m.community_id=c.id and m.user_id=p_actor
      where v.id=p_target and lit_private.admin_community_visible(c.id)
        and not exists(select from lit_private.admin_community_controls where community_id=c.id and suspended) and v.archived_at is null and c.archived_at is null and
        (c.space_format='flood' or 'voice'=any(c.sections)) and
        (case when c.owner_id=p_actor then 'owner' when m.status='active' then
          case when m.role='owner' then 'member' else m.role end end)=any(v.read_roles)
        and (m.restricted_until is null or m.restricted_until<=now() or c.owner_id=p_actor))
    else false end
$$;

create or replace function lit_private.messenger_member(p_thread uuid,p_actor uuid)
returns boolean language sql stable set search_path=''
as $$
  select exists(select from public.lit_conversation_members m join public.lit_conversations c on c.id=m.conversation_id
    where not lit_private.admin_blocked(p_actor,'messenger') and c.id=p_thread and m.user_id=p_actor and c.archived_at is null and (c.expires_at is null or c.expires_at>now())
      and not exists(select from lit_private.community_channels ch where ch.conversation_id=c.id))
$$;

create or replace function lit_private.bot_request(p_hash text,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  bot uuid;
  club uuid:=nullif(p_data->>'club','')::uuid;
  channel uuid:=nullif(p_data->>'channel','')::uuid;
  message uuid:=nullif(p_data->>'id','')::uuid;
  cursor_value bigint:=coalesce((p_data->>'after')::bigint,0);
  text_value text:=trim(coalesce(p_data->>'text',''));
  permissions text[];
  result jsonb;
  required_scope text;
begin
  if coalesce(p_hash,'') !~ '^[0-9a-f]{64}$' then raise insufficient_privilege; end if;
  select id into bot from lit_private.bots b where token_hash=decode(p_hash,'hex') and lit_private.admin_bot_allowed(b.app_id) for share;
  if not found then raise insufficient_privilege; end if;
  if p_action='identify' then return jsonb_build_object('id',bot); end if;
  if p_action='events' then
    select coalesce(jsonb_agg(to_jsonb(page)-'serial_id' order by serial_id),'[]') into result from (
      select e.id as serial_id,e.id::text,e.club_id,e.channel_id,e.kind,e.body,e.created_at from lit_private.bot_events e
      join lit_private.bot_installations i on i.bot_id=bot and i.club_id=e.club_id and i.created_at<=e.created_at
      join public.lit_communities c on c.id=e.club_id and c.archived_at is null and 'chat'=any(c.sections)
      where e.id>cursor_value and e.created_at>now()-interval '7 days' and coalesce(p_data->'kinds','[]') ? e.kind
        and case e.kind when 'INTERACTION_CREATE' then e.bot_id=bot and 'interaction'=any(i.scopes)
          else 'read'=any(i.scopes) end
        and (e.channel_id is null or e.channel_id=any(i.channels) and lit_private.bot_channel(e.club_id,e.channel_id))
        and (e.kind not in ('MESSAGE_CREATE','MESSAGE_UPDATE','REACTION_ADD') or exists(
          select from public.lit_messages m where m.id=(e.body->>'id')::uuid and m.conversation_id=e.channel_id
            and coalesce(m.metadata->>'community_hidden','false')='false'))
      order by e.id limit 50
    ) page;
    return result;
  end if;
  if club is null then raise invalid_parameter_value; end if;
  perform 1 from public.lit_communities where id=club and archived_at is null for update;
  if not found then raise insufficient_privilege; end if;
  select scopes into permissions from lit_private.bot_installations i where i.bot_id=bot and i.club_id=club
    and (channel is null or channel=any(i.channels));
  if permissions is null or (channel is not null and not lit_private.bot_channel(club,channel)) then raise insufficient_privilege; end if;
  if p_action='channels' then
    return (select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'title',c.title) order by c.id),'[]')
      from public.lit_conversations c join lit_private.bot_installations i on i.club_id=club and i.bot_id=bot
      where c.id=any(i.channels) and lit_private.bot_channel(club,c.id));
  elsif p_action='messages' then
    if channel is null or not ('read'=any(permissions)) then raise insufficient_privilege; end if;
    return (select coalesce(jsonb_agg(to_jsonb(page) order by created_at desc,id),'[]') from (
      select id,body,sender_id,literary_bot_id,created_at from public.lit_messages where conversation_id=channel
        and coalesce(metadata->>'community_hidden','false')='false' order by created_at desc,id limit 40
    ) page);
  end if;
  if channel is null or message is null then raise invalid_parameter_value; end if;
  required_scope:=case p_action when 'moderate' then 'moderate' else 'write' end;
  if not(required_scope=any(permissions)) then raise insufficient_privilege; end if;
  if p_action='send' then
    if length(text_value) not between 1 and 6000 then raise invalid_parameter_value; end if;
    insert into public.lit_messages(id,conversation_id,literary_bot_id,body) values(message,channel,bot,text_value) on conflict(id) do nothing;
    if not found and not exists(select from public.lit_messages where id=message and conversation_id=channel and literary_bot_id=bot)
      then raise insufficient_privilege; end if;
  elsif p_action='edit' then
    if length(text_value) not between 1 and 6000 then raise invalid_parameter_value; end if;
    update public.lit_messages set body=text_value,edited_at=now() where id=message and conversation_id=channel and literary_bot_id=bot
      and coalesce(metadata->>'community_hidden','false')='false';
    if not found then raise insufficient_privilege; end if;
  elsif p_action in ('delete','moderate') then
    update public.lit_messages set metadata=coalesce(metadata,'{}')||'{"community_hidden":true}'::jsonb
      where id=message and conversation_id=channel and (p_action='moderate' or literary_bot_id=bot);
    if not found then raise insufficient_privilege; end if;
    if p_action='moderate' then
      insert into lit_private.community_audit(community_id,actor_id,action,target_id,reason)
        select club,a.owner_id,'bot_hide',message,left(b.id::text||' '||coalesce(p_data->>'reason',''),1000)
        from lit_private.bots b join lit_private.bot_apps a on a.id=b.app_id where b.id=bot;
    end if;
  else raise invalid_parameter_value;
  end if;
  return jsonb_build_object('id',message);
end
$$;

create or replace function lit_private.bot_portal(p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor();
  app uuid:=nullif(p_data->>'app','')::uuid;
  bot uuid:=nullif(p_data->>'bot','')::uuid;
  club uuid:=nullif(p_data->>'club','')::uuid;
  name_value text:=trim(coalesce(p_data->>'name',''));
  hash text:=coalesce(p_data->>'hash','');
  scope_values text[];
  channel_values uuid[];
  result jsonb;
begin
  if p_action in ('save','create_bot','token','command','install') then perform lit_private.admin_guard(actor,'bots','bots'); end if;
  if p_action='mine' then
    select coalesce(jsonb_agg(to_jsonb(row_data) order by created_at,id),'[]') into result from (
      select a.id,a.name,a.description,a.listed,a.moderation_state,a.created_at,b.id as bot,b.token_hash is not null as token_active,
        (select coalesce(jsonb_agg(jsonb_build_object('name',name,'description',description) order by name),'[]')
          from lit_private.bot_commands where bot_id=b.id) as commands,
        (select coalesce(jsonb_agg(jsonb_build_object('club',c.id,'name',c.name,'scopes',i.scopes) order by c.name),'[]')
          from lit_private.bot_installations i join public.lit_communities c on c.id=i.club_id where i.bot_id=b.id) as installations
      from lit_private.bot_apps a left join lit_private.bots b on b.app_id=a.id where a.owner_id=actor
    ) row_data;
    return result;
  elsif p_action='catalog' then
    return (select coalesce(jsonb_agg(to_jsonb(page) order by name,id),'[]') from (
      select b.id,a.name,a.description,u.nickname as developer from lit_private.bots b join lit_private.bot_apps a on a.id=b.app_id
        join public.lit_profiles u on u.id=a.owner_id
      where (a.listed and a.moderation_state='approved' and lit_private.admin_flag('bot_catalog') or a.owner_id=actor) and lit_private.admin_bot_allowed(a.id) and b.token_hash is not null order by a.name,b.id limit 50 offset least(greatest(coalesce((p_data->>'offset')::int,0),0),10000)
    ) page);
  elsif p_action='save' then
    perform pg_advisory_xact_lock(hashtextextended('lit-bot-owner:'||actor::text,0));
    if exists(select from lit_private.bot_apps where id=app and owner_id=actor) then
      update lit_private.bot_apps set name=name_value,description=coalesce(p_data->>'description',''),
        listed=coalesce((p_data->>'listed')::boolean,false) where id=app and owner_id=actor;
    else
      if (select count(*) from lit_private.bot_apps where owner_id=actor)>=10 then raise sqlstate 'PT429' using message='Лимит приложений'; end if;
      perform lit_private.admin_rate(actor,'bot_create',5,interval '1 hour');
      insert into lit_private.bot_apps(id,owner_id,name,description) values(app,actor,name_value,coalesce(p_data->>'description',''));
    end if;
    return jsonb_build_object('id',app);
  elsif p_action in ('installed','install','uninstall') then
    if p_action<>'installed' then perform 1 from public.lit_communities where id=club for update; end if;
    if coalesce(lit_private.community_role(club),'') not in ('owner','admin')
      or not lit_private.community_can_write(club)
      or not exists(select from public.lit_communities where id=club and space_format in ('flood','fandom') and 'chat'=any(sections))
    then raise insufficient_privilege; end if;
    if p_action='installed' then
      return jsonb_build_object('bots',(select coalesce(jsonb_agg(to_jsonb(row_data) order by name,id),'[]') from (
          select b.id,a.name,i.scopes,i.channels from lit_private.bot_installations i join lit_private.bots b on b.id=i.bot_id
            join lit_private.bot_apps a on a.id=b.app_id where i.club_id=club) row_data),
        'channels',(select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'title',c.title) order by ch.position,c.id),'[]')
          from lit_private.community_channels ch join public.lit_conversations c on c.id=ch.conversation_id
          where ch.community_id=club and lit_private.bot_channel(club,c.id)));
    end if;
    if p_action='uninstall' then
      delete from lit_private.bot_installations where bot_id=bot and club_id=club;
    else
      if not exists(select from lit_private.bots b join lit_private.bot_apps a on a.id=b.app_id where b.id=bot and b.token_hash is not null
        and lit_private.admin_bot_allowed(a.id) and (a.listed and a.moderation_state='approved' and lit_private.admin_flag('bot_catalog') or a.owner_id=actor or exists(select from lit_private.bot_installations where bot_id=bot and club_id=club)))
      then raise insufficient_privilege; end if;
      if not exists(select from lit_private.bot_installations where bot_id=bot and club_id=club)
        and (select count(*) from lit_private.bot_installations where club_id=club)>=20 then raise sqlstate 'PT429'; end if;
      scope_values:=array(select distinct value from jsonb_array_elements_text(coalesce(p_data->'scopes','[]'))
        where value in ('read','write','interaction','moderate'));
      channel_values:=array(select distinct value::uuid from jsonb_array_elements_text(coalesce(p_data->'channels','[]')));
      if cardinality(scope_values)=0 or cardinality(channel_values)=0 or cardinality(channel_values)>40
        or exists(select from unnest(channel_values) channel where not lit_private.bot_channel(club,channel))
      then raise invalid_parameter_value; end if;
      insert into lit_private.bot_installations(bot_id,club_id,configured_by,scopes,channels)
        values(bot,club,actor,scope_values,channel_values)
        on conflict(bot_id,club_id) do update set configured_by=excluded.configured_by,scopes=excluded.scopes,channels=excluded.channels;
    end if;
    insert into lit_private.community_audit(community_id,actor_id,action,target_id) values(club,actor,'bot_'||p_action,bot);
    return jsonb_build_object('id',bot);
  end if;
  perform 1 from lit_private.bot_apps where id=app and owner_id=actor for update;
  if not found then raise insufficient_privilege; end if;
  if p_action in ('token','command') and not lit_private.admin_bot_allowed(app) then raise insufficient_privilege; end if;
  if p_action='create_bot' then
    insert into lit_private.bots(app_id) values(app) on conflict(app_id) do nothing;
  elsif p_action='token' then
    if hash !~ '^[a-f0-9]{64}$' then raise invalid_parameter_value; end if;
    update lit_private.bots set token_hash=decode(hash,'hex') where app_id=app;
    if not found then raise insufficient_privilege; end if;
  elsif p_action='revoke' then
    update lit_private.bots set token_hash=null where app_id=app;
  elsif p_action in ('command','remove_command') then
    select id into bot from lit_private.bots where app_id=app;
    if not found then raise insufficient_privilege; end if;
    if p_action='command' then
      if (select count(*) from lit_private.bot_commands where bot_id=bot)>=25
        and not exists(select from lit_private.bot_commands where bot_id=bot and name=name_value) then raise sqlstate 'PT429'; end if;
      insert into lit_private.bot_commands(bot_id,name,description) values(bot,name_value,left(trim(p_data->>'description'),100))
        on conflict(bot_id,name) do update set description=excluded.description;
    else delete from lit_private.bot_commands where bot_id=bot and name=name_value;
    end if;
  elsif p_action='detach' then
    select id into bot from lit_private.bots where app_id=app;
    delete from lit_private.bot_installations where bot_id=bot and club_id=club;
    if found then
      insert into lit_private.community_audit(community_id,actor_id,action,target_id) values(club,actor,'bot_detach',bot);
    end if;
  else raise invalid_parameter_value;
  end if;
  return jsonb_build_object('id',app);
end
$$;

create or replace function lit_private.bot_channel(p_club uuid,p_channel uuid)
returns boolean language sql stable set search_path=''
as $$
  select exists(select from lit_private.community_channels ch join public.lit_communities c on c.id=ch.community_id
    where ch.conversation_id=p_channel and c.id=p_club and lit_private.admin_community_visible(c.id) and not exists(select from lit_private.admin_community_controls where community_id=c.id and suspended)
      and ch.archived_at is null and c.archived_at is null
      and 'chat'=any(c.sections) and 'member'=any(ch.read_roles))
$$;

commit;
