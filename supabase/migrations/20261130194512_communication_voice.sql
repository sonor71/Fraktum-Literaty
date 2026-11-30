begin;

-- Preserve group creation by the owner and direct chat creation through the existing definer RPC.
create policy literary_conversation_owner_invites on public.lit_conversation_members as restrictive
  for insert to anon,authenticated with check(exists(select from public.lit_conversations c
    where c.id=conversation_id and c.created_by=auth.uid()));
revoke update on public.lit_conversation_members from public,anon,authenticated;
grant update(notification_mode,sounds_enabled) on public.lit_conversation_members to authenticated;

create table lit_private.voice_channels (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  title text not null check(length(title) between 2 and 100),
  category text not null default '' check(length(category)<=80),
  position integer not null default 0,
  read_roles text[] not null default array['owner','admin','moderator','member'],
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index voice_channels_by_club on lit_private.voice_channels(club_id,position,id);
create table lit_private.voice_seats (
  id uuid primary key default gen_random_uuid(),
  room text not null,
  scope text not null check(scope in ('group','voice')),
  target uuid not null,
  actor uuid not null references public.lit_profiles(id) on delete cascade,
  session_until timestamptz not null,
  last_seen timestamptz not null default now(),
  unique (room,actor)
);
create index voice_seats_by_actor on lit_private.voice_seats(actor);

alter table lit_private.voice_channels enable row level security;
alter table lit_private.voice_seats enable row level security;
revoke all on lit_private.voice_channels,lit_private.voice_seats from public,anon,authenticated;

create function lit_private.voice_authorized(p_scope text,p_target uuid,p_actor uuid)
returns boolean language sql stable set search_path=''
as $$
  select case p_scope
    when 'group' then exists(
      select 1 from public.lit_conversation_members m join public.lit_conversations c on c.id=m.conversation_id
      where m.user_id=p_actor and c.id=p_target and c.conversation_type in ('group','project') and c.archived_at is null
        and (c.expires_at is null or c.expires_at>now())
        and not exists(select 1 from lit_private.community_channels x where x.conversation_id=c.id))
    when 'voice' then exists(
      select 1 from lit_private.voice_channels v join public.lit_communities c on c.id=v.club_id
      left join public.lit_community_members m on m.community_id=c.id and m.user_id=p_actor
      where v.id=p_target and v.archived_at is null and c.archived_at is null and
        (c.space_format='flood' or 'voice'=any(c.sections)) and
        (case when c.owner_id=p_actor then 'owner' when m.status='active' then
          case when m.role='owner' then 'member' else m.role end end)=any(v.read_roles)
        and (m.restricted_until is null or m.restricted_until<=now() or c.owner_id=p_actor))
    else false end
$$;

create function lit_private.voice_channel_rpc(p_club uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor();
  club public.lit_communities;
  role text;
  channel uuid:=nullif(p_data->>'id','')::uuid;
  title_value text:=trim(coalesce(p_data->>'title',''));
  channel_roles text[]:=array(select distinct value from jsonb_array_elements_text(coalesce(p_data->'read_roles','[]')) where value in ('owner','admin','moderator','member'));
  result jsonb;
begin
  if p_action='save' then
    select * into club from public.lit_communities where id=p_club for update;
  else select * into club from public.lit_communities where id=p_club;
  end if;
  role:=lit_private.community_role(p_club);
  if club.id is null or club.archived_at is not null or role is null
    or not (club.space_format='flood' or 'voice'=any(club.sections)) then raise insufficient_privilege; end if;
  if p_action='list' then
    select coalesce(jsonb_agg(to_jsonb(page) order by position,id),'[]') into result from (
      select v.id,v.title,v.category,v.position,v.read_roles,v.archived_at,
        (select count(*) from lit_private.voice_seats s where s.scope='voice' and s.target=v.id and s.last_seen>now()-interval '25 seconds') as participants
      from lit_private.voice_channels v where v.club_id=p_club and
        ((v.archived_at is null and role=any(v.read_roles)) or role in ('owner','admin'))
    ) page;
    return result;
  end if;
  if p_action<>'save' or role not in ('owner','admin') or not lit_private.community_can_write(p_club) then raise insufficient_privilege; end if;
  if channel is null or length(title_value) not between 2 and 100 or not ('owner'=any(channel_roles)) then raise invalid_parameter_value; end if;
  if coalesce((p_data->>'create')::boolean,false) then
    insert into lit_private.voice_channels(id,club_id,title,category,position,read_roles)
      values(channel,p_club,title_value,left(trim(coalesce(p_data->>'category','')),80),
        coalesce((p_data->>'position')::int,0),channel_roles) on conflict(id) do nothing;
    if not found and not exists(select 1 from lit_private.voice_channels where id=channel and club_id=p_club) then
      raise insufficient_privilege;
    end if;
  else
    update lit_private.voice_channels
      set title=title_value,category=left(trim(coalesce(p_data->>'category','')),80),position=coalesce((p_data->>'position')::int,0),
        read_roles=channel_roles,archived_at=case when coalesce((p_data->>'archived')::boolean,false) then coalesce(archived_at,now()) end
      where id=channel and club_id=p_club;
    if not found then raise insufficient_privilege; end if;
  end if;
  if found then
    insert into lit_private.community_audit(community_id,actor_id,action,target_id) values(p_club,actor,'voice_channel',channel);
  end if;
  return jsonb_build_object('id',channel);
end
$$;

create function public.lit_community_voice(p_club uuid,p_action text,p_data jsonb)
returns jsonb language sql security invoker set search_path=''
as $$select lit_private.voice_channel_rpc(p_club,p_action,p_data)$$;

create function lit_private.voice_reserve(p_scope text,p_target uuid,p_actor uuid,p_session_until timestamptz)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  room_name text:=p_scope||'-'||p_target::text;
  seat uuid;
  actor_name text;
begin
  if p_session_until<=now()+interval '10 seconds' or not lit_private.voice_authorized(p_scope,p_target,p_actor) then
    raise insufficient_privilege using message='Room access denied';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('lit-voice:'||room_name,0));
  -- Recheck after the admission wait so an already revoked membership cannot reserve a place.
  if not lit_private.voice_authorized(p_scope,p_target,p_actor) then raise insufficient_privilege; end if;
  select id into seat from lit_private.voice_seats where room=room_name and actor=p_actor;
  if seat is null then
    if (select count(*) from lit_private.voice_seats where room=room_name)>=10 then
      raise sqlstate 'PT409' using message='В звонке уже 10 участников';
    end if;
    insert into lit_private.voice_seats(room,scope,target,actor,session_until)
      values(room_name,p_scope,p_target,p_actor,p_session_until) returning id into seat;
  else
    update lit_private.voice_seats set session_until=p_session_until,last_seen=clock_timestamp() where id=seat;
  end if;
  select coalesce(nullif(nickname,''),nullif(username,''),'Участник') into actor_name from public.lit_profiles where id=p_actor;
  return jsonb_build_object('room',room_name,'seat',seat,'name',actor_name);
end
$$;

create function lit_private.voice_roster()
returns table(id uuid,room text,actor uuid,eligible boolean,stale boolean,retry_at text)
language sql stable security definer set search_path=''
as $$
  select s.id,s.room,s.actor,s.session_until>now() and lit_private.voice_authorized(s.scope,s.target,s.actor),
    s.last_seen<now()-interval '75 seconds',s.last_seen::text from lit_private.voice_seats s
$$;

create function lit_private.voice_refresh(p_id uuid)
returns boolean language sql security definer set search_path=''
as $$
  update lit_private.voice_seats s set last_seen=clock_timestamp()
  where s.id=p_id and s.session_until>now() and lit_private.voice_authorized(s.scope,s.target,s.actor)
  returning true
$$;

create function lit_private.voice_release(p_id uuid,p_actor uuid,p_seen timestamptz)
returns boolean language sql security definer set search_path=''
as $$
  delete from lit_private.voice_seats where id=p_id and (p_actor is null or actor=p_actor)
    and (p_seen is null or last_seen<=p_seen) returning true
$$;

do $$
begin
  if not exists(select 1 from pg_roles where rolname='lit_voice_api') then create role lit_voice_api nologin; end if;
end
$$;
grant usage on schema lit_private to lit_voice_api;
revoke all on function lit_private.voice_authorized(text,uuid,uuid),lit_private.voice_reserve(text,uuid,uuid,timestamptz),
  lit_private.voice_roster(),lit_private.voice_refresh(uuid),lit_private.voice_release(uuid,uuid,timestamptz)
  from public,anon,authenticated;
grant execute on function lit_private.voice_reserve(text,uuid,uuid,timestamptz),lit_private.voice_roster(),
  lit_private.voice_refresh(uuid),lit_private.voice_release(uuid,uuid,timestamptz) to lit_voice_api;
revoke all on function public.lit_community_voice(uuid,text,jsonb),lit_private.voice_channel_rpc(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.lit_community_voice(uuid,text,jsonb),lit_private.voice_channel_rpc(uuid,text,jsonb) to authenticated;

commit;
