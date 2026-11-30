begin;

create table lit_private.bot_apps (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.lit_profiles(id) on delete cascade,
  name text not null check(length(name) between 2 and 80),
  description text not null default '' check(length(description)<=1800),
  listed boolean not null default false,
  created_at timestamptz not null default now()
);
create index bot_apps_owner on lit_private.bot_apps(owner_id,id);
create table lit_private.bots (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null unique references lit_private.bot_apps(id) on delete cascade,
  token_hash bytea unique check(token_hash is null or octet_length(token_hash)=32),
  created_at timestamptz not null default now()
);
create table lit_private.bot_installations (
  bot_id uuid not null references lit_private.bots(id) on delete cascade,
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  configured_by uuid not null references public.lit_profiles(id),
  scopes text[] not null,
  channels uuid[] not null,
  created_at timestamptz not null default now(),
  primary key(bot_id,club_id)
);
create index bot_installations_club on lit_private.bot_installations(club_id,bot_id);
create table lit_private.bot_commands (
  bot_id uuid not null references lit_private.bots(id) on delete cascade,
  name text not null check(name ~ '^[a-z][a-z0-9_-]{1,31}$'),
  description text not null check(length(description) between 1 and 100),
  primary key(bot_id,name)
);
create table lit_private.bot_events (
  id bigint generated always as identity primary key,
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  channel_id uuid,
  bot_id uuid,
  kind text not null,
  body jsonb not null,
  created_at timestamptz not null default now()
);
create index bot_events_by_club on lit_private.bot_events(club_id,id);
create index bot_events_time on lit_private.bot_events(created_at);
alter table public.lit_messages alter column sender_id drop not null;
alter table public.lit_messages add column literary_bot_id uuid references lit_private.bots(id),
  add constraint lit_messages_single_sender check((sender_id is null)<>(literary_bot_id is null));
-- A user must not create bot messages through the legacy messenger policy.
create policy literary_bot_message_write on public.lit_messages as restrictive for insert to anon,authenticated
  with check(literary_bot_id is null and sender_id is not null);
create policy literary_bot_message_update on public.lit_messages as restrictive for update to anon,authenticated
  using(literary_bot_id is null) with check(literary_bot_id is null and sender_id is not null);

do $$
declare rel text;
begin
  foreach rel in array array['bot_apps','bots','bot_installations','bot_commands','bot_events'] loop
    execute format('alter table lit_private.%I enable row level security',rel);
    execute format('revoke all on lit_private.%I from public,anon,authenticated',rel);
  end loop;
end
$$;

create function lit_private.bot_channel(p_club uuid,p_channel uuid)
returns boolean language sql stable set search_path=''
as $$
  select exists(select from lit_private.community_channels ch join public.lit_communities c on c.id=ch.community_id
    where ch.conversation_id=p_channel and c.id=p_club and ch.archived_at is null and c.archived_at is null
      and 'chat'=any(c.sections) and 'member'=any(ch.read_roles))
$$;

create function lit_private.bot_portal(p_action text,p_data jsonb)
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
  if p_action='mine' then
    select coalesce(jsonb_agg(to_jsonb(row_data) order by created_at,id),'[]') into result from (
      select a.id,a.name,a.description,a.listed,a.created_at,b.id as bot,b.token_hash is not null as token_active,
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
      where (a.listed or a.owner_id=actor) and b.token_hash is not null order by a.name,b.id limit 50 offset least(greatest(coalesce((p_data->>'offset')::int,0),0),10000)
    ) page);
  elsif p_action='save' then
    perform pg_advisory_xact_lock(hashtextextended('lit-bot-owner:'||actor::text,0));
    if exists(select from lit_private.bot_apps where id=app and owner_id=actor) then
      update lit_private.bot_apps set name=name_value,description=coalesce(p_data->>'description',''),
        listed=coalesce((p_data->>'listed')::boolean,false) where id=app and owner_id=actor;
    else
      if (select count(*) from lit_private.bot_apps where owner_id=actor)>=10 then raise sqlstate 'PT429' using message='Лимит приложений'; end if;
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
        and (a.listed or a.owner_id=actor or exists(select from lit_private.bot_installations where bot_id=bot and club_id=club)))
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

create function public.lit_community_bot_portal(p_action text,p_data jsonb)
returns jsonb language sql security invoker set search_path=''
as $$select lit_private.bot_portal(p_action,p_data)$$;

create function lit_private.bot_interaction(p_channel uuid,p_command text,p_args text,p_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); ch lit_private.community_channels; matched uuid;
begin
  select * into ch from lit_private.community_channels where conversation_id=p_channel and archived_at is null;
  if not found then raise insufficient_privilege; end if;
  if not (lit_private.community_scope(ch.community_id,'chat',true)=any(ch.write_roles)) then raise insufficient_privilege; end if;
  select i.bot_id into matched from lit_private.bot_installations i join lit_private.bot_commands c on c.bot_id=i.bot_id
    join lit_private.bots b on b.id=i.bot_id where i.club_id=ch.community_id and p_channel=any(i.channels)
    and 'interaction'=any(i.scopes) and b.token_hash is not null and c.name=p_command order by i.created_at,i.bot_id limit 1;
  if matched is null or not lit_private.bot_channel(ch.community_id,p_channel) or p_id is null then raise insufficient_privilege using message='Команда недоступна в канале'; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text||':lit-bot-interactions',0));
  -- Retries refer to the same event. Clients do not select the bot or forge the actor.
  if exists(select from lit_private.bot_events where club_id=ch.community_id and kind='INTERACTION_CREATE'
    and body->>'id'=p_id::text and body->>'actor'=actor::text and channel_id=p_channel) then return jsonb_build_object('id',p_id); end if;
  if (select count(*) from lit_private.bot_events where club_id=ch.community_id and kind='INTERACTION_CREATE'
    and created_at>now()-interval '10 seconds' and body->>'actor'=actor::text)>=8 then raise sqlstate 'PT429'; end if;
  insert into lit_private.bot_events(club_id,channel_id,bot_id,kind,body)
    values(ch.community_id,p_channel,matched,'INTERACTION_CREATE',jsonb_build_object('id',p_id,'actor',actor,'command',p_command,'args',left(coalesce(p_args,''),1000)));
  return jsonb_build_object('id',p_id);
end
$$;

create function public.lit_community_bot_interaction(p_channel uuid,p_command text,p_args text,p_id uuid)
returns jsonb language sql security invoker set search_path=''
as $$select lit_private.bot_interaction(p_channel,p_command,p_args,p_id)$$;

create function lit_private.record_bot_event()
returns trigger language plpgsql security definer set search_path=''
as $$
declare club uuid; channel uuid; event text; obj jsonb; msg public.lit_messages;
begin
  if tg_table_name='lit_messages' then
    if tg_op='DELETE' then msg:=old; else msg:=new; end if;
    channel:=msg.conversation_id;
    select community_id into club from lit_private.community_channels where conversation_id=channel;
    if club is null then return null; end if;
    if tg_op='INSERT' then event:='MESSAGE_CREATE';
    elsif tg_op='DELETE' then event:='MESSAGE_DELETE';
    elsif coalesce(new.metadata->>'community_hidden','false')='true' and coalesce(old.metadata->>'community_hidden','false')='false' then event:='MESSAGE_DELETE';
    elsif coalesce(new.metadata->>'community_hidden','false')='false'
      and (new.body is distinct from old.body or old.metadata->>'community_hidden'='true') then event:='MESSAGE_UPDATE';
    else return null;
    end if;
    obj:=jsonb_build_object('id',msg.id,'author_id',msg.sender_id,'bot_id',msg.literary_bot_id,
      'text',case when event<>'MESSAGE_DELETE' then msg.body end);
  elsif tg_table_name='lit_community_members' then
    if tg_op='INSERT' and new.status='active' or tg_op='UPDATE' and new.status='active' and old.status<>'active' then
      event:='MEMBER_JOIN';club:=new.community_id;obj:=jsonb_build_object('id',new.user_id);
    elsif tg_op='DELETE' and old.status='active' or tg_op='UPDATE' and old.status='active' and new.status<>'active' then
      event:='MEMBER_LEAVE';club:=old.community_id;obj:=jsonb_build_object('id',old.user_id);
    else return null;
    end if;
  elsif tg_table_name='community_channels' then
    event:=case when tg_op='INSERT' then 'CHANNEL_CREATE' else 'CHANNEL_UPDATE' end;
    club:=new.community_id;channel:=new.conversation_id;
    obj:=jsonb_build_object('id',channel);
  elsif tg_table_name='community_reactions' and new.kind='message' then
    select * into msg from public.lit_messages where id=new.target_id;
    channel:=msg.conversation_id;
    select community_id into club from lit_private.community_channels where conversation_id=channel;
    event:='REACTION_ADD';obj:=jsonb_build_object('id',msg.id,'actor',new.actor_id);
  end if;
  if event is not null and club is not null and exists(select from lit_private.bot_installations where club_id=club) then
    insert into lit_private.bot_events(club_id,channel_id,kind,body) values(club,channel,event,obj);
  end if;
  return null;
end
$$;

create trigger literary_bot_message_events after insert or update or delete on public.lit_messages
  for each row execute function lit_private.record_bot_event();
create trigger literary_bot_member_events after insert or update of status or delete on public.lit_community_members
  for each row execute function lit_private.record_bot_event();
create trigger literary_bot_channel_events after insert or update on lit_private.community_channels
  for each row execute function lit_private.record_bot_event();
create trigger literary_bot_reaction_events after insert on lit_private.community_reactions
  for each row execute function lit_private.record_bot_event();

create function lit_private.bot_request(p_hash text,p_action text,p_data jsonb)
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
  select id into bot from lit_private.bots where token_hash=decode(p_hash,'hex') for share;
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

do $$
begin
  if not exists(select from pg_roles where rolname='lit_bot_api') then create role lit_bot_api nologin; end if;
end
$$;
grant usage on schema lit_private to lit_bot_api;
revoke all on function lit_private.bot_request(text,text,jsonb),lit_private.bot_channel(uuid,uuid),lit_private.record_bot_event(),
  lit_private.bot_portal(text,jsonb),public.lit_community_bot_portal(text,jsonb),
  lit_private.bot_interaction(uuid,text,text,uuid),public.lit_community_bot_interaction(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function lit_private.bot_request(text,text,jsonb) to lit_bot_api;
create function lit_private.bot_prune_events()
returns bigint language sql security definer set search_path=''
as $$
  with pruned as (
    delete from lit_private.bot_events where id in (
      select id from lit_private.bot_events where created_at<now()-interval '7 days' order by created_at limit 2000
    ) returning 1
  ) select count(*) from pruned
$$;
revoke all on function lit_private.bot_prune_events() from public,anon,authenticated;
grant execute on function lit_private.bot_prune_events() to lit_bot_api;

grant execute on function lit_private.bot_portal(text,jsonb),public.lit_community_bot_portal(text,jsonb),
  lit_private.bot_interaction(uuid,text,text,uuid),public.lit_community_bot_interaction(uuid,text,text,uuid) to authenticated;

create or replace function lit_private.community_chat_read(p_club uuid,p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  role text:=lit_private.community_scope(p_club,'chat',false); actor uuid:=auth.uid();
  channel uuid:=nullif(p_data->>'channel','')::uuid; earlier timestamptz:=nullif(p_data->>'before','')::timestamptz;
  channels jsonb; messages jsonb; permission boolean; anchor uuid:=nullif(p_data->>'message','')::uuid;
begin
  select coalesce(jsonb_agg(to_jsonb(row) order by position,id),'[]') into channels from (
    select c.id,c.title,ch.description,ch.category,ch.position,ch.slow_seconds,ch.read_roles,ch.write_roles,ch.archived_at,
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
    select m.id,m.sender_id as author_id,coalesce(p.nickname,app.name) as nickname,p.username,m.literary_bot_id,m.body,m.reply_to,m.created_at,m.edited_at,
      coalesce(m.metadata->'community_assets','[]') as assets,m.is_important as pinned,
      coalesce((m.metadata->>'community_hidden')::boolean,false) as hidden,
      (select count(*) from lit_private.community_reactions x where x.kind='message' and x.target_id=m.id) as likes,
      exists(select 1 from lit_private.community_reactions x where x.kind='message' and x.target_id=m.id and x.actor_id=actor) as liked
    from public.lit_messages m left join public.lit_profiles p on p.id=m.sender_id left join lit_private.bots bot on bot.id=m.literary_bot_id left join lit_private.bot_apps app on app.id=bot.app_id
    where m.conversation_id=channel and (anchor is null or m.id=anchor) and (earlier is null or (m.created_at,m.id)<(earlier,(p_data->>'before_id')::uuid))
      and (coalesce(m.metadata->>'community_hidden','false')='false' or role in ('owner','admin','moderator'))
    order by m.created_at desc,m.id desc limit 45
  ) page;
  return jsonb_build_object('channels',channels,'channel',channel,'messages',messages,'can_send',permission);
end
$$;

commit;
