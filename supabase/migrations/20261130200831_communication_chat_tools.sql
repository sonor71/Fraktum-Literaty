begin;

alter table lit_private.community_entries
  add column fandom_kind text not null default '' check(fandom_kind in ('','fanfic','fanart','theory'));

create table lit_private.community_notification_settings (
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  subject_id uuid not null,
  actor_id uuid not null references public.lit_profiles(id) on delete cascade,
  mode text not null check(mode in ('all','mentions','none')),
  primary key(club_id,subject_id,actor_id)
);
alter table lit_private.community_notification_settings enable row level security;
revoke all on lit_private.community_notification_settings from public,anon,authenticated;

create function lit_private.community_notification_setting(p_club uuid,p_channel uuid,p_mode text)
returns text language plpgsql security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); subject uuid:=coalesce(p_channel,p_club); stored text;
begin
  if lit_private.community_role(p_club) is null then raise insufficient_privilege; end if;
  if p_channel is not null and not exists(select from lit_private.community_channels ch where ch.community_id=p_club and ch.conversation_id=p_channel
    and ch.archived_at is null and lit_private.community_role(p_club)=any(ch.read_roles)) then raise insufficient_privilege; end if;
  if p_mode is not null then
    insert into lit_private.community_notification_settings(club_id,subject_id,actor_id,mode) values(p_club,subject,actor,p_mode)
      on conflict(club_id,subject_id,actor_id) do update set mode=excluded.mode;
    return p_mode;
  end if;
  select mode into stored from lit_private.community_notification_settings where club_id=p_club and subject_id=subject and actor_id=actor;
  return coalesce(stored,'mentions');
end
$$;
create function public.lit_community_notices(p_club uuid,p_channel uuid,p_mode text)
returns text language sql security invoker set search_path=''
as $$select lit_private.community_notification_setting(p_club,p_channel,p_mode)$$;
revoke all on function lit_private.community_notification_setting(uuid,uuid,text),
  public.lit_community_notices(uuid,uuid,text) from public,anon,authenticated;
grant execute on function lit_private.community_notification_setting(uuid,uuid,text),
  public.lit_community_notices(uuid,uuid,text) to authenticated;

create function lit_private.community_notice(p_club uuid,p_channel uuid,p_actor uuid,p_kind text,p_title text,p_body text)
returns void language sql set search_path=''
as $$
  insert into public.lit_notifications(user_id,actor_id,kind,title,body,entity_type,entity_id)
  select m.user_id,p_actor,p_kind,p_title,p_body,'community',p_club
  from public.lit_community_members m
  left join lit_private.community_notification_settings club on club.actor_id=m.user_id and club.club_id=p_club and club.subject_id=p_club
  left join lit_private.community_notification_settings channel on channel.actor_id=m.user_id and channel.club_id=p_club and channel.subject_id=p_channel
  where m.community_id=p_club and m.status='active' and m.user_id<>p_actor
    and coalesce(channel.mode,club.mode,'mentions')='all'
    and (p_channel is null or exists(select from lit_private.community_channels ch where ch.conversation_id=p_channel and m.role=any(ch.read_roles)))
$$;
revoke all on function lit_private.community_notice(uuid,uuid,uuid,text,text,text) from public,anon,authenticated;

create function lit_private.messenger_member(p_thread uuid,p_actor uuid)
returns boolean language sql stable set search_path=''
as $$
  select exists(select from public.lit_conversation_members m join public.lit_conversations c on c.id=m.conversation_id
    where c.id=p_thread and m.user_id=p_actor and c.archived_at is null and (c.expires_at is null or c.expires_at>now())
      and not exists(select from lit_private.community_channels ch where ch.conversation_id=c.id))
$$;

create function lit_private.messenger_command(p_thread uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); message uuid:=nullif(p_data->>'id','')::uuid; row_data public.lit_messages;
  text_value text:=trim(coalesce(p_data->>'text','')); query text:=lower(left(text_value,200));
  before_time timestamptz:=nullif(p_data->>'before','')::timestamptz;
  before_id uuid:=nullif(p_data->>'before_id','')::uuid;
  result jsonb;
begin
  if not lit_private.messenger_member(p_thread,actor) then raise insufficient_privilege; end if;
  if p_action in ('history','search') then
    if p_action='search' and length(query)<2 then raise invalid_parameter_value; end if;
    select coalesce(jsonb_agg(to_jsonb(page) order by created_at desc,id desc),'[]') into result from (
      select m.id,m.body,m.sender_id,m.created_at,m.edited_at,m.reply_to,m.is_important,
        coalesce((m.metadata->>'literary_deleted')::boolean,false) as removed,u.nickname,u.username
      from public.lit_messages m join public.lit_profiles u on u.id=m.sender_id
      where m.conversation_id=p_thread and (before_time is null or (m.created_at,m.id)<(before_time,before_id))
        and (p_action='history' or (m.metadata->>'literary_deleted' is distinct from 'true' and strpos(lower(m.body),query)>0))
      order by m.created_at desc,m.id desc limit 60
    ) page;
    return result;
  end if;
  select * into row_data from public.lit_messages where id=message and conversation_id=p_thread for update;
  if not found or row_data.metadata->>'literary_deleted'='true' then raise insufficient_privilege; end if;
  if p_action in ('edit','delete') then
    if row_data.sender_id<>actor then raise insufficient_privilege; end if;
    if p_action='edit' then
      if length(text_value) not between 1 and 6000 then raise invalid_parameter_value; end if;
      update public.lit_messages set body=text_value,edited_at=now() where id=message;
    else update public.lit_messages set body='',is_important=false,edited_at=now(),
      metadata=coalesce(metadata,'{}')||'{"literary_deleted":true}'::jsonb where id=message;
    end if;
  elsif p_action='pin' then
    if not exists(select from public.lit_conversations c where id=p_thread and (conversation_type='direct' or created_by=actor))
      then raise insufficient_privilege; end if;
    update public.lit_messages set is_important=coalesce((p_data->>'value')::boolean,false) where id=message;
  elsif p_action='forward' then
    -- A copy stays in the source conversation. This preserves current and future visibility.
    insert into public.lit_messages(id,conversation_id,sender_id,body,metadata)
      values((p_data->>'operation')::uuid,p_thread,actor,row_data.body,jsonb_build_object('literary_forward',message))
      on conflict(id) do nothing;
  else raise invalid_parameter_value;
  end if;
  return jsonb_build_object('id',message);
end
$$;

create function public.lit_messenger_command(p_thread uuid,p_action text,p_data jsonb)
returns jsonb language sql security invoker set search_path=''
as $$select lit_private.messenger_command(p_thread,p_action,p_data)$$;
revoke all on function lit_private.messenger_member(uuid,uuid),lit_private.messenger_command(uuid,text,jsonb),
  public.lit_messenger_command(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function lit_private.messenger_command(uuid,text,jsonb),public.lit_messenger_command(uuid,text,jsonb) to authenticated;

create function lit_private.messenger_reply_scope()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if new.reply_to is not null and not exists(select from public.lit_messages target
    where target.id=new.reply_to and target.conversation_id=new.conversation_id) then raise insufficient_privilege;
  end if;
  if tg_op='UPDATE' and current_setting('role',true)='authenticated' and
    (new.conversation_id<>old.conversation_id or new.sender_id is distinct from old.sender_id or new.id<>old.id) then
    raise insufficient_privilege;
  end if;
  return new;
end
$$;
revoke all on function lit_private.messenger_reply_scope() from public,anon,authenticated;
create trigger literary_messenger_reply_scope before insert or update of reply_to,conversation_id,sender_id,id on public.lit_messages
  for each row execute function lit_private.messenger_reply_scope();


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
    left join public.lit_works w on w.id=v.work_id and w.status='published'
    cross join lateral(select count(*) as replies from lit_private.community_replies r where r.entry_id=e.id and not r.hidden) statistics
    cross join lateral(select count(*) as likes from lit_private.community_reactions r where r.kind='entry' and r.target_id=e.id) popularity
    where e.club_id=p_club and e.kind=p_section and (coalesce(p_data->>'fandom_kind','')='' or e.fandom_kind=p_data->>'fandom_kind') and (not e.hidden or role in ('owner','admin','moderator'))
      and (target is null or e.id=target) and (nullif(p_data->>'category','') is null or e.category_id=nullif(p_data->>'category','')::uuid)
    order by ordinal limit 20 offset skip
  ) page;
  return jsonb_build_object('items',rows,'categories',categories);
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

create or replace function lit_private.community_chat_change(p_club uuid,p_action text,p_data jsonb)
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
    update lit_private.community_channels ch set description=body_value,category=left(trim(coalesce(p_data->>'category','')),80),read_roles=readers,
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
    perform lit_private.community_notice(p_club,channel_id,actor,'community_message','Новое сообщение в канале','Откройте канал, чтобы прочитать.');
    insert into public.lit_notifications(user_id,actor_id,kind,title,body,entity_type,entity_id)
    select distinct p.id,actor,'community_mention','Вас упомянули в сообществе','Откройте чат сообщества','community',p_club
    from public.lit_profiles p join public.lit_community_members m on m.user_id=p.id and m.community_id=p_club
    where p.id<>actor and m.status='active' and m.role=any(channel_row.read_roles)
      and coalesce((select mode from lit_private.community_notification_settings where club_id=p_club and subject_id=channel_id and actor_id=p.id),
        (select mode from lit_private.community_notification_settings where club_id=p_club and subject_id=p_club and actor_id=p.id),'mentions')='mentions'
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

create or replace function lit_private.voice_reserve(p_scope text,p_target uuid,p_actor uuid,p_session_until timestamptz)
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
    if p_scope='group' and not exists(select from lit_private.voice_seats where room=room_name) then
      insert into public.lit_notifications(user_id,actor_id,kind,title,body,entity_type,entity_id)
        select m.user_id,p_actor,'group_call','Начался групповой звонок',c.title,'conversation',p_target
        from public.lit_conversation_members m join public.lit_conversations c on c.id=m.conversation_id
        where c.id=p_target and m.user_id<>p_actor and coalesce(m.notification_mode,'all') not in ('none','mute','muted');
    end if;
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

commit;
