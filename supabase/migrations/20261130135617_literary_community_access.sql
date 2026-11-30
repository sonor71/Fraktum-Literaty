-- Requires the existing Literary community, membership, chat and notification tables.
begin;

alter table public.lit_communities
  add column slug text,
  add column banner_path text,
  add column rules text not null default '',
  add column category text not null default 'club',
  add column genres text[] not null default '{}',
  add column topics text[] not null default '{}',
  add column tags text[] not null default '{}',
  add column language text not null default 'ru',
  add column age_rating text not null default 'general',
  add column sections text[] not null default array['feed','discussions','chat','books','events','projects'],
  add column activity_at timestamptz,
  add column archived_at timestamptz;

-- Preserve historical IDs, ownership, access and membership records.
update public.lit_communities set slug='club-'||replace(id::text,'-','');
alter table public.lit_communities alter column slug set not null;
create unique index lit_communities_slug_unique on public.lit_communities(slug);
alter table public.lit_community_members add column restricted_until timestamptz;
create index lit_community_members_user on public.lit_community_members(user_id,status,community_id);
create index lit_communities_category_date on public.lit_communities(category,created_at desc,id) where archived_at is null;

create table lit_private.community_invitations (
  community_id uuid references public.lit_communities(id) on delete cascade,
  user_id uuid references public.lit_profiles(id) on delete cascade,
  inviter_id uuid references public.lit_profiles(id) on delete set null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key(community_id,user_id)
);
create index community_invitations_user on lit_private.community_invitations(user_id,expires_at);

create table lit_private.community_audit (
  id bigint generated always as identity primary key,
  community_id uuid not null references public.lit_communities(id) on delete cascade,
  actor_id uuid references public.lit_profiles(id) on delete set null,
  action text not null,
  target_id uuid,
  reason text not null default '',
  created_at timestamptz not null default clock_timestamp()
);
create index community_audit_club on lit_private.community_audit(community_id,id desc);

create table lit_private.community_membership_receipts (
  community_id uuid references public.lit_communities(id) on delete cascade,
  actor_id uuid references public.lit_profiles(id) on delete cascade,
  operation_id uuid not null,
  request jsonb not null,
  result jsonb not null,
  primary key(community_id,actor_id,operation_id)
);
alter table lit_private.community_membership_receipts enable row level security;
revoke all on lit_private.community_membership_receipts from public,anon,authenticated;

create table lit_private.community_channels (
  conversation_id uuid primary key references public.lit_conversations(id) on delete restrict,
  community_id uuid not null references public.lit_communities(id) on delete cascade,
  description text not null default '',
  read_roles text[] not null default array['owner','admin','moderator','member'],
  write_roles text[] not null default array['owner','admin','moderator','member'],
  slow_seconds integer not null default 0 check(slow_seconds between 0 and 3600),
  position integer not null default 0,
  archived_at timestamptz
);
create index community_channels_club on lit_private.community_channels(community_id,position);

alter table lit_private.community_invitations enable row level security;
alter table lit_private.community_audit enable row level security;
alter table lit_private.community_channels enable row level security;
revoke all on lit_private.community_invitations,lit_private.community_audit,lit_private.community_channels from public,anon,authenticated;

-- Retain the historical policies in the catalogue. Restrictive policies close
-- older direct endpoints, including any inherited column grants.
alter table public.lit_communities enable row level security;
alter table public.lit_community_members enable row level security;
revoke all on public.lit_communities,public.lit_community_members from public,anon,authenticated;
create policy lit_community_server_only on public.lit_communities as restrictive for all to anon,authenticated using(false) with check(false);
create policy lit_community_members_server_only on public.lit_community_members as restrictive for all to anon,authenticated using(false) with check(false);

create function lit_private.is_community_channel(p_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$select exists(select 1 from lit_private.community_channels where conversation_id=p_id)$$;
revoke all on function lit_private.is_community_channel(uuid) from public,anon,authenticated;
grant execute on function lit_private.is_community_channel(uuid) to anon,authenticated;

-- Channel evaluation uses current club membership. Legacy conversation grants
-- must never expose history or let someone join a channel by inserting their ID.
create policy community_conversations_isolation on public.lit_conversations as restrictive for all to anon,authenticated
  using(not lit_private.is_community_channel(id)) with check(not lit_private.is_community_channel(id));
create policy community_conversation_members_isolation on public.lit_conversation_members as restrictive for all to anon,authenticated
  using(not lit_private.is_community_channel(conversation_id)) with check(not lit_private.is_community_channel(conversation_id));
create policy community_messages_isolation on public.lit_messages as restrictive for all to anon,authenticated
  using(not lit_private.is_community_channel(conversation_id)) with check(not lit_private.is_community_channel(conversation_id));
create policy community_calls_isolation on public.lit_calls as restrictive for all to anon,authenticated
  using(not lit_private.is_community_channel(conversation_id)) with check(not lit_private.is_community_channel(conversation_id));

create function lit_private.community_role(p_id uuid)
returns text language sql stable security definer set search_path=''
as $$
  select case when c.owner_id=auth.uid() then 'owner' when m.status='active' then
    case when m.role='owner' then 'member' else m.role end end
  from public.lit_communities c
  left join public.lit_community_members m on m.community_id=c.id and m.user_id=auth.uid()
  where c.id=p_id and auth.uid() is not null
$$;

create function lit_private.community_can_write(p_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$
  select coalesce(lit_private.community_role(c.id) is not null and c.archived_at is null and
    (m.restricted_until is null or m.restricted_until<=clock_timestamp() or c.owner_id=auth.uid()), false)
  from public.lit_communities c
  left join public.lit_community_members m on m.community_id=c.id and m.user_id=auth.uid()
  where c.id=p_id
$$;

create function lit_private.community_actor()
returns uuid language plpgsql stable set search_path=''
as $$
declare actor uuid:=auth.uid();
begin
  if actor is null then raise insufficient_privilege using message='Sign in required'; end if;
  return actor;
end
$$;

create function lit_private.community_summary(p_id uuid)
returns jsonb language sql stable security definer set search_path=''
as $$
  select jsonb_build_object(
    'id',c.id,'slug',c.slug,'name',c.name,'description',c.description,'avatar_path',c.avatar_path,'banner_path',c.banner_path,
    'access',c.access,'category',c.category,'genres',c.genres,'topics',c.topics,'tags',c.tags,'language',c.language,
    'age_rating',c.age_rating,'sections',c.sections,'created_at',c.created_at,'archived_at',c.archived_at,
    'members',(select count(*) from public.lit_community_members x where x.community_id=c.id and x.status='active'),
    'my_role',lit_private.community_role(c.id),'my_status',m.status,'invited',i.user_id is not null,
    'can_write',lit_private.community_can_write(c.id),'rules',case when c.access<>'private' or lit_private.community_role(c.id) is not null then c.rules else '' end
  )
  from public.lit_communities c
  left join public.lit_community_members m on m.community_id=c.id and m.user_id=auth.uid()
  left join lit_private.community_invitations i on i.community_id=c.id and i.user_id=auth.uid() and i.expires_at>now()
  where c.id=p_id
$$;

create function lit_private.community_media_path(p_path text,p_community uuid,p_actor uuid)
returns boolean language sql stable security definer set search_path=''
as $$
  select p_path is null or (
    split_part(p_path,'/',1)=p_actor::text and split_part(p_path,'/',2)=p_community::text
    and p_path ~ '^[a-f0-9-]{36}/[a-f0-9-]{36}/[a-f0-9-]{36}\.(png|jpg|webp|gif|mp4|webm)$'
    and exists(select 1 from storage.objects where bucket_id='lit-community-media' and name=p_path))
$$;

create function lit_private.community_add_channel(p_club uuid,p_actor uuid,p_name text)
returns uuid language plpgsql security definer set search_path=''
as $$
declare result uuid:=gen_random_uuid();
begin
  insert into public.lit_conversations(id,conversation_type,title,created_by) values(result,'group',p_name,p_actor);
  insert into lit_private.community_channels(conversation_id,community_id,position)
    values(result,p_club,coalesce((select max(position)+1 from lit_private.community_channels where community_id=p_club),0));
  return result;
end
$$;

insert into public.lit_community_members(community_id,user_id,role,status)
  select id,owner_id,'owner','active' from public.lit_communities
  on conflict(community_id,user_id) do update set role='owner',status='active';

do $$
declare club public.lit_communities;
begin
  for club in select * from public.lit_communities loop
    perform lit_private.community_add_channel(club.id,club.owner_id,'Общий чат');
  end loop;
end
$$;

create function lit_private.community_list(p_tab text,p_query text,p_category text,p_sort text,p_offset integer)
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
    where (c.archived_at is null or p_tab='managed') and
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

create function lit_private.community_get(p_address text)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); club public.lit_communities;
begin
  select * into club from public.lit_communities where slug=p_address
    or (p_address ~ '^[a-f0-9-]{36}$' and id::text=p_address)
    order by (id::text=p_address) desc limit 1;
  if not found or (club.archived_at is not null and club.owner_id<>actor)
     or (club.access='private' and lit_private.community_role(club.id) is null and not exists(
       select 1 from lit_private.community_invitations i where i.community_id=club.id and i.user_id=actor and expires_at>now()))
  then raise insufficient_privilege using message='Community unavailable'; end if;
  return lit_private.community_summary(club.id);
end
$$;

create function lit_private.community_save(p_id uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor(); club public.lit_communities; creating boolean:=coalesce((p_data->>'create')::boolean,false);
  name_value text:=trim(coalesce(p_data->>'name','')); address text:=trim(lower(coalesce(p_data->>'slug','')));
  category_value text:=p_data->>'category'; access_mode text:=p_data->>'access'; lang text:=p_data->>'language'; rating text:=p_data->>'age_rating';
  fields text[]:=array['feed','discussions','chat','books','events','projects'];
  parts text[]; genres_value text[]; topics_value text[]; tags_value text[];
  avatar text:=nullif(p_data->>'avatar_path',''); banner text:=nullif(p_data->>'banner_path','');
begin
  if p_id is null then raise invalid_parameter_value using message='Community ID required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('lit-community:'||p_id::text,0));
  select * into club from public.lit_communities where id=p_id for update;
  if creating and found then
    if club.owner_id<>actor then raise insufficient_privilege; end if;
    return lit_private.community_summary(p_id);
  end if;
  if not creating and (club.id is null or club.archived_at is not null or lit_private.community_role(p_id) not in ('owner','admin')
    or lit_private.community_role(p_id) is null) then raise insufficient_privilege; end if;
  if length(name_value) not between 2 and 100 or (address !~ '^[a-z0-9][a-z0-9-]{1,47}[a-z0-9]$' or address ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
    or coalesce(category_value,'') not in ('club','authors','fans','genres','team','education')
    or coalesce(access_mode,'') not in ('public','request','private')
    or coalesce(lang,'') !~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$'
    or coalesce(rating,'') not in ('general','teen','mature','adult_18')
    or length(coalesce(p_data->>'description',''))>2400 or length(coalesce(p_data->>'rules',''))>12000
  then raise invalid_parameter_value using message='Check name, address, language and access settings'; end if;
  if not creating and (club.owner_id<>actor and (club.access<>access_mode or club.slug<>address)) then
    raise insufficient_privilege using message='Only the owner can change the address or access';
  end if;
  if (avatar is distinct from club.avatar_path and not lit_private.community_media_path(avatar,p_id,actor))
    or (banner is distinct from club.banner_path and not lit_private.community_media_path(banner,p_id,actor)) then
    raise insufficient_privilege using message='Community image unavailable'; end if;
  if (avatar like '%.mp4' or avatar like '%.webm' or banner like '%.mp4' or banner like '%.webm') then
    raise invalid_parameter_value using message='Cover and avatar require an image'; end if;
  select array(select distinct left(trim(value),64) from jsonb_array_elements_text(coalesce(p_data->'genres','[]')) where trim(value)<>'' limit 20) into genres_value;
  select array(select distinct left(trim(value),64) from jsonb_array_elements_text(coalesce(p_data->'topics','[]')) where trim(value)<>'' limit 25) into topics_value;
  select array(select distinct left(trim(value),64) from jsonb_array_elements_text(coalesce(p_data->'tags','[]')) where trim(value)<>'' limit 30) into tags_value;
  select array(select field from unnest(fields) field where coalesce(p_data->'sections',to_jsonb(fields)) ? field) into parts;
  if creating then
    insert into public.lit_communities(id,owner_id,slug,name,description,rules,category,access,genres,topics,tags,language,age_rating,avatar_path,banner_path,sections)
      values(p_id,actor,address,name_value,coalesce(p_data->>'description',''),coalesce(p_data->>'rules',''),category_value,access_mode,
        genres_value,topics_value,tags_value,lang,rating,avatar,banner,parts);
    insert into public.lit_community_members(community_id,user_id,role,status) values(p_id,actor,'owner','active');
    perform lit_private.community_add_channel(p_id,actor,'Общий чат');
  else
    update public.lit_communities c set slug=address,name=name_value,description=coalesce(p_data->>'description',''),
      rules=coalesce(p_data->>'rules',''),category=category_value,access=access_mode,genres=genres_value,
      topics=topics_value,tags=tags_value,language=lang,age_rating=rating,avatar_path=avatar,banner_path=banner,sections=parts where c.id=p_id;
  end if;
  insert into lit_private.community_audit(community_id,actor_id,action) values(p_id,actor,case when creating then 'create' else 'settings' end);
  return lit_private.community_summary(p_id);
end
$$;

create function lit_private.community_member_change(p_id uuid,p_action text,p_target uuid,p_data jsonb)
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

create function lit_private.community_roster(p_id uuid,p_view text,p_query text,p_role text,p_offset integer)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor(); role text:=lit_private.community_role(p_id); result jsonb;
  query text:=lower(left(trim(coalesce(p_query,'')),120)); skip integer:=least(greatest(coalesce(p_offset,0),0),1000000);
begin
  if role is null or (p_view<>'members' and role='member') or (p_view in ('invites','requests') and role='moderator') then raise insufficient_privilege; end if;
  if p_view='audit' then
    select jsonb_agg(to_jsonb(a) order by id desc) into result from (
      select log.id,log.action,log.actor_id,log.target_id,log.reason,log.created_at,
        actor_profile.nickname as actor_name,target_profile.nickname as target_name
      from lit_private.community_audit log
      left join public.lit_profiles actor_profile on actor_profile.id=log.actor_id
      left join public.lit_profiles target_profile on target_profile.id=log.target_id
      where log.community_id=p_id order by id desc limit 50 offset skip
    ) a;
  elsif p_view='invites' then
    select jsonb_agg(to_jsonb(a) order by expires_at) into result from (
      select i.user_id,u.username,u.nickname,i.expires_at
      from lit_private.community_invitations i join public.lit_profiles u on u.id=i.user_id
      where i.community_id=p_id and i.expires_at>now()
      order by i.expires_at,i.user_id limit 50 offset skip
    ) a;
  elsif p_view in ('members','requests','blocked') then
    select jsonb_agg(to_jsonb(a) order by joined_at,user_id) into result from (
      select m.user_id,u.username,u.nickname,u.avatar_path,
        case when c.owner_id=m.user_id then 'owner' when m.role='owner' then 'member' else m.role end as role,
        m.status,m.joined_at,m.restricted_until
      from public.lit_community_members m join public.lit_profiles u on u.id=m.user_id join public.lit_communities c on c.id=m.community_id
      where m.community_id=p_id and m.status=case p_view when 'requests' then 'pending' when 'blocked' then 'blocked' else 'active' end
        and (coalesce(p_role,'')='' or m.role=p_role) and (query='' or strpos(lower(concat_ws(' ',u.username,u.nickname)),query)>0)
      order by m.joined_at,m.user_id limit 50 offset skip
    ) a;
  else raise invalid_parameter_value;
  end if;
  return coalesce(result,'[]'::jsonb);
end
$$;

-- Private helpers are callable only by checked RPC implementations.
revoke all on function lit_private.community_role(uuid),lit_private.community_can_write(uuid),lit_private.community_actor(),
  lit_private.community_summary(uuid),lit_private.community_media_path(text,uuid,uuid),lit_private.community_add_channel(uuid,uuid,text),
  lit_private.community_list(text,text,text,text,integer),lit_private.community_get(text),lit_private.community_save(uuid,jsonb),
  lit_private.community_member_change(uuid,text,uuid,jsonb),lit_private.community_roster(uuid,text,text,text,integer) from public,anon,authenticated;

create function public.lit_community_list(p_tab text,p_query text,p_category text,p_sort text,p_offset integer)
returns jsonb language sql stable security invoker set search_path=''
as $$select lit_private.community_list(p_tab,p_query,p_category,p_sort,p_offset)$$;
create function public.lit_community_get(p_address text)
returns jsonb language sql stable security invoker set search_path=''
as $$select lit_private.community_get(p_address)$$;
create function public.lit_community_save(p_id uuid,p_data jsonb)
returns jsonb language sql security invoker set search_path=''
as $$select lit_private.community_save(p_id,p_data)$$;
create function public.lit_community_member_change(p_id uuid,p_action text,p_target uuid,p_data jsonb)
returns jsonb language sql security invoker set search_path=''
as $$select lit_private.community_member_change(p_id,p_action,p_target,p_data)$$;
create function public.lit_community_roster(p_id uuid,p_view text,p_query text,p_role text,p_offset integer)
returns jsonb language sql stable security invoker set search_path=''
as $$select lit_private.community_roster(p_id,p_view,p_query,p_role,p_offset)$$;

revoke all on function public.lit_community_list(text,text,text,text,integer),public.lit_community_get(text),
  public.lit_community_save(uuid,jsonb),public.lit_community_member_change(uuid,text,uuid,jsonb),public.lit_community_roster(uuid,text,text,text,integer)
  from public,anon,authenticated;
grant execute on function public.lit_community_list(text,text,text,text,integer),public.lit_community_get(text),
  public.lit_community_save(uuid,jsonb),public.lit_community_member_change(uuid,text,uuid,jsonb),public.lit_community_roster(uuid,text,text,text,integer),
  lit_private.community_list(text,text,text,text,integer),lit_private.community_get(text),
  lit_private.community_save(uuid,jsonb),lit_private.community_member_change(uuid,text,uuid,jsonb),lit_private.community_roster(uuid,text,text,text,integer)
  to authenticated;

commit;
