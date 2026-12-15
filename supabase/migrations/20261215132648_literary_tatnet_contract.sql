begin;
set local lock_timeout = '5s';

-- The TatNet repair is additive over v0.26. Keep legacy definitions and any
-- independent permissive policies for the same table in place.
do $$
begin
  if not exists (
    select from pg_policy
    where polrelid='public.lit_posts'::regclass and polname='administration_posts_read'
      and polcmd='r' and not polpermissive
      and polroles @> array['anon'::regrole::oid,'authenticated'::regrole::oid]
  ) then
    raise exception 'Expected the v0.26 restrictive administration_posts_read policy';
  end if;
end
$$;

create function lit_private.tatnet_post_row_visible(
  p_id uuid,p_author uuid,p_visibility text,p_community uuid,p_rating text,p_work uuid,p_version uuid
)
returns boolean language sql stable security definer set search_path=''
as $$
  select coalesce(p_author=(select auth.uid()),false) or (
    (p_visibility='public' or (p_visibility='community'
      and lit_private.admin_community_visible(p_community)
      and exists(select from public.lit_community_members m
        where m.community_id=p_community and m.user_id=(select auth.uid()) and m.status='active')))
    and lit_private.admin_visible('post',p_id,p_rating)
    and (p_work is null or lit_private.admin_public_work(p_work,p_version))
  )
$$;
revoke all on function lit_private.tatnet_post_row_visible(uuid,uuid,text,uuid,text,uuid,uuid) from public,anon,authenticated;
grant execute on function lit_private.tatnet_post_row_visible(uuid,uuid,text,uuid,text,uuid,uuid) to anon,authenticated;

-- INSERT/UPDATE RETURNING supplies the new tuple. The one-argument helper
-- queries a statement snapshot and remains appropriate only for child rows.
alter policy administration_posts_read on public.lit_posts
  using (lit_private.tatnet_post_row_visible(id,author_id,visibility,community_id,content_rating,work_id,version_id));

create or replace function lit_private.admin_post_access(p_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select from public.lit_posts p where p.id=p_id and
    lit_private.tatnet_post_row_visible(p.id,p.author_id,p.visibility,p.community_id,p.content_rating,p.work_id,p.version_id))
$$;

-- Post reactions and comment reactions must follow the parent even if a
-- quite permissive policy for the legacy table survived the transfer.
create function lit_private.tatnet_comment_visible(p_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select from public.lit_comments c where c.id=p_id
    and lit_private.admin_visible('comment',c.id)
    and (c.post_id is null or lit_private.admin_post_access(c.post_id))
    and (c.work_id is null or lit_private.admin_public_work(c.work_id)))
$$;
revoke all on function lit_private.tatnet_comment_visible(uuid) from public,anon,authenticated;
grant execute on function lit_private.tatnet_comment_visible(uuid) to anon,authenticated;

create policy tatnet_comment_insert_scope on public.lit_comments as restrictive for insert to anon,authenticated
  with check(author_id=(select auth.uid()) and (post_id is null or lit_private.admin_post_access(post_id))
    and (work_id is null or lit_private.admin_public_work(work_id)));
create policy tatnet_comment_update_scope on public.lit_comments as restrictive for update to anon,authenticated
  using(author_id=(select auth.uid())) with check(author_id=(select auth.uid())
    and (post_id is null or lit_private.admin_post_access(post_id)) and (work_id is null or lit_private.admin_public_work(work_id)));
create policy tatnet_comment_delete_scope on public.lit_comments as restrictive for delete to anon,authenticated
  using(author_id=(select auth.uid()));

do $$
declare item record;
begin
  for item in select * from (values
    ('lit_post_reactions','lit_private.admin_post_access(post_id)'),
    ('lit_comment_reactions','lit_private.tatnet_comment_visible(comment_id)')
  ) as entry(relation,visible)
  loop
    execute format('create policy tatnet_reaction_read_scope on public.%I as restrictive for select to anon,authenticated using (%s)',item.relation,item.visible);
    execute format('create policy tatnet_reaction_insert_scope on public.%I as restrictive for insert to anon,authenticated with check (user_id=(select auth.uid()) and %s)',item.relation,item.visible);
    execute format('create policy tatnet_reaction_update_scope on public.%I as restrictive for update to anon,authenticated using (user_id=(select auth.uid())) with check (user_id=(select auth.uid()) and %s)',item.relation,item.visible);
    execute format('create policy tatnet_reaction_delete_scope on public.%I as restrictive for delete to anon,authenticated using (user_id=(select auth.uid()))',item.relation);
  end loop;
end
$$;

-- Profile creation is always an explicit request by its owner. No change to
-- auth.users, to FHub accounts, or to the v0.26 registration/rate guard.
grant insert (id,username,nickname,first_name,last_name,account_role,wanted_genres,unwanted_genres)
  on public.lit_profiles to authenticated;
create policy tatnet_profile_onboarding on public.lit_profiles for insert to authenticated
  with check(id=(select auth.uid()) and coalesce((select auth.jwt()->>'is_anonymous'),'false')='false');
create policy tatnet_profile_onboarding_scope on public.lit_profiles as restrictive for insert to anon,authenticated
  with check(id=(select auth.uid()) and coalesce((select auth.jwt()->>'is_anonymous'),'false')='false'
    and author_verified is not true and is_admin is not true
    and coalesce(xp,0)=0 and coalesce(reviewer_reputation,0)=0);

-- Reconcile this historical ACL only where a Literary policy really uses it.
-- Do not grant usage on the shared private schema and do not touch other RPCs.
do $$
declare member_helper regprocedure:=to_regprocedure('private.lit_is_conversation_member(uuid,uuid)');
begin
  if member_helper is not null and exists (
    select from pg_depend d join pg_policy p on p.oid=d.objid
    join pg_class c on c.oid=p.polrelid
    where d.classid='pg_policy'::regclass and d.refclassid='pg_proc'::regclass and d.refobjid=member_helper
      and c.relnamespace='public'::regnamespace and left(c.relname,4)='lit_'
      and (0=any(p.polroles) or 'authenticated'::regrole::oid=any(p.polroles))
  ) and not has_function_privilege('authenticated',member_helper,'EXECUTE') then
    grant execute on function private.lit_is_conversation_member(uuid,uuid) to authenticated;
  end if;
end
$$;

-- Historical SELECT on evaluation items joins the parent table with the
-- caller's ACL. Preserve the owner check without opening that parent table.
create function lit_private.tatnet_owns_evaluation_session(p_session uuid)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select from public.lit_evaluation_sessions s where s.id=p_session and s.user_id=(select auth.uid()))
$$;
revoke all on function lit_private.tatnet_owns_evaluation_session(uuid) from public,anon,authenticated;
grant execute on function lit_private.tatnet_owns_evaluation_session(uuid) to authenticated;
do $$
begin
  if exists (
    select from pg_policy p where p.polrelid='public.lit_evaluation_session_items'::regclass
      and p.polname='owner evaluation items' and p.polcmd='r' and p.polroles=array['authenticated'::regrole::oid]
      and regexp_replace(replace(pg_get_expr(p.polqual,p.polrelid),'public.',''),'[[:space:]]','','g')
        =regexp_replace($baseline$(EXISTS (SELECT 1 FROM lit_evaluation_sessions s
          WHERE ((s.id = lit_evaluation_session_items.session_id) AND (s.user_id = auth.uid()))))$baseline$,
          '[[:space:]]','','g')
  ) then
    alter policy "owner evaluation items" on public.lit_evaluation_session_items
      using (lit_private.tatnet_owns_evaluation_session(session_id));
  end if;
end
$$;

create function lit_private.tatnet_commit_feed_post(p_id uuid,p_body text,p_media jsonb)
returns public.lit_posts language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=auth.uid();
  saved public.lit_posts;
  media jsonb;
  existing jsonb;
  cleaned text:=trim(coalesce(p_body,''));
  prefix text;
begin
  if actor is null or coalesce(auth.jwt()->>'is_anonymous','false')<>'false'
    or not exists(select from public.lit_profiles where id=actor) then raise insufficient_privilege; end if;
  perform lit_private.admin_guard(actor,'publish',null);
  if p_id is null or char_length(cleaned)>20000 or jsonb_typeof(p_media) is distinct from 'array' then
    raise invalid_parameter_value using message='Некорректная публикация';
  end if;
  if jsonb_array_length(p_media)>10 or (cleaned='' and jsonb_array_length(p_media)=0) then
    raise invalid_parameter_value using message='Добавьте текст или до 10 вложений';
  end if;
  prefix:=actor::text||'/'||p_id::text||'/';
  if exists(select from jsonb_array_elements(p_media) as items(item)
    where jsonb_typeof(item) is distinct from 'object'
      or coalesce(item->>'media_type','') not in ('image','video')
      or coalesce(left(item->>'storage_path',length(prefix)),'')<>prefix
      or coalesce(substring(item->>'storage_path' from length(prefix)+1),'') !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$'
      or length(coalesce(item->>'alt_text',''))>255
  ) or (select count(distinct item->>'storage_path') from jsonb_array_elements(p_media) as items(item))<>jsonb_array_length(p_media)
  then raise invalid_parameter_value using message='Некорректное вложение публикации'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('storage_path',item->>'storage_path','media_type',item->>'media_type',
    'alt_text',coalesce(item->>'alt_text','')) order by position),'[]') into media
  from jsonb_array_elements(p_media) with ordinality as items(item,position);

  perform pg_advisory_xact_lock(hashtextextended('literary:feed-post:'||p_id::text,0));
  select * into saved from public.lit_posts where id=p_id;
  if found then
    if saved.author_id=actor and saved.visibility='public' and saved.body=cleaned then
      select coalesce(jsonb_agg(jsonb_build_object('storage_path',m.storage_path,'media_type',m.media_type::text,
        'alt_text',coalesce(m.alt_text,'')) order by m.sort_order),'[]') into existing from public.lit_post_media m where m.post_id=p_id;
      if existing=media then return saved; end if;
    end if;
    raise sqlstate 'PT409' using message='Идентификатор публикации уже используется';
  end if;

  if exists(select from jsonb_array_elements(media) as items(item)
    where not exists(select from storage.objects o where o.bucket_id='lit-post-media'
      and o.name=item->>'storage_path'
      and split_part(o.metadata->>'mimetype',';',1)=any(
        case when item->>'media_type'='video' then array['video/mp4','video/webm']
        else array['image/jpeg','image/png','image/webp','image/gif','image/avif'] end)
    ))
  then raise invalid_parameter_value using message='Вложения не загружены или имеют неподдерживаемый тип'; end if;

  if jsonb_array_length(media)>0 and not exists(select from storage.buckets where id='lit-post-media' and not public) then
    raise insufficient_privilege using message='Для публикаций требуется приватный бакет';
  end if;
  if jsonb_array_length(media)>0 then
    insert into public.lit_posts(id,author_id,post_type,body,visibility)
      values(p_id,actor,'media',cleaned,'public') returning * into saved;
  else
    insert into public.lit_posts(id,author_id,post_type,body,visibility)
      values(p_id,actor,'text',cleaned,'public') returning * into saved;
  end if;
  -- Use the target row type for media_type (text on some schemas, enum on others).
  insert into public.lit_post_media(post_id,media_type,storage_path,sort_order,alt_text)
    select p_id,m.media_type,m.storage_path,(items.position-1)::integer,m.alt_text
    from jsonb_array_elements(media) with ordinality as items(item,position)
    cross join lateral jsonb_populate_record(null::public.lit_post_media,items.item) m;
  return saved;
end
$$;
create function public.lit_commit_feed_post(p_id uuid,p_body text,p_media jsonb)
returns public.lit_posts language sql security invoker set search_path=''
as $$select lit_private.tatnet_commit_feed_post(p_id,p_body,p_media)$$;
revoke all on function lit_private.tatnet_commit_feed_post(uuid,text,jsonb),public.lit_commit_feed_post(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function lit_private.tatnet_commit_feed_post(uuid,text,jsonb),public.lit_commit_feed_post(uuid,text,jsonb) to authenticated;

-- Remove imported policies from closed relations. Keep or install a deny-all
-- client boundary. Community RPCs use their authorized server paths.
do $$
declare item record;
begin
  for item in select * from (values
    ('lit_communities','lit_communities_public_read','lit_community_server_only'),
    ('lit_community_members','lit_members_manage','lit_community_members_server_only')
  ) v(relation,legacy,boundary) loop
    if not exists(select from pg_policies where schemaname='public' and tablename=item.relation and policyname=item.legacy)
      then continue; end if;
    if not exists(select from pg_policies p join pg_class c on c.relname=p.tablename and c.relnamespace='public'::regnamespace
      where p.schemaname='public' and p.tablename=item.relation and p.policyname=item.boundary and c.relrowsecurity
        and p.permissive='RESTRICTIVE' and p.cmd='ALL' and p.roles @> array['anon','authenticated']::name[]
        and p.qual='false' and p.with_check='false')
    then
      if not exists(select from pg_class where oid=to_regclass('public.'||item.relation) and relrowsecurity)
        or exists(select from unnest(array['anon','authenticated']) r(role_name)
          where has_any_column_privilege(r.role_name,'public.'||item.relation,'select,insert,update')
          or has_table_privilege(r.role_name,'public.'||item.relation,'delete'))
        then raise exception 'Missing deny-all boundary for %',item.relation; end if;
      execute format('create policy tatnet_community_direct_scope on public.%I as restrictive for all to anon,authenticated using(false) with check(false)',item.relation);
    end if;
    execute format('drop policy %I on public.%I',item.legacy,item.relation);
  end loop;
end
$$;

-- Restore only the missing RPC. Replaying its source migration would change
-- the live Storage bucket configuration and reintroduce broad table grants.
do $restore$
begin
  if to_regprocedure('public.lit_save_my_profile(jsonb,jsonb)') is not null then return; end if;
  if to_regprocedure('public.lit_replace_my_profile_details(jsonb,jsonb,bigint[],bigint[],bigint[],bigint[])') is null then
    raise exception 'Missing Literary profile details RPC';
  end if;
  if not (select relrowsecurity from pg_class where oid='public.lit_profiles'::regclass) then
    raise exception 'Profile RLS is required';
  end if;
  grant update (nickname,username,first_name,last_name,bio,current_status,interests,favorite_topics)
    on public.lit_profiles to authenticated;
  create policy tatnet_profile_update_scope on public.lit_profiles as restrictive for update to authenticated
    using (id=(select auth.uid())) with check(id=(select auth.uid()));
  create policy tatnet_profile_owner_update on public.lit_profiles for update to authenticated
    using (id=(select auth.uid())) with check(id=(select auth.uid()));
  execute $definition$
create function public.lit_save_my_profile(p_profile jsonb,p_details jsonb default '{}')
returns public.lit_profiles language plpgsql security invoker set search_path=pg_catalog,public as $$
declare me uuid:=auth.uid(); updated public.lit_profiles;
begin
  if me is null or coalesce(auth.jwt()->>'is_anonymous','false')<>'false' then raise exception 'authentication required' using errcode='42501'; end if;
  if jsonb_typeof(p_profile) is distinct from 'object' or jsonb_typeof(p_details) is distinct from 'object' then
    raise exception 'profile and details must be objects';
  end if;
  if exists(select 1 from jsonb_object_keys(p_profile) key where key not in
    ('nickname','username','first_name','last_name','bio','current_status','interests','favorite_topics')) then
    raise exception 'unsupported profile field' using errcode='42501';
  end if;
  if (p_profile ? 'nickname' and coalesce(btrim(p_profile->>'nickname'),'')='')
     or (p_profile ? 'username' and coalesce(btrim(p_profile->>'username'),'')='') then
    raise exception 'nickname and username are required';
  end if;
  update public.lit_profiles set
    nickname=case when p_profile ? 'nickname' then btrim(p_profile->>'nickname') else nickname end,
    username=case when p_profile ? 'username' then btrim(p_profile->>'username') else username end,
    first_name=case when p_profile ? 'first_name' then coalesce(p_profile->>'first_name','') else first_name end,
    last_name=case when p_profile ? 'last_name' then coalesce(p_profile->>'last_name','') else last_name end,
    bio=case when p_profile ? 'bio' then coalesce(p_profile->>'bio','') else bio end,
    current_status=case when p_profile ? 'current_status' then coalesce(p_profile->>'current_status','') else current_status end,
    interests=case when p_profile ? 'interests' then array(select jsonb_array_elements_text(p_profile->'interests')) else interests end,
    favorite_topics=case when p_profile ? 'favorite_topics' then array(select jsonb_array_elements_text(p_profile->'favorite_topics')) else favorite_topics end
  where id=me returning * into updated;
  if updated.id is null then raise exception 'profile not found or update denied' using errcode='42501'; end if;
  perform public.lit_replace_my_profile_details(
    coalesce(p_details->'favoriteBooks','[]'::jsonb),coalesce(p_details->'socialLinks','[]'::jsonb),
    array(select value::bigint from jsonb_array_elements_text(p_details#>'{preferences,wantedGenres}')),
    array(select value::bigint from jsonb_array_elements_text(p_details#>'{preferences,unwantedGenres}')),
    array(select value::bigint from jsonb_array_elements_text(p_details#>'{preferences,wantedTopics}')),
    array(select value::bigint from jsonb_array_elements_text(p_details#>'{preferences,unwantedTopics}'))
  );
  return updated;
end $$;
  $definition$;
  revoke all on function public.lit_save_my_profile(jsonb,jsonb) from public,anon,authenticated;
  grant execute on function public.lit_save_my_profile(jsonb,jsonb) to authenticated;
end
$restore$;

notify pgrst,'reload schema';
commit;
