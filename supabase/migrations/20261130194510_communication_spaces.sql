begin;

alter table public.lit_profiles add column if not exists author_verified boolean not null default false;
alter table public.lit_communities
  add column space_format text not null default 'community' check(space_format in ('flood','community','fandom')),
  add column author_space boolean not null default false,
  add constraint lit_flood_is_private check(space_format<>'flood' or access='private');
create index lit_community_space_catalog_idx on public.lit_communities(space_format,created_at desc,id);
create index lit_community_active_size_idx on public.lit_community_members(community_id) where status='active';

create function lit_private.verified_space(p_owner uuid,p_marked boolean)
returns boolean language sql stable set search_path=''
as $$select p_marked and exists(select 1 from public.lit_profiles where id=p_owner and account_role='author' and author_verified is true)$$;
revoke all on function lit_private.verified_space(uuid,boolean) from public,anon,authenticated;

create function lit_private.prevent_space_format_change()
returns trigger language plpgsql set search_path=''
as $$
begin
  if new.space_format<>old.space_format then raise invalid_parameter_value using message='Space type cannot be changed'; end if;
  if new.owner_id<>old.owner_id then new.author_space:=false; end if;
  return new;
end
$$;
revoke all on function lit_private.prevent_space_format_change() from public,anon,authenticated;
create trigger lit_space_format_immutable before update of space_format,owner_id on public.lit_communities
  for each row execute function lit_private.prevent_space_format_change();

create function lit_private.enforce_flood_size()
returns trigger language plpgsql security definer set search_path=''
as $$
declare format_value text;
begin
  if new.status<>'active' or (tg_op='UPDATE' and old.status='active' and old.community_id=new.community_id) then return new; end if;
  select c.space_format into format_value from public.lit_communities c where c.id=new.community_id for update;
  if format_value='flood'
    and not exists(select 1 from public.lit_community_members where community_id=new.community_id and user_id=new.user_id and status='active')
    and (select count(*) from public.lit_community_members where community_id=new.community_id and status='active')>=100
  then raise sqlstate 'PT409' using message='Во флуде уже 100 участников'; end if;
  return new;
end
$$;
revoke all on function lit_private.enforce_flood_size() from public,anon,authenticated;
create trigger lit_flood_size_guard before insert or update of status,community_id on public.lit_community_members
  for each row execute function lit_private.enforce_flood_size();

create or replace function lit_private.community_summary(p_id uuid)
returns jsonb language sql stable security definer set search_path=''
as $$
  select jsonb_build_object(
    'id',c.id,'slug',c.slug,'name',c.name,'description',c.description,'avatar_path',c.avatar_path,'banner_path',c.banner_path,
    'format',c.space_format,'author_space',lit_private.verified_space(c.owner_id,c.author_space), 'access',c.access,'category',c.category,'genres',c.genres,'topics',c.topics,'tags',c.tags,'language',c.language,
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
    where (c.archived_at is null or p_tab='managed') and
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

create or replace function lit_private.community_save(p_id uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor(); club public.lit_communities; creating boolean:=coalesce((p_data->>'create')::boolean,false);
  name_value text:=trim(coalesce(p_data->>'name','')); address text:=trim(lower(coalesce(p_data->>'slug','')));
  category_value text:=p_data->>'category'; access_mode text:=p_data->>'access'; lang text:=p_data->>'language'; rating text:=p_data->>'age_rating';
  space_format_value text; author_space_value boolean;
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
  space_format_value:=coalesce(p_data->>'format',club.space_format,'community');
  author_space_value:=coalesce((p_data->>'author_space')::boolean,club.author_space,false);
  if space_format_value not in ('flood','community','fandom') then raise invalid_parameter_value; end if;
  if not creating and space_format_value<>club.space_format then
    raise invalid_parameter_value using message='Space type cannot be changed';
  end if;
  if author_space_value is distinct from coalesce(club.author_space,false)
    and (not creating and club.owner_id<>actor or author_space_value and not lit_private.verified_space(actor,true))
  then raise insufficient_privilege using message='The badge requires a verified author'; end if;
  if space_format_value='flood' then
    access_mode:='private';
    fields:=array['chat'];
  elsif space_format_value='fandom' then
    fields:=array_append(fields,'voice');
  else fields:=array_append(fields,'voice');
  end if;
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
    insert into public.lit_communities(id,owner_id,slug,name,description,rules,category,access,genres,topics,tags,language,age_rating,avatar_path,banner_path,sections,space_format,author_space)
      values(p_id,actor,address,name_value,coalesce(p_data->>'description',''),coalesce(p_data->>'rules',''),category_value,access_mode,
        genres_value,topics_value,tags_value,lang,rating,avatar,banner,parts,space_format_value,author_space_value);
    insert into public.lit_community_members(community_id,user_id,role,status) values(p_id,actor,'owner','active');
    perform lit_private.community_add_channel(p_id,actor,'Общий чат');
  else
    update public.lit_communities c set slug=address,name=name_value,description=coalesce(p_data->>'description',''),
      rules=coalesce(p_data->>'rules',''),category=category_value,access=access_mode,genres=genres_value,
      topics=topics_value,tags=tags_value,language=lang,age_rating=rating,avatar_path=avatar,banner_path=banner,sections=parts,author_space=author_space_value where c.id=p_id;
  end if;
  insert into lit_private.community_audit(community_id,actor_id,action) values(p_id,actor,case when creating then 'create' else 'settings' end);
  return lit_private.community_summary(p_id);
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
create function public.lit_community_spaces(p_tab text,p_query text,p_category text,p_sort text,p_offset integer,p_format text,p_ownership text)
returns jsonb language sql stable security invoker set search_path=''
as $$select lit_private.community_spaces(p_tab,p_query,p_category,p_sort,p_offset,p_format,p_ownership)$$;
revoke all on function public.lit_community_spaces(text,text,text,text,integer,text,text),
  lit_private.community_spaces(text,text,text,text,integer,text,text) from public,anon,authenticated;
grant execute on function public.lit_community_spaces(text,text,text,text,integer,text,text),
  lit_private.community_spaces(text,text,text,text,integer,text,text) to authenticated;

create table lit_private.flood_passes (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  created_by uuid not null references public.lit_profiles(id),
  secret_hash bytea unique not null,
  max_uses smallint not null check(max_uses between 1 and 100),
  uses smallint not null default 0 check(uses>=0 and uses<=max_uses),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index flood_passes_by_club on lit_private.flood_passes(club_id,created_at desc,id);
alter table lit_private.flood_passes enable row level security;
revoke all on lit_private.flood_passes from public,anon,authenticated;

create function lit_private.flood_invitation(p_action text,p_club uuid,p_data jsonb)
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
  if p_action='redeem' then
    if supplied !~ '^[0-9a-f]{64}$' then raise invalid_parameter_value using message='Неверный код приглашения'; end if;
    select club_id into p_club from lit_private.flood_passes where secret_hash=sha256(convert_to(supplied,'UTF8'));
  end if;
  select * into club from public.lit_communities where id=p_club for update;
  if not found or club.space_format<>'flood' or club.archived_at is not null then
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

create function public.lit_community_flood_pass(p_action text,p_club uuid,p_data jsonb)
returns jsonb language sql security invoker set search_path=''
as $$select lit_private.flood_invitation(p_action,p_club,p_data)$$;
revoke all on function public.lit_community_flood_pass(text,uuid,jsonb),lit_private.flood_invitation(text,uuid,jsonb)
  from public,anon,authenticated;
grant execute on function public.lit_community_flood_pass(text,uuid,jsonb),lit_private.flood_invitation(text,uuid,jsonb) to authenticated;

alter table public.lit_profiles add column if not exists current_status text;
alter table lit_private.community_channels add column category text not null default '' check(length(category)<=80);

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

create or replace function lit_private.community_roster(p_id uuid,p_view text,p_query text,p_role text,p_offset integer)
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
      select m.user_id,u.username,u.nickname,u.avatar_path,u.current_status,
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

commit;
