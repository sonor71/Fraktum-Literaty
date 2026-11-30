begin;

create table lit_private.community_topics (
  id uuid primary key,
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  name text not null,
  unique(club_id,id),
  unique(club_id,name)
);
create table lit_private.community_entries (
  id uuid primary key,
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  author_id uuid references public.lit_profiles(id) on delete set null,
  kind text not null check(kind in ('feed','discussions')),
  type text not null check(type in ('post','news','announcement','poll','thread')),
  title text not null default '',
  body text not null default '',
  category_id uuid,
  assets text[] not null default '{}',
  link text,
  work_id uuid references public.lit_works(id) on delete set null,
  version_id uuid references public.lit_work_versions(id) on delete set null,
  excerpt text,
  poll_options text[],
  poll_multiple boolean not null default false,
  poll_anonymous boolean not null default true,
  poll_ends_at timestamptz,
  pinned boolean not null default false,
  closed boolean not null default false,
  hidden boolean not null default false,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz,
  activity_at timestamptz not null default clock_timestamp(),
  foreign key(club_id,category_id) references lit_private.community_topics(club_id,id)
);
create index community_entries_feed on lit_private.community_entries(club_id,kind,pinned desc,created_at desc,id);
create index community_entries_activity on lit_private.community_entries(club_id,kind,activity_at desc,id);
create index community_entries_assets on lit_private.community_entries using gin(assets);
create table lit_private.community_replies (
  id uuid primary key,
  entry_id uuid not null references lit_private.community_entries(id) on delete cascade,
  author_id uuid references public.lit_profiles(id) on delete set null,
  parent_id uuid,
  body text not null,
  hidden boolean not null default false,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz,
  unique(entry_id,id),
  foreign key(entry_id,parent_id) references lit_private.community_replies(entry_id,id)
);
create index community_replies_entry on lit_private.community_replies(entry_id,created_at,id);
create table lit_private.community_reactions (
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  kind text not null check(kind in ('entry','reply','message')),
  target_id uuid not null,
  actor_id uuid not null references public.lit_profiles(id) on delete cascade,
  primary key(kind,target_id,actor_id)
);
create table lit_private.community_votes (
  entry_id uuid not null references lit_private.community_entries(id) on delete cascade,
  actor_id uuid not null references public.lit_profiles(id) on delete cascade,
  choices smallint[] not null,
  primary key(entry_id,actor_id)
);
create table lit_private.community_channel_reads (
  conversation_id uuid references lit_private.community_channels(conversation_id) on delete cascade,
  actor_id uuid references public.lit_profiles(id) on delete cascade,
  read_at timestamptz not null,
  primary key(conversation_id,actor_id)
);
create table lit_private.community_report_context (
  report_id uuid primary key references public.lit_reports(id) on delete cascade,
  club_id uuid not null references public.lit_communities(id) on delete cascade
);
create index community_reports_club on lit_private.community_report_context(club_id);

do $$
declare relation text;
begin
  foreach relation in array array['community_topics','community_entries','community_replies','community_reactions',
    'community_votes','community_channel_reads','community_report_context'] loop
    execute format('alter table lit_private.%I enable row level security',relation);
    execute format('revoke all on lit_private.%I from public,anon,authenticated',relation);
  end loop;
end
$$;

create function lit_private.community_scope(p_club uuid,p_section text,p_write boolean)
returns text language plpgsql stable security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); club public.lit_communities; role text:=lit_private.community_role(p_club);
begin
  select * into club from public.lit_communities where id=p_club;
  if not found or (club.archived_at is not null and role is distinct from 'owner')
    or (p_section is not null and not (p_section=any(club.sections)))
    or (p_write and not coalesce(lit_private.community_can_write(p_club),false))
    or (role is null and (club.access<>'public' or p_section not in ('feed','discussions','books','events')))
  then raise insufficient_privilege using message='Community section unavailable'; end if;
  return coalesce(role,'guest');
end
$$;

create function lit_private.community_assets(p_club uuid,p_actor uuid,p_data jsonb)
returns text[] language plpgsql stable security definer set search_path=''
as $$
declare path text; paths text[]:=array(select distinct jsonb_array_elements_text(coalesce(p_data,'[]')));
begin
  if cardinality(paths)>6 then raise invalid_parameter_value using message='Up to six attachments'; end if;
  foreach path in array paths loop
    if path is null or not lit_private.community_media_path(path,p_club,p_actor) then
      raise insufficient_privilege using message='Attachment unavailable';
    end if;
  end loop;
  return paths;
end
$$;

create function lit_private.can_read_community_media(p_path text)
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
            (not e.hidden or lit_private.community_role(c.id) in ('owner','admin','moderator')) and e.assets @> array[p_path]))
        or ('chat'=any(c.sections) and exists(
          select 1 from lit_private.community_channels ch join public.lit_messages m on m.conversation_id=ch.conversation_id
          where ch.community_id=c.id and ch.archived_at is null and lit_private.community_role(c.id)=any(ch.read_roles)
            and (coalesce(m.metadata->>'community_hidden','false')='false' or lit_private.community_role(c.id) in ('owner','admin','moderator'))
            and m.metadata->'community_assets' ? p_path))
      )
  )
$$;

create table lit_private.community_uploads(
  path text primary key,
  actor_id uuid not null references public.lit_profiles(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null
);
create index community_uploads_actor_time on lit_private.community_uploads(actor_id,created_at desc);
alter table lit_private.community_uploads enable row level security;
revoke all on lit_private.community_uploads from public,anon,authenticated;

create function lit_private.community_reserve_asset(p_path text)
returns boolean language plpgsql security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); club uuid;
begin
  if coalesce(p_path,'') !~ '^[a-f0-9-]{36}/[a-f0-9-]{36}/[a-f0-9-]{36}\.(png|jpg|webp|gif|mp4|webm)$'
    or split_part(p_path,'/',1)<>actor::text then raise insufficient_privilege; end if;
  club:=split_part(p_path,'/',2)::uuid;
  if exists(select 1 from public.lit_communities c where c.id=club) and not lit_private.community_can_write(club) then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended('club-media:'||actor::text,0));
  if exists(select 1 from lit_private.community_uploads u where path=p_path and expires_at>now()) then return true; end if;
  if (select count(*) from lit_private.community_uploads u where u.actor_id=actor and u.created_at>now()-interval '24 hours')>=24
    then raise insufficient_privilege using message='Daily community upload allowance reached'; end if;
  insert into lit_private.community_uploads(path,actor_id,expires_at) values(p_path,actor,now()+interval '20 minutes')
    on conflict(path) do update set created_at=clock_timestamp(),expires_at=excluded.expires_at;
  return true;
end
$$;
create function lit_private.community_valid_upload(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select 1 from lit_private.community_uploads u
    left join public.lit_communities c on c.id::text=split_part(u.path,'/',2)
    where u.path=p_path and u.actor_id=auth.uid() and u.expires_at>now() and
      (c.id is null or lit_private.community_can_write(c.id)))
$$;
revoke all on function lit_private.community_reserve_asset(text),lit_private.community_valid_upload(text) from public,anon,authenticated;
create function public.lit_community_reserve_asset(p_path text)
returns boolean language sql security invoker set search_path=''
as $$select lit_private.community_reserve_asset(p_path)$$;
revoke all on function public.lit_community_reserve_asset(text) from public,anon,authenticated;
grant execute on function public.lit_community_reserve_asset(text),lit_private.community_reserve_asset(text),
  lit_private.community_valid_upload(text) to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('lit-community-media','lit-community-media',false,25000000,
  array['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/webm']);

revoke all on function lit_private.can_read_community_media(text) from public,anon,authenticated;
grant execute on function lit_private.can_read_community_media(text) to authenticated;
create policy community_assets_insert on storage.objects for insert to authenticated
  with check(bucket_id='lit-community-media' and lit_private.community_valid_upload(name));
create policy community_assets_insert_scope on storage.objects as restrictive for insert to authenticated
  with check(bucket_id<>'lit-community-media' or lit_private.community_valid_upload(name));
create policy community_assets_no_anon_write on storage.objects as restrictive for insert to anon
  with check(bucket_id<>'lit-community-media');
create policy community_assets_select on storage.objects for select to authenticated
  using(bucket_id='lit-community-media' and lit_private.can_read_community_media(name));
create policy community_assets_select_scope on storage.objects as restrictive for select to authenticated
  using(bucket_id<>'lit-community-media' or lit_private.can_read_community_media(name));
create policy community_assets_no_anon on storage.objects as restrictive for select to anon using(bucket_id<>'lit-community-media');
create policy community_assets_immutable on storage.objects as restrictive for update to anon,authenticated
  using(bucket_id<>'lit-community-media') with check(bucket_id<>'lit-community-media');
create policy community_assets_retain on storage.objects as restrictive for delete to anon,authenticated using(bucket_id<>'lit-community-media');

create function lit_private.community_poll(p_entry uuid)
returns jsonb language sql stable security definer set search_path=''
as $$
  select jsonb_build_object('options',e.poll_options,'multiple',e.poll_multiple,'anonymous',e.poll_anonymous,
    'ends_at',e.poll_ends_at,
    'mine',(select choices from lit_private.community_votes where entry_id=e.id and actor_id=auth.uid()),
    'counts',(select jsonb_agg((select count(*) from lit_private.community_votes v where v.entry_id=e.id and i=any(v.choices)) order by i)
       from generate_subscripts(e.poll_options,1) i),
    'voters',case when e.poll_anonymous then null else (
      select coalesce(jsonb_agg(jsonb_build_object('name',p.nickname,'choices',v.choices) order by p.nickname),'[]')
      from lit_private.community_votes v join public.lit_profiles p on p.id=v.actor_id where v.entry_id=e.id) end)
   from lit_private.community_entries e where e.id=p_entry and e.type='poll'
$$;

create function lit_private.community_feed(p_club uuid,p_section text,p_data jsonb)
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
    select e.id,e.type,e.title,e.body,e.assets,e.link,e.author_id,p.nickname,p.username,e.category_id,e.pinned,e.closed,e.hidden,e.created_at,e.updated_at,
      e.work_id as reference_id,w.id as work_id,w.title as work_title,
      case when w.id is not null then e.excerpt end as excerpt,
      lit_private.community_poll(e.id) as poll, statistics.replies,
      (select count(*) from lit_private.community_reactions r where r.kind='entry' and r.target_id=e.id) as likes,
      exists(select 1 from lit_private.community_reactions r where r.kind='entry' and r.target_id=e.id and r.actor_id=auth.uid()) as liked,
      row_number() over(order by e.pinned desc,case when sort='active' then e.activity_at end desc,
        case when sort='replies' then statistics.replies end desc,case when sort='old' then e.created_at end asc,e.created_at desc,e.id) ordinal
    from lit_private.community_entries e
    left join public.lit_profiles p on p.id=e.author_id
    left join public.lit_work_versions v on v.id=e.version_id and v.work_id=e.work_id and v.published_at is not null
    left join public.lit_works w on w.id=v.work_id and w.status='published'
    cross join lateral(select count(*) as replies from lit_private.community_replies r where r.entry_id=e.id and not r.hidden) statistics
    where e.club_id=p_club and e.kind=p_section and (not e.hidden or role in ('owner','admin','moderator'))
      and (target is null or e.id=target) and (nullif(p_data->>'category','') is null or e.category_id=nullif(p_data->>'category','')::uuid)
    order by ordinal limit 20 offset skip
  ) page;
  return jsonb_build_object('items',rows,'categories',categories);
end
$$;

create function lit_private.community_replies_list(p_club uuid,p_entry uuid,p_offset integer,p_reply uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare entry lit_private.community_entries; role text; result jsonb;
begin
  select * into entry from lit_private.community_entries where id=p_entry and club_id=p_club;
  if not found then raise insufficient_privilege; end if;
  role:=lit_private.community_scope(p_club,entry.kind,false);
  if entry.hidden and role not in ('owner','admin','moderator') then raise insufficient_privilege; end if;
  select coalesce(jsonb_agg(to_jsonb(page) order by created_at,id),'[]') into result from (
    select r.id,r.author_id,r.parent_id,r.body,r.hidden,r.created_at,r.updated_at,p.nickname,p.username,
      (select count(*) from lit_private.community_reactions x where x.kind='reply' and x.target_id=r.id) as likes,
      exists(select 1 from lit_private.community_reactions x where x.kind='reply' and x.target_id=r.id and x.actor_id=auth.uid()) as liked
    from lit_private.community_replies r left join public.lit_profiles p on p.id=r.author_id
    where r.entry_id=p_entry and (not r.hidden or role in ('owner','admin','moderator')) and (p_reply is null or r.id=p_reply)
    order by r.created_at,r.id limit 40 offset least(greatest(coalesce(p_offset,0),0),100000)
  ) page;
  return result;
end
$$;

create function lit_private.community_reference(p_work uuid,p_version uuid,p_excerpt text)
returns boolean language sql stable security definer set search_path=''
as $$
  select (p_work is null and p_version is null and p_excerpt is null) or exists(
    select 1 from public.lit_works w join public.lit_work_versions v on v.work_id=w.id
    where w.id=p_work and v.id=p_version and w.status='published' and v.published_at is not null
      and (p_excerpt is null or (length(p_excerpt) between 1 and 3000 and strpos(v.plain_text,p_excerpt)>0))
  )
$$;

create function lit_private.community_entry_change(p_club uuid,p_action text,p_data jsonb)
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
  if p_action in ('create','topic') then
    role:=lit_private.community_scope(p_club,section,true);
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
      poll_options,poll_multiple,poll_anonymous,poll_ends_at)
      values(item_id,p_club,actor,section,form_type,title_value,body_value,category,paths,link_value,work,edition,quote,
        options,coalesce((p_data->>'multiple')::boolean,false),coalesce((p_data->>'anonymous')::boolean,true),ending);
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

create function lit_private.community_chat_read(p_club uuid,p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  role text:=lit_private.community_scope(p_club,'chat',false); actor uuid:=auth.uid();
  channel uuid:=nullif(p_data->>'channel','')::uuid; earlier timestamptz:=nullif(p_data->>'before','')::timestamptz;
  channels jsonb; messages jsonb; permission boolean; anchor uuid:=nullif(p_data->>'message','')::uuid;
begin
  select coalesce(jsonb_agg(to_jsonb(row) order by position,id),'[]') into channels from (
    select c.id,c.title,ch.description,ch.position,ch.slow_seconds,ch.read_roles,ch.write_roles,ch.archived_at,
      (select count(*) from public.lit_messages m where m.conversation_id=c.id and m.sender_id<>actor
        and coalesce(m.metadata->>'community_hidden','false')='false'
        and m.created_at>coalesce(r.read_at,'-infinity'::timestamptz)) as unread
    from lit_private.community_channels ch join public.lit_conversations c on c.id=ch.conversation_id
    left join lit_private.community_channel_reads r on r.conversation_id=c.id and r.actor_id=actor
    where ch.community_id=p_club and role=any(ch.read_roles) and (ch.archived_at is null or role in ('owner','admin'))
    order by ch.position,c.id
  ) row;
  if anchor is not null then
    select m.conversation_id into channel from public.lit_messages m where m.id=anchor and
      exists(select 1 from jsonb_array_elements(channels) j where j->>'id'=m.conversation_id::text)
      and (coalesce(m.metadata->>'community_hidden','false')='false' or role in ('owner','admin','moderator'));
    if channel is null then raise insufficient_privilege; end if;
  elsif channel is null then channel:=(channels->0->>'id')::uuid; end if;
  if channel is null then return jsonb_build_object('channels',channels,'messages','[]'::jsonb); end if;
  if not exists(select 1 from jsonb_array_elements(channels) row where row->>'id'=channel::text) then raise insufficient_privilege; end if;
  select ch.archived_at is null and role=any(ch.write_roles) and lit_private.community_can_write(p_club)
    into permission from lit_private.community_channels ch where ch.conversation_id=channel;
  select coalesce(jsonb_agg(to_jsonb(page) order by created_at,id),'[]') into messages from (
    select m.id,m.sender_id as author_id,p.nickname,p.username,m.body,m.reply_to,m.created_at,m.edited_at,
      coalesce(m.metadata->'community_assets','[]') as assets,m.is_important as pinned,
      coalesce((m.metadata->>'community_hidden')::boolean,false) as hidden,
      (select count(*) from lit_private.community_reactions x where x.kind='message' and x.target_id=m.id) as likes,
      exists(select 1 from lit_private.community_reactions x where x.kind='message' and x.target_id=m.id and x.actor_id=actor) as liked
    from public.lit_messages m left join public.lit_profiles p on p.id=m.sender_id
    where m.conversation_id=channel and (anchor is null or m.id=anchor) and (earlier is null or (m.created_at,m.id)<(earlier,(p_data->>'before_id')::uuid))
      and (coalesce(m.metadata->>'community_hidden','false')='false' or role in ('owner','admin','moderator'))
    order by m.created_at desc,m.id desc limit 45
  ) page;
  return jsonb_build_object('channels',channels,'channel',channel,'messages',messages,'can_send',permission);
end
$$;

create function lit_private.community_chat_change(p_club uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor(); role text; message public.lit_messages; channel_row lit_private.community_channels;
  entry_id uuid:=nullif(p_data->>'id','')::uuid; channel_id uuid:=nullif(p_data->>'channel','')::uuid;
  parent uuid:=nullif(p_data->>'parent','')::uuid; body_value text:=trim(coalesce(p_data->>'body',''));
  title_value text:=trim(coalesce(p_data->>'title','')); paths text[]; readers text[]; writers text[];
  read_through timestamptz; moderator boolean;
begin
  perform 1 from public.lit_communities where id=p_club for update;
  role:=lit_private.community_scope(p_club,'chat',p_action<>'read');
  moderator:=role in ('owner','admin','moderator');
  if p_action='channel' then
    if role not in ('owner','admin') or length(title_value) not between 2 and 100 or length(body_value)>1000 then raise insufficient_privilege; end if;
    if coalesce((p_data->>'create')::boolean,false) and channel_id is not null then
      if exists(select 1 from lit_private.community_channels where conversation_id=channel_id and community_id=p_club) then
        return jsonb_build_object('id',channel_id);
      end if;
      insert into public.lit_conversations(id,conversation_type,title,created_by) values(channel_id,'group',title_value,actor);
      insert into lit_private.community_channels(conversation_id,community_id,position) values(channel_id,p_club,
        coalesce((select max(position)+1 from lit_private.community_channels where community_id=p_club),0));
    elsif channel_id is null then raise invalid_parameter_value;
    end if;
    readers:=array(select r from unnest(array['owner','admin','moderator','member']) r
      where r='owner' or coalesce(p_data->'read_roles','["admin","moderator","member"]') ? r);
    writers:=array(select r from unnest(readers) r
      where r='owner' or coalesce(p_data->'write_roles','["admin","moderator","member"]') ? r);
    update lit_private.community_channels ch set description=body_value,read_roles=readers,
      write_roles=writers,slow_seconds=coalesce((p_data->>'slow')::int,0),
      position=coalesce((p_data->>'position')::int,ch.position),
      archived_at=case when coalesce((p_data->>'archived')::boolean,false) then clock_timestamp() else null end
      where ch.community_id=p_club and ch.conversation_id=channel_id;
    if not found then raise insufficient_privilege; end if;
    update public.lit_conversations set title=title_value where id=channel_id;
    insert into lit_private.community_audit(community_id,actor_id,action,target_id) values(p_club,actor,'channel',channel_id);
    return jsonb_build_object('id',channel_id);
  end if;
  select * into channel_row from lit_private.community_channels ch where ch.community_id=p_club and ch.conversation_id=channel_id;
  if not found or not(role=any(channel_row.read_roles)) or channel_row.archived_at is not null then raise insufficient_privilege; end if;
  select * into message from public.lit_messages m where m.conversation_id=channel_id and m.id=entry_id;
  if p_action='send' then
    if not(role=any(channel_row.write_roles)) then raise insufficient_privilege; end if;
    if message.id is not null then
      if message.sender_id<>actor then raise insufficient_privilege; end if;
      return jsonb_build_object('id',entry_id);
    end if;
    paths:=lit_private.community_assets(p_club,actor,p_data->'assets');
    if (body_value='' and cardinality(paths)=0) or length(body_value)>6000 then raise invalid_parameter_value; end if;
    if parent is not null and not exists(select 1 from public.lit_messages m where m.id=parent and m.conversation_id=channel_id
      and coalesce(m.metadata->>'community_hidden','false')='false') then raise insufficient_privilege; end if;
    if channel_row.slow_seconds>0 and not moderator and exists(select 1 from public.lit_messages m
      where m.conversation_id=channel_id and m.sender_id=actor and m.created_at>now()-make_interval(secs=>channel_row.slow_seconds))
    then raise insufficient_privilege using message='Slow mode is active'; end if;
    insert into public.lit_messages(id,conversation_id,sender_id,body,reply_to,has_attachments,metadata)
      values(entry_id,channel_id,actor,body_value,parent,cardinality(paths)>0,jsonb_build_object('community_assets',paths));
    update public.lit_communities set activity_at=clock_timestamp() where id=p_club;
    insert into public.lit_notifications(user_id,actor_id,kind,title,body,entity_type,entity_id)
    select distinct p.id,actor,'community_mention','Вас упомянули в сообществе','Откройте чат сообщества','community',p_club
    from public.lit_profiles p join public.lit_community_members m on m.user_id=p.id and m.community_id=p_club
    where p.id<>actor and m.status='active' and m.role=any(channel_row.read_roles)
      and lower(p.username) in (select lower(match[2]) from regexp_matches(body_value,'(^|\s)@([A-Za-z0-9_]{1,32})','g') match)
    limit 12;
  elsif p_action='read' then
    if message.id is not null and coalesce(message.metadata->>'community_hidden','false')='false' then
      read_through:=message.created_at;
      insert into lit_private.community_channel_reads(conversation_id,actor_id,read_at) values(channel_id,actor,read_through)
        on conflict(conversation_id,actor_id) do update set read_at=greatest(community_channel_reads.read_at,excluded.read_at);
    end if;
  else
    if message.id is null or (message.metadata->>'community_hidden'='true' and not moderator) then raise insufficient_privilege; end if;
    if p_action='react' then
      if message.metadata->>'community_hidden'='true' then raise insufficient_privilege; end if;
      if coalesce((p_data->>'value')::boolean,false) then
        insert into lit_private.community_reactions(club_id,kind,target_id,actor_id) values(p_club,'message',entry_id,actor) on conflict do nothing;
      else delete from lit_private.community_reactions where kind='message' and target_id=entry_id and actor_id=actor;
      end if;
    elsif p_action='edit' then
      if (message.sender_id<>actor and not moderator) or length(body_value)>6000 or (body_value='' and not message.has_attachments) then raise insufficient_privilege; end if;
      update public.lit_messages set body=body_value,edited_at=clock_timestamp() where id=entry_id;
    elsif p_action in ('pin','unpin','hide','restore') then
      if not moderator and (p_action<>'hide' or message.sender_id<>actor) then raise insufficient_privilege; end if;
      update public.lit_messages set
        is_important=case p_action when 'pin' then true when 'unpin' then false else is_important end,
        metadata=case when p_action in ('hide','restore') then jsonb_set(metadata,'{community_hidden}',to_jsonb(p_action='hide')) else metadata end
        where id=entry_id;
      insert into lit_private.community_audit(community_id,actor_id,action,target_id,reason)
        values(p_club,actor,'message_'||p_action,entry_id,left(coalesce(p_data->>'reason',''),1000));
    else raise invalid_parameter_value; end if;
  end if;
  return jsonb_build_object('id',entry_id);
end
$$;

create function lit_private.community_reports(p_club uuid,p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare role text:=lit_private.community_scope(p_club,null,false); result jsonb;
begin
  if role not in ('owner','admin','moderator') then raise insufficient_privilege; end if;
  select coalesce(jsonb_agg(to_jsonb(t) order by created_at desc,id),'[]') into result from (
    select r.id,r.target_type,r.target_id,r.reason,r.details,r.status,r.created_at,p.nickname as reporter
    from lit_private.community_report_context ctx join public.lit_reports r on r.id=ctx.report_id
    left join public.lit_profiles p on p.id=r.reporter_id where ctx.club_id=p_club
    order by r.created_at desc,r.id limit 40 offset least(greatest(coalesce((p_data->>'offset')::int,0),0),100000)
  ) t;
  return result;
end
$$;

create function lit_private.community_report_change(p_club uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor(); role text; report_id uuid:=nullif(p_data->>'id','')::uuid;
  target uuid:=nullif(p_data->>'target','')::uuid; kind text:=p_data->>'kind'; section text; roles text[];
  reason text:=trim(coalesce(p_data->>'reason','')); next_status text:=p_data->>'status';
begin
  perform 1 from public.lit_communities where id=p_club for update;
  if p_action='resolve' then
    role:=lit_private.community_scope(p_club,null,true);
    if role not in ('owner','admin','moderator') or coalesce(next_status,'') not in ('resolved','dismissed') then raise insufficient_privilege; end if;
    update public.lit_reports r set status=next_status,moderator_id=actor,resolved_at=clock_timestamp()
      where r.id=report_id and exists(select 1 from lit_private.community_report_context x where x.report_id=r.id and x.club_id=p_club);
    if not found then raise insufficient_privilege; end if;
    insert into lit_private.community_audit(community_id,actor_id,action,target_id,reason) values(p_club,actor,'report_'||next_status,report_id,left(reason,1000));
  else
    if length(reason) not between 1 and 500 then raise invalid_parameter_value; end if;
    case kind
      when 'entry' then select e.kind into section from lit_private.community_entries e where e.id=target and e.club_id=p_club and not e.hidden;
      when 'reply' then select e.kind into section from lit_private.community_replies r join lit_private.community_entries e on e.id=r.entry_id
        where r.id=target and e.club_id=p_club and not e.hidden and not r.hidden;
      when 'message' then select 'chat',c.read_roles into section,roles from public.lit_messages m
        join lit_private.community_channels c on c.conversation_id=m.conversation_id where m.id=target and c.community_id=p_club
          and c.archived_at is null and coalesce(m.metadata->>'community_hidden','false')='false';
      when 'member' then select 'members' into section from public.lit_community_members m where m.community_id=p_club and m.user_id=target and m.status='active';
      else raise invalid_parameter_value;
    end case;
    if section is null then raise insufficient_privilege; end if;
    role:=lit_private.community_scope(p_club,case when section='members' then null else section end,false);
    if section='chat' and not(role=any(roles)) then raise insufficient_privilege; end if;
    insert into public.lit_reports(id,reporter_id,target_type,target_id,reason,details)
      values(report_id,actor,'community_'||kind,target::text,reason,left(coalesce(p_data->>'details',''),4000)) on conflict do nothing;
    if found then insert into lit_private.community_report_context(report_id,club_id) values(report_id,p_club); end if;
  end if;
  return jsonb_build_object('id',report_id);
end
$$;

create function lit_private.community_section(p_club uuid,p_section text,p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  case p_section
    when 'feed','discussions' then return lit_private.community_feed(p_club,p_section,p_data);
    when 'replies' then return lit_private.community_replies_list(p_club,(p_data->>'entry')::uuid,(p_data->>'offset')::int,nullif(p_data->>'reply','')::uuid);
    when 'chat' then return lit_private.community_chat_read(p_club,p_data);
    when 'reports' then return lit_private.community_reports(p_club,p_data);
    else raise invalid_parameter_value;
  end case;
end
$$;
create function lit_private.community_activity(p_club uuid,p_section text,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
begin
  case p_section
    when 'feed','discussions' then return lit_private.community_entry_change(p_club,p_action,p_data);
    when 'chat' then return lit_private.community_chat_change(p_club,p_action,p_data);
    when 'reports' then return lit_private.community_report_change(p_club,p_action,p_data);
    else raise invalid_parameter_value;
  end case;
end
$$;

revoke all on function lit_private.community_scope(uuid,text,boolean),lit_private.community_assets(uuid,uuid,jsonb),
  lit_private.community_poll(uuid),lit_private.community_feed(uuid,text,jsonb),lit_private.community_replies_list(uuid,uuid,integer,uuid),
  lit_private.community_reference(uuid,uuid,text),lit_private.community_entry_change(uuid,text,jsonb),lit_private.community_chat_read(uuid,jsonb),
  lit_private.community_chat_change(uuid,text,jsonb),lit_private.community_reports(uuid,jsonb),lit_private.community_report_change(uuid,text,jsonb),
  lit_private.community_section(uuid,text,jsonb),lit_private.community_activity(uuid,text,text,jsonb) from public,anon,authenticated;
create function public.lit_community_section(p_club uuid,p_section text,p_data jsonb)
returns jsonb language sql stable security invoker set search_path=''
as $$select lit_private.community_section(p_club,p_section,p_data)$$;
create function public.lit_community_activity(p_club uuid,p_section text,p_action text,p_data jsonb)
returns jsonb language sql security invoker set search_path=''
as $$select lit_private.community_activity(p_club,p_section,p_action,p_data)$$;
revoke all on function public.lit_community_section(uuid,text,jsonb),public.lit_community_activity(uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.lit_community_section(uuid,text,jsonb),public.lit_community_activity(uuid,text,text,jsonb),
  lit_private.community_section(uuid,text,jsonb),lit_private.community_activity(uuid,text,text,jsonb) to authenticated;

commit;
